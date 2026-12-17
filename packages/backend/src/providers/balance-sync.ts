import { z } from "zod";
import { OPERATOR_IDS, type OfficialQuota, type OperatorId, type ProviderBalance } from "@aihot/contracts/admin";
import { collectionEnabled, credential, modelCallsEnabled } from "../config.ts";
import { sql, type Db } from "../db.ts";
import { cloudflareOverview, cloudflareTranslationEnabled } from "./cloudflare.ts";
import { fortytwoEnabled, fortytwoKey } from "./fortytwo-policy.ts";
import { openRouterBalance } from "./openrouter.ts";
import { openRouterKey } from "./openrouter-policy.ts";
import { openRouterPaidBalance } from "./openrouter-paid.ts";
import { openRouterPaidConfigured, openRouterPaidKey } from "./openrouter-paid-policy.ts";
import { providerTransport, responseText } from "./transport.ts";
import { brightDataUsageSyncEnabled, syncBrightDataUsage } from "./twitter/brightdata.ts";
import { providerConfig, twitterEnabled } from "./twitter/config.ts";
import { syncTwitterUsage } from "./twitter/quota.ts";
import type { TwitterUsage } from "./twitter/types.ts";
import { weirProvider } from "./twitter/weir.ts";

const PREFIX = "provider.balance.";
const key = (id: OperatorId) => `${PREFIX}${id}`;
const modelKey = (name: string) => credential("models", name);
const cloudflareAccount = () => process.env.CLOUDFLARE_ACCOUNT_ID?.trim().toLowerCase() ?? "";
const cloudflareAnalytics = () => modelKey("CLOUDFLARE_ANALYTICS_API_KEY");

function directHost() {
  const url = modelKey("LLM_BASE_URL");
  if (!url || !URL.canParse(url)) return null;
  const parsed = new URL(url);
  return parsed.protocol === "https:" && !parsed.username && !parsed.password ? parsed.host : null;
}

export function configuredProviders(): Record<OperatorId, boolean> {
  const direct = modelKey("LLM_API_KEY");
  return {
    fortytwo: fortytwoEnabled() || Boolean(fortytwoKey()),
    openrouter: process.env.OPENROUTER_ENABLED === "true" || Boolean(openRouterKey()),
    gemini: Boolean(modelKey("GEMINI_API_KEY")) || (directHost() === "generativelanguage.googleapis.com" && Boolean(direct)),
    groq: Boolean(modelKey("GROQ_API_KEY")) || (directHost() === "api.groq.com" && Boolean(direct)),
    cloudflare: cloudflareTranslationEnabled() || Boolean(cloudflareAccount() && modelKey("CLOUDFLARE_API_KEY")),
    openrouter_paid: openRouterPaidConfigured() || Boolean(openRouterPaidKey()),
    llm: Boolean(direct) && !["api.groq.com", "generativelanguage.googleapis.com"].includes(directHost() ?? ""),
    weir: Boolean(providerConfig("weir").enabled && providerConfig("weir").key),
    brightdata: brightDataUsageSyncEnabled() || Boolean(providerConfig("brightdata").enabled && providerConfig("brightdata").key),
  };
}

export function canSyncProvider(id: OperatorId): boolean {
  if (id === "weir" || id === "brightdata") {
    return collectionEnabled() && twitterEnabled() && (id === "weir" ? !providerConfig(id).reason : brightDataUsageSyncEnabled());
  }
  if (!modelCallsEnabled()) return false;
  if (id === "openrouter") return Boolean(openRouterKey() || modelKey("OPENROUTER_MANAGEMENT_KEY"));
  if (id === "openrouter_paid") return Boolean(openRouterPaidKey());
  if (id === "cloudflare") return /^[0-9a-f]{32}$/.test(cloudflareAccount()) && Boolean(cloudflareAnalytics());
  return id === "llm" && directHost() === "api.deepseek.com" && Boolean(modelKey("LLM_API_KEY"));
}

type Reading = Omit<ProviderBalance, "checkedAt" | "syncedAt">;

/** Fixed, read-only account endpoints. Their results never change admission or billing evidence. */
async function accountMetadata(endpoint: "cloudflare" | "deepseek", token: string, payload?: object): Promise<unknown> {
  const url = endpoint === "cloudflare" ? "https://api.cloudflare.com/client/v4/graphql" : "https://api.deepseek.com/user/balance";
  const response = await fetch(url, {
    ...providerTransport, redirect: "error", signal: AbortSignal.timeout(8_000),
    headers: { authorization: `Bearer ${token}`, ...(payload ? { "content-type": "application/json" } : {}) },
    ...(payload ? { method: "POST", body: JSON.stringify(payload) } : {}),
  });
  if (!response.ok) {
    await response.body?.cancel();
    return null;
  }
  return JSON.parse(await responseText(response, 128 * 1024));
}

