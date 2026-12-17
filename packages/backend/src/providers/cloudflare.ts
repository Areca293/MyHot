import { providerTransport, responseText } from "./transport.ts";
import { sha256 } from "../lib/ids.ts";
import { z } from "zod";
import { credential, modelCallsEnabled } from "../config.ts";
import { sql, type Db } from "../db.ts";
import { shutdownSignal } from "../lib/shutdown.ts";
import { activeCircuitUntil, type ModelCircuit } from "./circuit.ts";
import { BudgetExceededError, ModelUnavailableError, ProviderRejectedError, annotateReceiptAttempt, rejectionDetail } from "./receipts.ts";
import { managedUsage } from "./managed-transport.ts";
import { MODEL_RECHECK_SECONDS, modelQuotaClock } from "./model-quota.ts";
import { isZero, record } from "./openrouter-policy.ts";

import { cloudflareTranslationEnabled } from "./cloudflare-policy.ts";
export { CLOUDFLARE_ROLE, cloudflareTranslationEnabled, cloudflareTranslationPurpose } from "./cloudflare-policy.ts";

export const CLOUDFLARE_MODEL = "@cf/openai/gpt-oss-20b";
const ORIGIN = "https://api.cloudflare.com";
const RPM = 300; // Workers AI Text Generation, standard billing.
export const CLOUDFLARE_TIMEOUT_MS = 90_000;
const BILLING_TIMEOUT_MS = 8_000;
const DAY_MS = 86_400_000;
const MICRO = 1_000_000;
const FREE = 10_000;

const cooldownKey = (account: string) => `model.cloudflare.cooldown.${account}`;
const utcReset = (now: Date) => new Date(Math.floor(now.getTime() / DAY_MS) * DAY_MS + DAY_MS);

export function usesCloudflare(base: string, key: string, model: string) {
  const host = URL.canParse(base) ? new URL(base).hostname : "";
  return host === "api.cloudflare.com" || host === "gateway.ai.cloudflare.com" || model.startsWith("@cf/")
    || key === credential("models", "CLOUDFLARE_API_KEY") || key === billingToken();
}

const accountId = () => (process.env.CLOUDFLARE_ACCOUNT_ID ?? "").toLowerCase();
const validAccount = (account: string) => /^[0-9a-f]{32}$/.test(account);

// Compose expands these explicit aliases, while Node's --env-file passes them through literally.
function billingToken() {
  const token = credential("models", "CLOUDFLARE_BILLING_API_KEY");
  return token === "${CLOUDFLARE_API_KEY}" ? credential("models", "CLOUDFLARE_API_KEY") : token;
}

function limits() {
  const hard = process.env.CLOUDFLARE_DAILY_NEURON_LIMIT || "10000";
  const soft = process.env.CLOUDFLARE_SOFT_NEURON_LIMIT || "8000";
  // These are lower application caps only. The price table and official cap cannot be overridden.
  return /^\d+$/.test(hard) && /^\d+$/.test(soft) && +soft > 0 && +soft <= +hard && +hard <= FREE
    ? { hard: Number(hard), soft: Number(soft) } : null;
}

export function cloudflareLimits() {
  return limits();
}

function configurationBlock() {
  if (!cloudflareTranslationEnabled()) return "disabled";
  if (process.env.CLOUDFLARE_KILL_SWITCH === "true") return "kill switch";
  if (!validAccount(accountId())) return "invalid account ID";
  const confirmed = process.env.CLOUDFLARE_WORKERS_FREE_ACCOUNT_ID;
  if (confirmed !== "${CLOUDFLARE_ACCOUNT_ID}" && confirmed?.toLowerCase() !== accountId()) return "Workers Free unconfirmed";
  if (!limits()) return "invalid Neuron caps";
  if (!credential("models", "CLOUDFLARE_API_KEY")) return "missing inference token";
  if (!billingToken()) return "missing Billing Read token";
  return null;
}

export function cloudflareBlockReason() {
  return configurationBlock();
}

