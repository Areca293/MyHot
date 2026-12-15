// Resolve abroad for outbound proxy traffic, then CONNECT to the checked address. Local getaddrinfo
// can spend 20 s on a blocked name and occupy the lookup pool for unrelated images. Letting the proxy
// resolve an unchecked name instead would allow DNS rebinding into this host or its private network.
import net from "node:net";
import { Pool, ProxyAgent, request, type Agent, type Dispatcher } from "undici";
import { isBlockedAddress } from "./url.ts";

// HTTP/2 idle-socket cleanup can emit an unhandled stream error after a request has finished.
// Apply the same protocol restriction to destinations, DNS-over-HTTPS and TLS proxy connections.
export const OUTBOUND_HTTP_OPTIONS = { allowH2: false, connectTimeout: 8_000 } as const;

type Resolve = (hostname: string) => Promise<string[]>;
type ConnectOptions = Omit<Dispatcher.ConnectOptions, "origin">;
type ConnectCallback = (error: Error | null, data: Dispatcher.ConnectData) => void;

class PinnedProxyPool extends Pool {
  private readonly resolve: Resolve;
  private readonly pin: boolean;
  constructor(origin: URL, options: object, resolve: Resolve, pin: boolean) {
    super(origin, options);
    this.resolve = resolve;
    this.pin = pin;
  }

  override connect(options: ConnectOptions): Promise<Dispatcher.ConnectData>;
  override connect(options: ConnectOptions, callback: ConnectCallback): void;
  override connect(options: ConnectOptions, callback?: ConnectCallback): Promise<Dispatcher.ConnectData> | void {
    const work = this.connectPublic(options);
    if (!callback) return work;
    void work.then((data) => callback(null, data), (error: Error) => callback(error, undefined as never));
  }

  private async connectPublic(options: ConnectOptions): Promise<Dispatcher.ConnectData> {
    const target = new URL(`http://${options.path}`);
    const host = target.hostname.replace(/^\[|\]$/g, "");
    // The address check always runs (the resolve is the same DoH that guardedFetch's SSRF guard uses).
    // With pinning on, the CONNECT authority is the checked address. Some rule-based proxies cannot
    // tunnel to an IP literal at all — they route it outside the domain rules and the connection is
    // reset — so EGRESS_PIN_DNS=false leaves the authority as the hostname. The proxy then resolves it
    // again: the check here stops names that resolve internal now, not one that answers differently the
    // second time, which is why pinning stays the default.
    const addresses = net.isIP(host) ? [host] : await this.resolve(host);
    if (!addresses.length || addresses.some(isBlockedAddress)) throw new Error(`Blocked proxy address for ${host}`);
    if (!this.pin) return super.connect(options);
    const address = addresses.find((a) => net.isIP(a) === 4) ?? addresses[0]!;
    // Only the CONNECT authority changes: ProxyAgent still uses the original host for TLS/SNI and
    // the HTTP Host header. The proxy never resolves the untrusted hostname a second time.
    const authority = `${net.isIP(address) === 6 ? `[${address}]` : address}:${target.port || 80}`;
    return super.connect({ ...options, path: authority, headers: { ...options.headers, host: authority } });
  }
}

export function createEgressProxy(proxyUrl: string, resolve: Resolve, factory?: Agent.Options["factory"], pinDns = true): ProxyAgent {
  return new ProxyAgent({ uri: proxyUrl, ...OUTBOUND_HTTP_OPTIONS, proxyTls: OUTBOUND_HTTP_OPTIONS,
    proxyTunnel: true, factory, clientFactory: (origin, options) => new PinnedProxyPool(origin, { ...options, connections: 64 }, resolve, pinDns) });
}

/**
 * The fixed DNS services are reached through the same outbound proxy, never the system resolver.
 * Upstreams are tried in order (config.egressDnsUpstreams, EGRESS_DNS_UPSTREAMS): one deployment's
 * proxy stopped reaching cloudflare-dns.com at all (TLS reset on every CONNECT, 2026-11-12..16,
 * all proxied collection failed at this one step), while dns.google through the same proxy worked.
 */