const neuronsSchema = z.object({
  data: z.object({ viewer: z.object({ accounts: z.array(z.object({
    aiInferenceAdaptiveGroups: z.array(z.object({ sum: z.object({ totalNeurons: z.number().nonnegative() }) })),
  })) }) }),
});

async function cloudflareBalance(now: Date, db: Db): Promise<Reading> {
  const day = now.toISOString().slice(0, 10);
  const raw = await accountMetadata("cloudflare", cloudflareAnalytics()!, {
    query: `query Usage($account: String!, $day: Date!) {
      viewer { accounts(filter: { accountTag: $account }) {
        aiInferenceAdaptiveGroups(limit: 1, filter: { date: $day }) { sum { totalNeurons } }
      } }
    }`,
    variables: { account: cloudflareAccount(), day },
  });
  const payload = neuronsSchema.safeParse(raw);
  const rows = payload.data?.data.viewer.accounts[0]?.aiInferenceAdaptiveGroups;
  if (!rows) return { status: "ledger_only" };
  if (!rows.length && ((await cloudflareOverview(now, db))?.used ?? 0) > 0) return { status: "delayed" };
  return { status: "official", neurons: { day, used: rows[0]?.sum.totalNeurons ?? 0 } };
}

const balanceNumber = z.string().regex(/^-?\d+(?:\.\d+)?$/).transform(Number).pipe(z.number().finite());
const deepSeekSchema = z.object({ is_available: z.boolean(), balance_infos: z.array(z.object({
  currency: z.enum(["CNY", "USD"]), total_balance: balanceNumber, granted_balance: balanceNumber, topped_up_balance: balanceNumber,
})) });

async function readBalance(id: OperatorId, now: Date, db: Db): Promise<Reading> {
  if (id === "openrouter") return openRouterBalance();
  if (id === "openrouter_paid") return openRouterPaidBalance();
  if (id === "cloudflare") return cloudflareBalance(now, db);
  if (id === "llm") {
    const balance = deepSeekSchema.safeParse(await accountMetadata("deepseek", modelKey("LLM_API_KEY")!));
    if (!balance.success) return { status: "unavailable" };
    return { status: "official", available: balance.data.is_available,
      balances: balance.data.balance_infos.map(row => ({ currency: row.currency, remaining: row.total_balance,
        granted: row.granted_balance, toppedUp: row.topped_up_balance })) };
  }
  if (id === "weir") return twitterBalance(await syncTwitterUsage(weirProvider(providerConfig(id))));
  if (id === "brightdata") return twitterBalance(await syncBrightDataUsage());
  return { status: "ledger_only" };
}

function twitterBalance(usage: TwitterUsage): ProviderBalance {
  return { checkedAt: usage.syncedAt, syncedAt: usage.syncedAt, status: "official",
    monthly: { limit: usage.free, remaining: usage.remaining, resetAt: usage.resetsAt } };
}

export async function readProviderBalances(db: Db = sql): Promise<Partial<Record<OperatorId, ProviderBalance>>> {
  const rows = await db<{ key: string; value: ProviderBalance | TwitterUsage }[]>`
    SELECT key, value FROM settings WHERE key LIKE 'provider.balance.%' OR key IN ('twitter.usage.weir', 'twitter.usage.brightdata')`;
  const snapshots = new Map(rows.map(row => [row.key, row.value]));
  return Object.fromEntries(OPERATOR_IDS.flatMap(id => {
    const snapshot = snapshots.get(key(id)) as ProviderBalance | undefined;
    const usage = snapshots.get(`twitter.usage.${id}`) as TwitterUsage | undefined;
    // The collector also syncs these balances. Prefer the newer attempt, including a reported failure.
    const current = usage && (!snapshot || usage.syncedAt >= snapshot.checkedAt) ? twitterBalance(usage) : snapshot;
    return current ? [[id, current]] : [];
  }));
}