export function cloudflareConfig() {
  const blocked = configurationBlock();
  if (blocked) throw new ModelUnavailableError(`Cloudflare translation: ${blocked}`);
  const account = accountId();
  return { account, baseUrl: `${ORIGIN}/client/v4/accounts/${account}`, apiKey: credential("models", "CLOUDFLARE_API_KEY")!,
    billingKey: billingToken()!, ...limits()! };
}

type Config = ReturnType<typeof cloudflareConfig>;

/** Millionths of a Neuron, using exact integer arithmetic for admission and settlement. */
export const cloudflareMicroNeurons = (input: number, output: number) => input * 18_182 + output * 27_273;

export function cloudflareUsage(value: unknown) {
  const usage = managedUsage(value);
  const input = usage?.prompt_tokens;
  const output = usage?.completion_tokens;
  const total = usage?.total_tokens;
  const reasoning = record(usage?.completion_tokens_details)?.reasoning_tokens;
  if (typeof input !== "number" || typeof output !== "number" || input <= 0) return { usage, micro: null };
  // Standard Chat Completions includes reasoning in completion_tokens. Some adapters report it
  // separately: accept that accounting only when total_tokens explicitly reconciles it.
  const separate = typeof reasoning === "number" && total === input + output + reasoning;
  const billedOutput = separate ? output + reasoning : output;
  if ((total !== undefined && total !== input + billedOutput) || (typeof reasoning === "number" && reasoning > billedOutput)) {
    return { usage, micro: null };
  }
  return { usage: { ...usage, completion_tokens: billedOutput, total_tokens: input + billedOutput }, micro: cloudflareMicroNeurons(input, billedOutput) };
}

async function dailyUsage(db: Db, account: string, now: Date) {
  const reset = utcReset(now);
  const start = new Date(reset.getTime() - DAY_MS);
  // Include recent requests that could have crossed midnight. Charge uncertain ones in both
  // possible cycles. Receipt recovery never deletes a reservation within its quota window.
  const crossing = new Date(start.getTime() - CLOUDFLARE_TIMEOUT_MS - BILLING_TIMEOUT_MS - 15_000);
  const [row] = await db<{ used: number; held: number; rpm: number; minuteReset: Date | null }[]>`
    SELECT coalesce(sum(coalesce((usage->>'cloudflare_settled_micro')::bigint, (usage->>'cloudflare_reserved_micro')::bigint)), 0)::float8 AS used,
           coalesce(sum((usage->>'cloudflare_reserved_micro')::bigint) FILTER (WHERE NOT (usage ? 'cloudflare_settled_micro')), 0)::float8 AS held,
           count(*) FILTER (WHERE started_at > ${new Date(now.getTime() - 60_000)})::int AS rpm,
           min(started_at) FILTER (WHERE started_at > ${new Date(now.getTime() - 60_000)}) + interval '1 minute' AS "minuteReset"
    FROM receipt_attempts
    WHERE service = 'cloudflare' AND origin = 'live' AND started_at >= ${crossing} AND started_at < ${reset}
      AND (started_at >= ${start} OR finished_at IS NULL OR finished_at >= ${start} OR status = 'unknown')
      AND usage->>'cloudflare_account' = ${account} AND NOT coalesce((usage->>'cloudflare_unsent')::boolean, false)`;
  return { ...row!, start, reset };
}

type ProviderState = { reason: string; until?: string; rateFailures?: number };
async function providerState(db: Db, key: string) {
  const [row] = await db<{ value: ProviderState }[]>`SELECT value FROM settings WHERE key = ${key}`;
  return row?.value;
}

function deferred(reason: string, until: Date, now: Date) {
  return new BudgetExceededError("cloudflare", reason, Math.max(1, Math.ceil((until.getTime() - now.getTime()) / 1000)));
}

