import { adminReads } from "./parallel.ts";
// Admin "模型与用量": the model each capability uses and where that choice comes from,
// the prompt versions in use, quality / latency / cost of the last days per model, and the switch history.
// A switch is audited and applies to new work only.
import type { AdminModels, BeforeJson } from "@aihot/contracts/admin";
import { adminSql as sql } from "../db.ts";
import { capabilities, capabilityAcceptsModel, fallbackModelFor, modelSources, setModelOverride } from "../editorial/models.ts";
import { MODELS, modelCircuitKey } from "../providers/llm.ts";
import { isFallbackOnlyRole, MANAGED_MODELS, managedDefault, managedRouting } from "../providers/model-config.ts";
import { cachedTokensSql, estimatedCharge, freshTokens, priceFor } from "../providers/prices.ts";
import { fortytwoOverview } from "../providers/fortytwo.ts";
import { FORTYTWO_ROLE } from "../providers/fortytwo-policy.ts";
import { activeCircuitUntil, modelCircuits } from "../providers/circuit.ts";
import { audit } from "../audit.ts";
import { cloudflareOverview, cloudflareTranslationPurpose, translationCacheHits } from "../providers/cloudflare.ts";
import { openRouterPaidOverview } from "../providers/openrouter-paid.ts";

interface UsageRow {
  purpose: string;
  service: string;
  model: string | null;
  prompt_version: string | null;
  calls: number;
  ok: number;
  failed: number;
  unknown: number;
  p50: number | null;
  p95: number | null;
  tokens_in: string | null;
  /** Prompt tokens served from the provider's cache, among those without a cost of their own. */
  tokens_cached: string | null;
  cached_total: string | null;
  tokens_out: string | null;
  fortytwo_cached: string | null;
  fortytwo_uncached: string | null;
  billed_calls: number;
  reasoning_tokens: string | null;
  total_tokens: string | null;
  translated: number;
  average_batch: number | null;
  failovers: number;
  neurons: number | null;
  /** Of calls without a cost of their own. */
  tokens_in_uncosted: string | null;
  tokens_out_uncosted: string | null;
  actual_cost: string | null;
  estimated_cost: string | null;
  currency: string | null;
}