/** A short database claim coalesces manual and scheduled reads across API and worker processes. */
export async function syncProviderBalance(id: OperatorId, db: Db = sql) {
  if (!canSyncProvider(id)) return { id, status: "disabled" as const };
  const now = new Date();
  const checkedAt = now.toISOString();
  const lease = new Date(+now + (id === "weir" || id === "brightdata" ? providerConfig(id).timeout + 10_000 : 15_000)).toISOString();
  const started = { checkedAt, syncedAt: null, status: "ledger_only", lease };
  const [claim] = await db<{ value: ProviderBalance }[]>`
    INSERT INTO settings (key, value, updated_by)
    VALUES (${key(id)}, ${db.json(started)}, 'provider.balance')
    ON CONFLICT (key) DO UPDATE SET value = settings.value || jsonb_build_object('checkedAt', ${checkedAt}::text, 'lease', ${lease}::text),
      updated_at = clock_timestamp()
    WHERE settings.updated_at <= clock_timestamp() - interval '15 seconds'
      AND coalesce((settings.value->>'lease')::timestamptz, '-infinity'::timestamptz) <= clock_timestamp()
    RETURNING value`;
  if (!claim) return { id, status: "cooldown" as const };

  let reading: Reading;
  try { reading = await readBalance(id, now, db); }
  catch { reading = { status: "unavailable" }; }
  const synced = reading.status === "official" || reading.status === "partial";
  const raw = {
    ...reading, checkedAt,
    syncedAt: synced ? new Date().toISOString() : claim.value.syncedAt,
  } satisfies ProviderBalance;
  const snapshot = watchedQuota(raw, claim.value);
  await db`UPDATE settings SET value = ${db.json(snapshot as never)}
    WHERE key = ${key(id)} AND value->>'checkedAt' = ${checkedAt}`;
  return { id, status: snapshot.status };
}

function watchedQuota(snapshot: ProviderBalance, previous?: ProviderBalance): ProviderBalance {
  const month = snapshot.monthly;
  const over = (month && month.limit > 0 && month.remaining <= month.limit * .15)
    || (snapshot.neurons && snapshot.neurons.used >= 8500)
    || (snapshot.rpd && snapshot.rpd.remaining <= snapshot.rpd.limit * .15);
  if (!over) return snapshot;
  const sameCycle = (month && month.resetAt === previous?.monthly?.resetAt)
    || (snapshot.neurons && snapshot.neurons.day === previous?.neurons?.day)
    || (snapshot.rpd && previous?.rpd && Date.parse(previous.rpd.resetAt ?? "") > Date.parse(snapshot.checkedAt));
  return { ...snapshot, nearLimitSince: (sameCycle ? previous?.nearLimitSince : null) ?? snapshot.checkedAt };
}

const GO_UNITS: Record<string, number> = { h: 3_600_000, m: 60_000, s: 1000, ms: 1, us: 0.001, "µs": 0.001, "μs": 0.001, ns: 0.000001 };

function durationMillis(raw: string | null): number | null {
  if (raw === "0") return 0;
  if (!raw || !/^(?:\d+(?:\.\d+)?(?:ms|us|µs|μs|ns|h|m|s))+$/.test(raw)) return null;
  const ms = [...raw.matchAll(/(\d+(?:\.\d+)?)(ms|us|µs|μs|ns|h|m|s)/g)]
    .reduce((n, [, value, unit]) => n + Number(value) * GO_UNITS[unit!]!, 0);
  return Number.isFinite(ms) && ms <= 7 * 86_400_000 ? ms : null;
}

export function groqHeaderQuotas(headers: Headers, now: number): Pick<ProviderBalance, "rpd" | "tpm"> {
  const read = (suffix: "requests" | "tokens"): OfficialQuota | undefined => {
    const number = (field: string) => {
      const value = headers.get(`x-ratelimit-${field}-${suffix}`);
      return value && /^\d+$/.test(value) && Number.isSafeInteger(Number(value)) ? Number(value) : null;
    };
    const limit = number("limit");
    const remaining = number("remaining");
    if (limit === null || limit <= 0 || remaining === null || remaining > limit) return;
    const delay = durationMillis(headers.get(`x-ratelimit-reset-${suffix}`));
    return { limit, remaining, resetAt: delay === null ? null : new Date(now + delay).toISOString() };
  };
  return { rpd: read("requests"), tpm: read("tokens") };
}

let lastGroqWrite = -Infinity;
export async function captureGroqQuotas(headers: Headers): Promise<void> {
  const now = Date.now();
  if (now - lastGroqWrite < 5_000) return;
  const quotas = groqHeaderQuotas(headers, now);
  if (!quotas.rpd && !quotas.tpm) return;
  lastGroqWrite = now;
  const at = new Date(now).toISOString();
  const snapshot = { ...quotas, checkedAt: at, syncedAt: at, status: "official" };
  await sql`INSERT INTO settings (key, value, updated_by)
    VALUES (${key("groq")}, ${sql.json(snapshot as never)}, 'provider.balance')
    ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = clock_timestamp()
    WHERE settings.updated_at <= clock_timestamp() - interval '5 seconds'`;
}