/** Called under paidRequest's PostgreSQL service lock. The attempt and reservation commit together. */
export async function reserveCloudflare(tx: Db, config: Config, micro: number, priority = false, at?: Date) {
  const now = at ?? (await modelQuotaClock(tx)).now;
  const pause = await providerState(tx, cooldownKey(config.account));
  if (pause?.until && Date.parse(pause.until) > now.getTime()) throw deferred(pause.reason, new Date(pause.until), now);
  const used = await dailyUsage(tx, config.account, now);
  if (used.used + micro > config.hard * MICRO) throw deferred("daily hard Neuron limit", used.reset, now);
  if (!priority && used.used + micro > config.soft * MICRO) throw deferred("daily soft Neuron limit", used.reset, now);
  if (used.rpm >= RPM) throw deferred("request rate limit", used.minuteReset!, now);
}

const subscription = z.object({
  state: z.string().optional(), price: z.number().optional(),
  rate_plan: z.object({ id: z.string().min(1) }),
});
const subscriptions = z.object({ success: z.literal(true), result: z.array(subscription),
  result_info: z.object({ total_pages: z.number().optional(), total_count: z.number().optional() }).optional() });

export function freeSubscriptionState(body: unknown): boolean {
  const parsed = subscriptions.safeParse(body);
  if (!parsed.success) return false;
  const { result, result_info: info } = parsed.data;
  if ((info?.total_pages ?? 1) > 1 || (info?.total_count ?? result.length) > result.length) return false;
  return result.every(({ rate_plan, price, state }) => {
    if (["Cancelled", "Expired"].includes(state ?? "")) return true;
    if (/AI[_ -]?GATEWAY/i.test(rate_plan.id)) return false;
    if (!/WORKERS/i.test(rate_plan.id)) return true;
    return /^WORKERS[_ -]?FREE$/i.test(rate_plan.id) && price === 0;
  });
}

async function settle(attempt: number, micro: number, evidence: Record<string, unknown> = {}, cost?: number) {
  await sql.begin(async tx => {
    await annotateReceiptAttempt(tx, attempt, { cloudflare_settled_micro: micro, ...evidence },
      cost === undefined ? undefined : { requestId: null, cost: String(cost) });
  });
}

function retryAfterMs(response: Response, now: number) {
  const header = response.headers.get("retry-after")?.trim();
  const delay = header && /^\d+$/.test(header) ? Number(header) * 1000 : Date.parse(header ?? "") - now;
  return Number.isFinite(delay) ? Math.max(1000, Math.min(delay, DAY_MS * 365)) : 0;
}

type Verification = { response: Response; text: string };
let billing: { key: string; at: number; flight: Promise<Verification> } | undefined;

export function cloudflareUnsent(attempt: number) {
  return settle(attempt, 0, { cloudflare_unsent: true });
}