export function createEgressResolver(proxyUrl: string, upstreams: string[] = ["https://cloudflare-dns.com/dns-query"]): Resolve {
  const dns = new ProxyAgent({ uri: proxyUrl, ...OUTBOUND_HTTP_OPTIONS, proxyTls: OUTBOUND_HTTP_OPTIONS, maxResponseSize: 64 * 1024 });
  const cache = new Map<string, { addresses: string[]; until: number }>();
  const pending = new Map<string, Promise<string[]>>();
  const cooldown = new Map<string, number>();
  return (host) => {
    const cached = cache.get(host);
    if (cached && cached.until > Date.now()) {
      cache.delete(host);
      cache.set(host, cached);
      return Promise.resolve(cached.addresses);
    }
    let work = pending.get(host);
    if (!work) {
      work = (async () => {
        const types = ["A", "AAAA"];
        let records: Array<{ type: number; data: string; TTL: number }> | null = null;
        let lastError: unknown;
        const available = upstreams.filter(url => (cooldown.get(url) ?? 0) <= Date.now());
        for (const upstream of available.length ? available : upstreams) {
          const lookup = async (type: string) => {
            const url = new URL(upstream);
            url.search = new URLSearchParams({ name: host, type }).toString();
            const res = await request(url, { dispatcher: dns, signal: AbortSignal.timeout(5_000), headers: { accept: "application/dns-json" } });
            if (res.statusCode !== 200) { await res.body.dump(); throw new Error(`DNS upstream ${res.statusCode}`); }
            const data = await res.body.json() as { Status?: number; Answer?: Array<{ type: number; data: string; TTL: number }> };
            if (data.Status !== 0) throw new Error(`DNS lookup failed for ${host}`);
            return (data.Answer ?? []).filter(a => a.type === 1 || a.type === 28);
          };
          type Answer = { type: number; data: string; TTL: number };
          type LookupOutcome = { answers: Answer[] } | { blocked: Error } | { error: unknown };
          const results = await Promise.all(types.map((type): Promise<LookupOutcome> => lookup(type).then((answers): LookupOutcome => {
            // Reject a private answer immediately, even if the sibling query has stalled or returned a public IP.
            if (answers.some(a => isBlockedAddress(a.data))) return { blocked: new Error(`Blocked proxy address for ${host}`) };
            return { answers };
          }, (error: unknown): LookupOutcome => ({ error }))));
          const blocked = results.find((r): r is { blocked: Error } => "blocked" in r);
          if (blocked) throw blocked.blocked;
          const failed = results.find((r): r is { error: unknown } => "error" in r);
          const ipv4 = results[0]!;
          if (!failed || ("answers" in ipv4 && ipv4.answers.some(r => r.type === 1 && net.isIPv4(r.data)))) {
            cooldown.delete(upstream);
            records = results.flatMap(r => "answers" in r ? r.answers : []);
            break;
          }
          // A negative DNS response concerns this hostname only.
          if (!(failed.error instanceof Error && failed.error.message.startsWith("DNS lookup failed"))) {
            cooldown.set(upstream, Date.now() + 60_000);
          }
          lastError = failed.error;
        }
        if (!records) throw lastError;
        const addresses = records.map((r) => r.data);
        if (!addresses.length || addresses.some(isBlockedAddress)) throw new Error(`Blocked proxy address for ${host}`);
        cache.delete(host);
        if (cache.size >= 2048) cache.delete(cache.keys().next().value!);
        const ttl = Math.min(300, ...records.map(r => r.TTL || 0));
        if (ttl > 0) cache.set(host, { addresses, until: Date.now() + Math.max(60, ttl) * 1000 });
        return addresses;
      })().finally(() => pending.delete(host));
      pending.set(host, work);
    }
    return work;
  };
}