export async function modelsOverview(days = 7): Promise<BeforeJson<AdminModels>> {
  const since = new Date(Date.now() - days * 86400_000);
  const [sources, circuits, usage, prices, history, cloudflare, cacheHits, recent, fortytwo, fortytwoFailovers, openrouterPaid] = await adminReads([
    () => modelSources(),
    () => modelCircuits(),
    () => sql<UsageRow[]>`
      SELECT r.purpose, a.service, a.model, r.request->>'promptVersion' AS prompt_version, count(*)::int AS calls,
             count(*) FILTER (WHERE a.status = 'received' AND NOT coalesce(a.usage ?| array['translation_unusable','fortytwo_unusable'], false))::int AS ok,
             count(*) FILTER (WHERE a.status = 'failed' OR a.usage ?| array['translation_unusable','fortytwo_unusable'])::int AS failed,
             count(*) FILTER (WHERE a.status = 'unknown')::int AS unknown,
             percentile_disc(0.5) WITHIN GROUP (ORDER BY a.latency_ms) AS p50,
             percentile_disc(0.95) WITHIN GROUP (ORDER BY a.latency_ms) AS p95,
             sum((a.usage->>'prompt_tokens')::bigint) AS tokens_in, sum((a.usage->>'completion_tokens')::bigint) AS tokens_out,
             sum((a.usage#>>'{prompt_tokens_details,cached_tokens}')::bigint) AS fortytwo_cached,
             sum((a.usage->>'uncached_input_tokens')::bigint) FILTER (WHERE a.usage->>'fortytwo_cache_reported' = 'true') AS fortytwo_uncached,
             count(*) FILTER (WHERE a.cost_basis = 'actual')::int AS billed_calls,
             sum((a.usage#>>'{completion_tokens_details,reasoning_tokens}')::bigint) AS reasoning_tokens,
             sum(coalesce((a.usage->>'total_tokens')::bigint,
                 (a.usage->>'prompt_tokens')::bigint + (a.usage->>'completion_tokens')::bigint)) AS total_tokens,
             coalesce(sum((a.usage->>'translated_items')::int), 0)::float8 AS translated,
             avg((r.request->>'batchSize')::int)::float8 AS average_batch,
             count(*) FILTER (WHERE a.usage ? 'cloudflare_fallback')::int AS failovers,
             sum(coalesce((a.usage->>'cloudflare_settled_micro')::bigint, (a.usage->>'cloudflare_reserved_micro')::bigint))::float8 / 1000000 AS neurons,
             sum((a.usage->>'prompt_tokens')::bigint) FILTER (WHERE a.cost IS NULL) AS tokens_in_uncosted,
             sum((a.usage->>'completion_tokens')::bigint) FILTER (WHERE a.cost IS NULL) AS tokens_out_uncosted,
             sum(${cachedTokensSql(sql`a.usage`)}) FILTER (WHERE a.cost IS NULL) AS tokens_cached,
             sum(${cachedTokensSql(sql`a.usage`)}) AS cached_total,
             sum(a.cost) FILTER (WHERE a.cost_basis = 'actual') AS actual_cost,
             sum(a.cost) FILTER (WHERE a.cost_basis = 'estimated') AS estimated_cost,
             max(a.currency) AS currency
      FROM receipt_attempts a JOIN receipts r ON r.id = a.receipt_id
      WHERE a.started_at >= ${since} AND a.origin = 'live' AND a.model IS NOT NULL
        AND NOT coalesce(a.usage ? 'cloudflare_unsent', false) AND a.usage->>'fortytwo_state' IS DISTINCT FROM 'unsent'
        AND a.usage#>>'{openrouter_paid,status}' IS DISTINCT FROM 'unsent'
      GROUP BY 1, 2, 3, 4 ORDER BY 1, 5 DESC`,
    () => sql<{ service: string; model: string; currency: string; input_per_mtok: string | null; cached_per_mtok: string | null; output_per_mtok: string | null }[]>`
      SELECT service, model, currency, input_per_mtok, cached_per_mtok, output_per_mtok FROM service_prices`,
    () => sql<BeforeJson<AdminModels["history"][number]>[]>`
      SELECT id::int AS id, created_at AS at, actor, subject, reason, before, after FROM audit_log WHERE action = 'models.switch' ORDER BY created_at DESC LIMIT 30`,
    () => cloudflareOverview(undefined, sql),
    () => translationCacheHits(since, sql),
    () => sql<BeforeJson<NonNullable<AdminModels["cloudflare"]>["recent"][number]>[]>`
      SELECT a.id, a.started_at AS at, r.purpose,
             CASE WHEN a.usage ? 'translation_unusable' THEN 'failed' ELSE a.status END AS status,
             a.latency_ms AS latency, (r.request->>'batchSize')::int AS batch, (a.usage->>'translated_items')::int AS translated
      FROM receipt_attempts a JOIN receipts r ON r.id = a.receipt_id
      WHERE a.service = 'cloudflare' AND a.origin = 'live' AND a.started_at >= ${since}
        AND NOT coalesce(a.usage ? 'cloudflare_unsent', false)
      ORDER BY a.started_at DESC, a.id DESC LIMIT 20`,
    () => fortytwoOverview(sql),
    () => sql<NonNullable<AdminModels["fortytwo"]>["failovers"]>`
      SELECT r.purpose, a.service AS provider, a.model, a.usage->>'fortytwo_fallback' AS reason, count(*)::int AS calls
      FROM receipt_attempts a JOIN receipts r ON r.id = a.receipt_id
      WHERE a.origin = 'live' AND a.started_at >= ${since} AND a.model IS NOT NULL AND a.usage ? 'fortytwo_fallback'
      GROUP BY 1, 2, 3, 4 ORDER BY calls DESC, 1, 2`,
    () => openRouterPaidOverview(days, sql),
  ]);
  // Cached prompt tokens at the cache price, the rest at the input price; calls that carry their own cost
  // are not estimated again. Match directly on the attempt's recorded service, never by guessing from MODELS.
  const priced = (u: UsageRow) => {
    if (u.service === "fortytwo") return null;
    if (u.estimated_cost !== null) return { amount: Number(u.estimated_cost), currency: u.currency ?? "USD" };
    const p = priceFor(prices, u.service, u.model);
    if (!p || (!p.input_per_mtok && !p.output_per_mtok)) return null;
    const cached = Number(u.tokens_cached ?? 0);
    const fresh = freshTokens(Number(u.tokens_in_uncosted ?? 0), cached);
    const amount = estimatedCharge(p, { fresh, cached, output: Number(u.tokens_out_uncosted ?? 0) });
    return { amount, currency: p.currency };
  };
  const now = Date.now();
  const steps = Object.entries(capabilities()).map(([key, c]) => {
    const backup = fallbackModelFor(key, sources[key]!.model);
    const primaryUntil = activeCircuitUntil(circuits[modelCircuitKey(sources[key]!.model)], now);
    const backupUntil = backup ? activeCircuitUntil(circuits[modelCircuitKey(backup)], now) : null;
    return {
      key,
      label: c.label,
      env: c.env,
      defaultModel: managedDefault(key, c.default, c.purposes),
      vision: !!c.vision,
      current: sources[key]!,
      fallback: backup ? { model: backup, primaryPaused: primaryUntil !== null, backupPaused: backupUntil !== null,
        nextProbeAt: primaryUntil === null ? null : new Date(primaryUntil).toISOString() } : null,
      usage: usage
        .filter((u) => (c.purposes.includes(u.purpose) || (key === "prefilter" && u.purpose === "prefilter_batch")))
        .map((u) => ({
          purpose: u.purpose,
          service: u.service,
          model: u.model,
          promptVersion: u.prompt_version,
          calls: u.calls,
          ok: u.ok,
          failed: u.failed,
          unknown: u.unknown,
          p50: u.p50,
          p95: u.p95,
          tokensIn: Number(u.tokens_in ?? 0),
          tokensCached: Number(u.cached_total ?? 0),
          tokensOut: Number(u.tokens_out ?? 0),
          ...(cloudflareTranslationPurpose(u.purpose) ? { translation: {
            reasoningTokens: u.reasoning_tokens === null ? null : Number(u.reasoning_tokens),
            totalTokens: u.total_tokens === null ? null : Number(u.total_tokens),
            translated: u.translated, averageBatch: u.average_batch, failovers: u.failovers, neurons: u.neurons,
          } } : {}),
          ...(u.service === "fortytwo" ? { fortytwo: {
            cachedInputTokens: u.fortytwo_cached === null ? null : Number(u.fortytwo_cached),
            uncachedInputTokens: u.fortytwo_uncached === null ? null : Number(u.fortytwo_uncached),
            reasoningTokens: u.reasoning_tokens === null ? null : Number(u.reasoning_tokens),
            totalTokens: u.total_tokens === null ? null : Number(u.total_tokens), billedCalls: u.billed_calls,
          } } : {}),
          actualCost: u.actual_cost === null ? null : Number(u.actual_cost),
          currency: u.currency,
          estimate: priced(u),
        })),
    };
  });
  const choices = Object.values(MODELS)
    .filter(m => !isFallbackOnlyRole(m.key) && (managedRouting() || !Object.hasOwn(MANAGED_MODELS, m.key)))
    .map((m) => ({ key: m.key, service: m.service, vision: !!m.vision }));
  const openUntil = activeCircuitUntil(circuits[modelCircuitKey(FORTYTWO_ROLE)], now);
  return { days, capabilities: steps, choices, history, cloudflare: cloudflare ? { ...cloudflare, cacheHits, recent } : null,
    fortytwo: fortytwo ? { ...fortytwo, circuitUntil: openUntil ? new Date(openUntil).toISOString() : null, failovers: fortytwoFailovers } : null,
    openrouterPaid };
}

/** Switches a capability to another registered model (or back to the environment/default when null). */
export async function switchModel(capability: string, model: string | null, reason: string, actor: string) {
  const c = capabilities()[capability];
  if (!c) throw Object.assign(new Error("unknown capability"), { statusCode: 400 });
  if (!reason.trim()) throw Object.assign(new Error("a reason is required"), { statusCode: 400 });
  if (model !== null) {
    if (isFallbackOnlyRole(model)) {
      throw Object.assign(new Error("openrouter-paid is strictly reserved as Tier 4 overflow fallback"), { statusCode: 400 });
    }
    const spec = MODELS[model];
    if (!Object.hasOwn(MODELS, model) || (!managedRouting() && Object.hasOwn(MANAGED_MODELS, model))) {
      throw Object.assign(new Error("unknown model"), { statusCode: 400 });
    }
    if (!capabilityAcceptsModel(c, spec!)) throw Object.assign(new Error("this model is unavailable for the capability"), { statusCode: 400 });
  }
  const before = (await modelSources())[capability];
  await setModelOverride(capability, model, actor);
  const after = (await modelSources())[capability];
  await audit(actor, "models.switch", `capability:${capability}`, reason, before ?? null, after ?? null);
  return { capability, before, after };
}