export async function checkCloudflareDispatch(config: Config, attempt: number): Promise<BudgetExceededError | null> {
  const checkActive = async () => {
    if (shutdownSignal.signal.aborted || !modelCallsEnabled() || configurationBlock() || accountId() !== config.account) {
      await settle(attempt, 0, { cloudflare_unsent: true });
      throw new ProviderRejectedError("Cloudflare dispatch stopped before inference", null, false, true);
    }
  };
  await checkActive();
  const ttl = Number(process.env.CLOUDFLARE_BILLING_CACHE_TTL_SECONDS ?? 120);
  const cacheable = Number.isSafeInteger(ttl) && ttl > 0;
  const key = sha256(JSON.stringify([config.baseUrl, config.account, config.billingKey]));
  const verify = async () => {
    const response = await fetch(`${config.baseUrl}/subscriptions`, {
      ...providerTransport,
      headers: { authorization: `Bearer ${config.billingKey}` }, redirect: "error", signal: AbortSignal.timeout(BILLING_TIMEOUT_MS),
    });
    return { response, text: await responseText(response) };
  };
  const age = billing && Date.now() - billing.at;
  const entry = cacheable && billing?.key === key && age !== undefined && age >= 0 && age < ttl * 1000
    ? billing : { key, at: Date.now(), flight: verify() };
  if (cacheable) billing = entry;
  else billing = undefined;
  let response: Response;
  let text: string;
  try {
    ({ response, text } = await entry.flight);
  } catch {
    if (billing === entry) billing = undefined;
    await settle(attempt, 0, { cloudflare_unsent: true });
    if (shutdownSignal.signal.aborted) throw new ProviderRejectedError("Cloudflare dispatch stopped before inference", null, false, true);
    return cooldown(config, "billing verification temporarily unavailable", new Date(Date.now() + 15_000), true);
  }
  if (!response.ok && billing === entry) billing = undefined;
  if (response.status === 429 || response.status >= 500) {
    await settle(attempt, 0, { cloudflare_unsent: true });
    const now = Date.now();
    const delay = response.status === 429 ? retryAfterMs(response, now) : 0;
    return cooldown(config, "billing verification temporarily unavailable", new Date(now + Math.max(15_000, delay)), true);
  }
  let confirmed = false;
  if (response.ok) {
    try { confirmed = freeSubscriptionState(JSON.parse(text)); } catch { confirmed = false; }
  }
  if (!confirmed || (cacheable && entry !== billing)) {
    if (billing === entry) billing = undefined;
    const reason = "Workers Free could not be verified against account subscriptions";
    console.warn(JSON.stringify({ event: "ai.cloudflare.billing_cooldown", reason }));
    await settle(attempt, 0, { cloudflare_unsent: true });
    return cooldown(config, reason, new Date(Date.now() + 15 * 60_000));
  }
  await checkActive();
  const pause = await providerState(sql, cooldownKey(config.account));
  if (pause?.until && Date.parse(pause.until) > Date.now()) {
    await cloudflareUnsent(attempt);
    return deferred(pause.reason, new Date(pause.until), new Date());
  }
  return null;
}

async function cooldown(config: Config, reason: string, requestedUntil: Date, rateLimited = false) {
  const key = cooldownKey(config.account);
  const until = await sql.begin(async tx => {
    await tx`SELECT pg_advisory_xact_lock(hashtext('budget:cloudflare'))`;
    const now = Date.now();
    const old = await providerState(tx, key);
    const previous = Date.parse(old?.until ?? "");
    const failures = rateLimited && old?.reason === reason && previous > now - 15 * 60_000 ? (old.rateFailures ?? 0) : 0;
    const backoffUntil = rateLimited ? now + 1000 * 2 ** Math.min(failures, 6) : 0;
    const until = new Date(Math.max(+requestedUntil, backoffUntil));
    if (previous > +until) return new Date(previous);
    await tx`INSERT INTO settings (key, value, updated_by)
      VALUES (${key}, ${tx.json({ reason, until: until.toISOString(), ...(rateLimited ? { rateFailures: Math.min(failures + 1, 7) } : {}) })}, 'cloudflare')
      ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()`;
    return until;
  });
  return deferred(reason, until, new Date());
}

export class CloudflareHttpError extends ProviderRejectedError {
  constructor(status: number) {
    super(`Cloudflare HTTP ${status}: upstream unavailable`, status, [500, 502, 503, 504].includes(status));
  }
}

export async function countTranslationCacheHits(count: number) {
  if (!count) return;
  await sql`INSERT INTO settings (key, value, updated_by)
    VALUES ('model.translation.cache_hits.' || (clock_timestamp() AT TIME ZONE 'UTC')::date::text, to_jsonb(${count}::int), 'translation')
    ON CONFLICT (key) DO UPDATE SET value = to_jsonb(settings.value::int + ${count}::int), updated_at = now()`;
}

export async function translationCacheHits(since: Date, db: Db = sql) {
  const [row] = await db<{ hits: number }[]>`SELECT coalesce(sum(value::int), 0)::float8 AS hits FROM settings
    WHERE key LIKE 'model.translation.cache_hits.%'
      AND key >= 'model.translation.cache_hits.' || (${since}::timestamptz AT TIME ZONE 'UTC')::date::text`;
  return row!.hits;
}

