import { count, nextUtcMonth, object, request, type ProviderConfig } from "./http.ts";
import { normalizeBright, postAddress } from "./normalize.ts";
import { providerConfig } from "./config.ts";
import { syncTwitterUsage } from "./quota.ts";
import { TwitterError, TwitterRejected, type SnapshotProvider } from "./types.ts";

export const isSnapshotId = (id: unknown): id is string => typeof id === "string" && /^sd_[a-z0-9]+$/i.test(id);

async function freeTier(config: ProviderConfig) {
  const { json } = await request(config, "/trials/free_tier", undefined, true);
  const data = object(json);
  const free = count(data.included_credits);
  const left = count(data.left_credits);
  if (data.is_enabled === false) throw new TwitterError("quota", Date.parse(nextUtcMonth()));
  if (data.is_enabled !== true || free === undefined || left === undefined || left > free || count(data.used_credits) === undefined) {
    throw new TwitterError("invalid-response");
  }
  // Reserve one credit for rounding and keep additional headroom in the shared unfunded pool.
  const reserve = config.verifyUnfunded ? Math.ceil(free / 10) : 0;
  return { free, remaining: left, spendable: Math.max(0, left - reserve - 1), reserved: 0,
    resetsAt: nextUtcMonth(), syncedAt: new Date().toISOString() };
}

async function autoRecharge(config: ProviderConfig) {
  const { json } = await request(config, "/billing/autorecharge", undefined, true);
  const data = object(json);
  const regular = object(data.regular).enabled;
  const dataset = object(data.dataset).enabled;
  if (typeof regular !== "boolean" || typeof dataset !== "boolean") throw new TwitterError("invalid-response");
  return { regular, dataset };
}

async function paymentMethodCount(config: ProviderConfig) {
  const { json } = await request(config, "/billing/pmethods", undefined, true);
  const methods = object(json).pmethods;
  if (!Array.isArray(methods)) throw new TwitterError("invalid-response");
  return methods.length;
}

async function verifyUnfundedAccount(config: ProviderConfig) {
  const [methods, recharge, balance] = await Promise.all([
    paymentMethodCount(config), autoRecharge(config), request(config, "/customer/balance", undefined, true),
  ]);
  const data = object(balance.json);
  if (methods || recharge.regular || recharge.dataset || data.credit !== 0 || data.prepayment !== 0 || data.pending_costs !== 0
    || typeof data.balance !== "number" || !Number.isFinite(data.balance) || data.balance < 0) {
    throw new TwitterError("billing-protection-required");
  }
}

export function brightDataUsageSyncEnabled() {
  const config = providerConfig("brightdata");
  return !!(config.enabled && config.base && config.billingKey);
}

/** Read-only sync for the admin ledger, even when the scraper is unavailable. */
export function syncBrightDataUsage() {
  const config = { ...providerConfig("brightdata"), reason: null };
  return syncTwitterUsage({ name: "brightdata", usage: () => freeTier(config) });
}

/** Probe only fixed account endpoints. The collector still requires every local configuration check. */
export async function inspectBrightData() {
  const cfg = providerConfig("brightdata");
  const readOnly = { ...cfg, reason: null };
  const check = async <T>(read: () => Promise<T>) => {
    try { return { ok: true as const, data: await read() }; }
    catch (error) {
      if (error instanceof TwitterRejected) return { ok: false as const, reason: error.kind, status: error.status };
      if (error instanceof TwitterError) return { ok: false as const, reason: error.kind };
      throw error;
    }
  };
  const [account, allowance, recharge, paymentMethods] = await Promise.all([
    check(async () => {
      const { json } = await request(readOnly, "/status");
      const { can_make_requests: canMakeRequests, auth_fail_reason: reason } = object(json);
      if (typeof canMakeRequests !== "boolean") throw new TwitterError("invalid-response");
      return { canMakeRequests, ...(!canMakeRequests && reason === "zone_not_found" ? { reason } : {}) };
    }),
    check(() => freeTier(readOnly)),
    check(() => autoRecharge(readOnly)),
    check(() => paymentMethodCount(readOnly)),
  ]);
  return { configurationIssues: cfg.issues, modelAllowed: cfg.modelAllowed, account, freeTier: allowance, autoRecharge: recharge, paymentMethods };
}

export function brightDataProvider(config: ProviderConfig): SnapshotProvider {
  return {
    name: "brightdata",
    async usage() {
      if (config.verifyUnfunded) await verifyUnfundedAccount(config);
      return freeTier(config);
    },
    async submit(selection) {
      const query = new URLSearchParams({ dataset_id: config.dataset!, format: "json", include_errors: "true" });
      let body;
      if ("handles" in selection) {
        query.set("type", "discover_new");
        query.set("discover_by", "profile_url");
        body = {
          input: selection.handles.map(handle => ({ url: `https://x.com/${handle}`, num_of_posts: selection.limit, include_reposts: false })),
          limit_per_input: selection.limit,
        };
      } else {
        body = selection.urls.map(url => ({ url }));
      }
      const { json } = await request(config, `/datasets/v3/trigger?${query}`, body);
      const snapshot = object(json).snapshot_id;
      if (!isSnapshotId(snapshot)) throw new TwitterError("invalid-response");
      return snapshot;
    },
    async poll(snapshot) {
      const { json } = await request(config, `/datasets/v3/progress/${snapshot}`);
      const status = object(json).status;
      if (status === "starting" || status === "running") return "pending";
      if (status === "ready") return "ready";
      if (status === "failed" || status === "canceled") return "failed";
      throw new TwitterError("invalid-response");
    },
    async download(snapshot, limit) {
      const { json, status } = await request(config, `/datasets/v3/snapshot/${snapshot}?format=json`);
      if (status === 202) return null;
      if (!Array.isArray(json) || json.length > limit) throw new TwitterError("invalid-response");
      const posts = [];
      const urls = [];
      let rejected = 0;
      for (const value of json) {
        const row = object(value);
        const post = normalizeBright(row);
        const url = row.id === undefined && !row.error && !row.error_code ? postAddress(row.url) : undefined;
        if (post) posts.push(post);
        else if (url) urls.push(url);
        else rejected += 1;
      }
      // Count all delivered rows conservatively, including repeats and records with unusable fields.
      return { posts, urls, units: json.length, returned: json.length, rejected };
    },
  };
}
