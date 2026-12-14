// Shared in-memory bookkeeping. The two servers supply their own compressor and render requests.
import { shouldEvictPath, type PrecompressedEncoding } from "./http-cache.ts";

export interface CachedResponse {
  status?: number;
  pathname: string;
  refreshUrl: string;
  deadlineSec: number;
  origSharedSec: number;
  hits: number;
  raw: Buffer;
  br: Buffer | null;
  gzip: Buffer | null;
  brPending?: Promise<Buffer | null>;
  gzipPending?: Promise<Buffer | null>;
  sizeBytes: number;
}

export interface PendingResponse<T> {
  pathname: string;
  epoch: number;
  invalidated: boolean;
  promise: Promise<T | null>;
  resolve(entry: T | null): void;
}

/** The bytes in a buffer of their own size, so a cached entry costs what sizeBytes counts. */
export function ownBytes(bytes: Buffer): Buffer {
  if (bytes.byteOffset === 0 && bytes.buffer.byteLength === bytes.length) return bytes;
  // Not Buffer.from: it copies into the shared pool, which zlib also carves its 16 KiB output chunks from.
  const copy = Buffer.allocUnsafeSlow(bytes.length);
  bytes.copy(copy);
  return copy;
}

export class ResponseStore<T extends CachedResponse> {
  private readonly entries = new Map<string, T>();
  readonly inflight = new Map<string, PendingResponse<T>>();
  bytes = 0;
  private hits = 0;
  private lookups = 0;
  private searchBytes = 0;
  private readonly negatives = new Map<string, T>();
  private readonly searches = new Map<string, T>();

  metrics() {
    return { entries: this.size, bytes: this.bytes, search_entries: this.searches.size, search_bytes: this.searchBytes,
      hits: this.hits, lookups: this.lookups, hit_ratio: this.lookups ? this.hits / this.lookups : 0 };
  }

  private touch(key: string, entry: T) {
    this.entries.delete(key);
    this.entries.set(key, entry);
    if (this.searches.delete(key)) this.searches.set(key, entry);
    if (this.negatives.delete(key)) this.negatives.set(key, entry);
  }
  private epoch = 0;
  readonly maxBytes: number;
  readonly maxEntries: number;

  constructor(maxBytes: number, maxEntries: number) {
    this.maxBytes = maxBytes;
    this.maxEntries = maxEntries;
  }

  get size() { return this.entries.size; }

  current(key: string, entry: T) { return this.entries.get(key) === entry; }

  getFresh(key: string, nowMs: number): T | null {
    this.lookups++;
    const entry = this.entries.get(key);
    if (!entry) return null;
    if (entry.deadlineSec <= Math.floor(nowMs / 1000)) {
      this.remove(key, entry);
      return null;
    }
    this.hits++;
    this.touch(key, entry);
    return entry;
  }

  private remove(key: string, entry: T) {
    this.negatives.delete(key);
    if (this.searches.delete(key)) this.searchBytes -= entry.sizeBytes;
    this.bytes -= entry.sizeBytes;
    this.entries.delete(key);
  }

  put(key: string, entry: T) {
    const old = this.entries.get(key);
    if (old) this.remove(key, old);
    if (entry.sizeBytes > this.maxBytes || this.maxEntries < 1) return;
    this.entries.set(key, entry);
    if (/[?&]q=/.test(key)) {
      this.searches.set(key, entry);
      this.searchBytes += entry.sizeBytes;
    }
    if (entry.status === 404 || entry.status === 410) this.negatives.set(key, entry);
    this.bytes += entry.sizeBytes;
    this.trim();
  }

  private trim() {
    while (this.negatives.size > 2000) {
      const [key, oldest] = this.negatives.entries().next().value!;
      this.remove(key, oldest);
    }
    while (this.searches.size > 500 || this.searchBytes > 16 * 1024 * 1024) {
      const [key, oldest] = this.searches.entries().next().value!;
      this.remove(key, oldest);
    }
    while (this.entries.size > this.maxEntries || this.bytes > this.maxBytes) {
      const [key, oldest] = this.entries.entries().next().value!;
      this.remove(key, oldest);
    }
  }

  begin(key: string, pathname: string): PendingResponse<T> {
    const { promise, resolve } = Promise.withResolvers<T | null>();
    const pending = { pathname, epoch: this.epoch, invalidated: false, promise, resolve };
    this.inflight.set(key, pending);
    return pending;
  }

  valid(pending: PendingResponse<T>) {
    return !pending.invalidated && pending.epoch === this.epoch;
  }

  settle(key: string, pending: PendingResponse<T>, entry: T | null) {
    if (this.inflight.get(key) === pending) this.inflight.delete(key);
    pending.resolve(entry);
  }

  invalidate(scope: string, opts?: { preserve?: (pathname: string) => boolean }) {
    const preserve = opts?.preserve;
    if (!scope || scope === "all") {
      if (!preserve) {
        this.epoch++;
        this.entries.clear();
        this.inflight.clear();
        this.bytes = 0;
        this.negatives.clear();
        this.searches.clear();
        this.searchBytes = 0;
        return;
      }
      for (const [key, entry] of this.entries) {
        if (!preserve(entry.pathname)) this.remove(key, entry);
      }
      for (const [key, pending] of this.inflight) {
        if (!preserve(pending.pathname)) {
          pending.invalidated = true;
          this.inflight.delete(key);
        }
      }
      return;
    }
    for (const [key, entry] of this.entries) {
      if (shouldEvictPath(scope === "english" ? key : entry.pathname, scope) && !preserve?.(entry.pathname)) this.remove(key, entry);
    }
    for (const [key, pending] of this.inflight) {
      if (shouldEvictPath(scope === "english" ? key : pending.pathname, scope) && !preserve?.(pending.pathname)) {
        pending.invalidated = true;
        this.inflight.delete(key);
      }
    }
  }

  encode(entry: T, enc: PrecompressedEncoding, compress: (raw: Buffer, enc: PrecompressedEncoding) => Promise<Buffer>): Promise<Buffer | null> {
    if (entry[enc]) return Promise.resolve(entry[enc]);
    const pending = enc === "br" ? "brPending" : "gzipPending";
    return entry[pending] ??= compress(entry.raw, enc).then((output) => {
      // Remember an unprofitable encoding too, so the next hit doesn't try the same work.
      if (output.length >= entry.raw.length) return null;
      // A small zlib result is a view of a 64 KiB output slab; keeping the view would keep the slab.
      const body = ownBytes(output);
      if (entry.sizeBytes + body.length <= this.maxBytes) {
        entry[enc] = body;
        entry.sizeBytes += body.length;
        const key = entry.refreshUrl;
        if (this.current(key, entry)) {
          this.bytes += body.length;
          if (this.searches.has(key)) this.searchBytes += body.length;
          this.touch(key, entry);
          this.trim();
        }
      }
      delete entry[pending];
      return body;
    }, (err: unknown) => {
      delete entry[pending];
      throw err;
    });
  }
}

export function dueForRefresh(entry: CachedResponse, nowMs: number, minTtlSec: number): boolean {
  const left = entry.deadlineSec - Math.floor(nowMs / 1000);
  return entry.hits >= 2 && entry.origSharedSec >= minTtlSec && left > 0 && left <= Math.ceil(entry.origSharedSec * 0.2);
}