export async function cloudflareResponse(config: Config, attempt: number, response: Response, reply: Record<string, unknown> | null, reserved: number) {
  const rawUsage = record(reply?.usage);
  const reportedCost = rawUsage?.cost ?? rawUsage?.total_cost ?? reply?.cost ?? reply?.total_cost;
  const cost = typeof reportedCost === "number" || typeof reportedCost === "string" ? Number(reportedCost) : null;
  const { usage, micro } = cloudflareUsage(rawUsage);
  const positiveCost = reportedCost !== undefined && reportedCost !== null && reportedCost !== 0 && !isZero(reportedCost);
  const errors = Array.isArray(reply?.errors) ? reply.errors : [];
  const codes = [...new Set(errors.map(e => record(e)?.code).concat(rejectionDetail(JSON.stringify(reply)).code)
    .filter(code => (typeof code === "number" || typeof code === "string") && /^\d{3,5}$/.test(String(code))).map(Number))];
  const status = response.status;
  const rateLimited = status === 429 || codes.includes(3036) || codes.includes(3040);
  const messages = codes.includes(4006) ? [reply, record(reply?.error), ...errors.map(record)].flatMap(error => [error?.message, error?.description])
    .concat(reply?.error).filter(message => typeof message === "string") : [];
  // The direct API has returned 4006 for both free-allocation exhaustion and temporary capacity.
  const freeAllocation = codes.includes(3036) || codes.includes(4006) && messages.some(message =>
    /\b(?:used up|exhausted|exceeded) (?:your |the )?daily free allocation\b|\bdaily free allocation\b.{0,60}\b(?:exhausted|exceeded)\b/i.test(message));
  const capacity = codes.includes(3040) || codes.includes(4006) && messages.some(message =>
    /\b(?:temporarily at capacity|out of capacity|capacity temporarily exceeded)\b/i.test(message));
  const rateReason = freeAllocation ? "account daily free allocation exhausted" : capacity ? "upstream capacity unavailable" : "upstream rate limit";
  const now = new Date();
  const retryMs = rateLimited ? retryAfterMs(response, now.getTime()) : 0;
  const evidence = rateLimited ? { cloudflare_rate_limit: { status, codes, reason: rateReason, retryAfterSeconds: retryMs ? retryMs / 1000 : null } } : {};
  if (positiveCost || status === 402 || codes.includes(5035) || (reply?.model && reply.model !== CLOUDFLARE_MODEL) || (micro !== null && micro > reserved)) {
    billing = undefined;
    const reason = positiveCost ? "provider returned unexpected inference cost" : status === 402 || codes.includes(5035)
      ? "provider requested paid access" : "provider model or metering exceeded the request policy";
    console.warn(JSON.stringify({ event: "ai.cloudflare.billing_cooldown", reason }));
    if (micro !== null || (positiveCost && cost !== null && Number.isFinite(cost) && cost > 0)) {
      await settle(attempt, micro ?? reserved, { ...usage, ...evidence }, positiveCost && cost !== null && Number.isFinite(cost) && cost > 0 ? cost : undefined);
    } else if (rateLimited) {
      await annotateReceiptAttempt(sql, attempt, evidence);
    }
    throw await cooldown(config, reason, new Date(Date.now() + 15 * 60_000));
  }
  const rejected = !response.ok || Boolean(reply?.error) || (reply?.success === false) || errors.length > 0;
  if (!rejected) return { usage, settlement: { cloudflare_billing_checked: true,
    ...(micro !== null ? { cloudflare_settled_micro: micro } : {}) } };
  if (micro !== null) await settle(attempt, micro, { ...usage, ...evidence });
  // Known admission refusals get a zero settlement. A timeout, 5xx or malformed success may have run.
  if (micro === null && ([401, 403, 404, 410, 413, 429].includes(status) || [3003, 3006, 3036, 3040, 3042, 5007, 5028].some(code => codes.includes(code)))) {
    await settle(attempt, 0, evidence);
  }
  if (codes.includes(3036)) throw await cooldown(config, rateReason, utcReset(now));
  if (rateLimited && freeAllocation) {
    // The enforcement window reported for 4006 can disagree with the UTC dashboard cycle.
    const recheckAt = Math.min(utcReset(now).getTime(), now.getTime() + MODEL_RECHECK_SECONDS * 1000);
    throw await cooldown(config, rateReason, new Date(retryMs ? now.getTime() + retryMs : recheckAt));
  }
  if (rateLimited) {
    const until = new Date(now.getTime() + retryMs);
    throw await cooldown(config, rateReason, until, true);
  }
  if ([401, 403, 404, 410].includes(status) || codes.includes(5007)) {
    throw await cooldown(config, "provider authentication or model unavailable", new Date(now.getTime() + 15 * 60_000));
  }
  throw new CloudflareHttpError(status);
}

export async function cloudflareOverview(at?: Date, db: Db = sql) {
  if (!cloudflareTranslationEnabled() && !validAccount(accountId())) return null;
  const now = at ?? (await modelQuotaClock(db)).now;
  const blocked = configurationBlock();
  const account = accountId();
  const caps = limits();
  const used = validAccount(account) ? await dailyUsage(db, account, now) : null;
  const pause = validAccount(account) ? await providerState(db, cooldownKey(account)) : undefined;
  const [health] = validAccount(account) ? await db<{ value: ModelCircuit }[]>`
    SELECT value FROM settings WHERE key = ${`model.circuit.cloudflare:${account}`}` : [];
  const circuitUntil = activeCircuitUntil(health?.value, now.getTime());
  const consumed = (used?.used ?? 0) / MICRO;
  const [activity] = validAccount(account) ? await db<{ checked: boolean; rollingMicro: number }[]>`
    SELECT coalesce(bool_or(started_at >= ${used!.start} AND usage ? 'cloudflare_billing_checked'), false) AS checked,
      coalesce(sum(coalesce((usage->>'cloudflare_settled_micro')::bigint, (usage->>'cloudflare_reserved_micro')::bigint)), 0)::float8 AS "rollingMicro"
    FROM receipt_attempts WHERE service = 'cloudflare' AND origin = 'live'
      AND started_at > ${new Date(now.getTime() - DAY_MS)} AND started_at <= ${now} AND usage->>'cloudflare_account' = ${account}` : [];
  const [rateLimit] = validAccount(account) ? await db<{
    at: Date; detail: { status: number; codes: number[]; reason?: string; retryAfterSeconds: number | null } | null;
  }[]>`
    SELECT started_at AS at, usage->'cloudflare_rate_limit' AS detail FROM receipt_attempts
    WHERE service = 'cloudflare' AND origin = 'live' AND started_at > ${new Date(now.getTime() - DAY_MS)}
      AND usage->>'cloudflare_account' = ${account} AND (usage ? 'cloudflare_rate_limit' OR error LIKE 'Cloudflare HTTP 429:%')
    ORDER BY started_at DESC, id DESC LIMIT 1` : [];
  return {
    model: CLOUDFLARE_MODEL, enabled: cloudflareTranslationEnabled(), block: blocked, billingStop: null,
    cooldown: pause?.until && Date.parse(pause.until) > now.getTime() ? { reason: pause.reason, until: pause.until } : null,
    circuitUntil: circuitUntil === null ? null : new Date(circuitUntil).toISOString(),
    lastRateLimit: rateLimit ? { at: rateLimit.at.toISOString(), ...(rateLimit.detail ?? { status: 429, codes: [], retryAfterSeconds: null }) } : null,
    checkedToday: activity?.checked ?? false, free: FREE, soft: caps?.soft ?? null, hard: caps?.hard ?? null,
    rollingUsed: (activity?.rollingMicro ?? 0) / MICRO,
    used: consumed, held: (used?.held ?? 0) / MICRO, remaining: Math.max(0, FREE - consumed),
    resetAt: utcReset(now).toISOString(), valueAtListPrice: consumed * 0.011 / 1000,
  };
}
