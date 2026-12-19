import { z } from "zod";
import {
  OPERATOR_IDS, type AdminProviderModel, type AdminProviderPrice, type AdminProviderQuota, type AdminProvidersOverview,
  type AdminProviderUsage, type BeforeJson, type OperatorId, type ProviderCurrency,
} from "@aihot/contracts/admin";
import { audit } from "../audit.ts";
import { adminSql as sql } from "../db.ts";
import { canSyncProvider, configuredProviders, readProviderBalances, syncProviderBalance } from "../providers/balance-sync.ts";
import { CLOUDFLARE_MODEL, CLOUDFLARE_ROLE, cloudflareBlockReason, cloudflareOverview, cloudflareTranslationEnabled } from "../providers/cloudflare.ts";
import { fortytwoOverview } from "../providers/fortytwo.ts";
import { FORTYTWO_MODEL, FORTYTWO_ROLE, fortytwoBlockReason } from "../providers/fortytwo-policy.ts";
import { isFallbackOnlyRole, MANAGED_MODELS, managedCredentials, managedRouting, managedTiers } from "../providers/model-config.ts";
import { modelQuotaOverview } from "../providers/model-quota.ts";
import { enabledOpenRouterBackups, openRouterBlockReason, primaryOpenRouterRoute } from "../providers/openrouter-policy.ts";
import { openRouterPaidOverview } from "../providers/openrouter-paid.ts";
import { OPENROUTER_PAID_ROLE, openRouterPaidBlockReason, openRouterPaidModel, openRouterPaidVision } from "../providers/openrouter-paid-policy.ts";
import { cachedTokensSql, estimatedCharge, freshTokens, priceFor } from "../providers/prices.ts";
import { twitterStatus } from "../sources/twitter/collect.ts";
import { adminReads } from "./parallel.ts";

type Provider = AdminProvidersOverview["providers"][number];
const BILLING_MODELS: Record<OperatorId, Provider["billingModel"]> = {
  fortytwo: "free_rolling", openrouter: "free_rpd", gemini: "free_rpd", cloudflare: "free_neurons",
  groq: "free_rpd", openrouter_paid: "token", llm: "token", weir: "free_credits", brightdata: "free_records",
};
const SERVICES: Partial<Record<string, OperatorId>> = { "twitter-weir": "weir", "twitter-brightdata": "brightdata", deepseek: "llm" };
const operator = (service: string): OperatorId => SERVICES[service] ?? service as OperatorId;
const DAY = 86_400_000;

const noUsage = (): AdminProviderUsage => ({ calls: 0, tokensFresh: 0, tokensCached: 0, tokensOut: 0, neurons: 0, credits: 0, spendByCurrency: {} });

function spend(target: AdminProviderUsage, currency: string | null, kind: "actual" | "estimate", amount: number) {
  if (currency !== "CNY" && currency !== "USD") return;
  const bucket = target.spendByCurrency[currency] ??= { actual: 0, estimate: 0 };
  bucket[kind] += amount;
}

function add(target: AdminProviderUsage, row: AdminProviderUsage) {
  for (const k of ["calls", "tokensFresh", "tokensCached", "tokensOut", "neurons", "credits"] as const) target[k] += row[k];
  for (const [currency, cost] of Object.entries(row.spendByCurrency)) {
    spend(target, currency, "actual", cost.actual);
    spend(target, currency, "estimate", cost.estimate);
  }
}

interface Usage {
  service: string; model: string | null; purpose: string; day: string; currency: ProviderCurrency | null;
  calls: number; tokens: number; cached: number; output: number; neurons: number; credits: number;
  actual: number | null; estimate: number | null; unpricedTokens: number; unpricedCached: number; unpricedOutput: number;
}

interface Price {
  service: string; model: string; currency: ProviderCurrency;
  input_per_mtok: number | null; cached_per_mtok: number | null; output_per_mtok: number | null;
}

const quota = (name: string, used: number, limit: number, softCap: number | null = null, resetAt: Date | string | null = null, held = 0): AdminProviderQuota =>
  ({ name, used, limit, softCap, resetAt: resetAt instanceof Date ? resetAt.toISOString() : resetAt, held, source: "ledger_only" });

/** Automatically discovers every currently configured model for an operator from live env/registry. */
function operatorModels(id: OperatorId): AdminProviderModel[] {
  if (id === "fortytwo") {
    return [{ id: FORTYTWO_MODEL, role: FORTYTWO_ROLE, active: managedRouting() && !fortytwoBlockReason() }];
  }
  if (id === "openrouter") {
    const active = managedRouting() && !openRouterBlockReason();
    return [primaryOpenRouterRoute(), ...enabledOpenRouterBackups()].map(route => ({
      id: route.id, role: route.role, active,
    }));
  }
  if (id === "openrouter_paid") {
    return [{
      id: openRouterPaidModel(),
      role: OPENROUTER_PAID_ROLE,
      active: managedRouting() && !openRouterPaidBlockReason(),
      vision: openRouterPaidVision(),
      fallbackOnly: true,
    }];
  }
  if (id === "cloudflare") {
    return [{ id: CLOUDFLARE_MODEL, role: CLOUDFLARE_ROLE, active: cloudflareTranslationEnabled() && !cloudflareBlockReason() }];
  }
  if (id === "gemini" || id === "groq") {
    const seen = new Map<string, AdminProviderModel>();
    for (const [role, spec] of Object.entries(MANAGED_MODELS)) {
      if (spec.service !== id) continue;
      const active = managedRouting() && Boolean(managedCredentials(spec).apiKey);
      const existing = seen.get(spec.model);
      if (!existing) {
        seen.set(spec.model, { id: spec.model, role, active, vision: spec.vision === true, fallbackOnly: isFallbackOnlyRole(role) });
      } else if (active && !existing.active) {
        existing.active = true;
      }
    }
    return [...seen.values()];
  }
  if (id === "llm") {
    const model = process.env.LLM_MODEL?.trim();
    return model ? [{ id: model, role: "default", active: Boolean(process.env.LLM_API_KEY?.trim()), vision: process.env.LLM_VISION === "true" }] : [];
  }
  return [];
}

export async function providersOverview(days: number, includeUnconfigured: boolean): Promise<BeforeJson<AdminProvidersOverview>> {
  const now = new Date();
  const since = new Date(now.getTime() - days * DAY);
  const configured = configuredProviders();
  const ids = OPERATOR_IDS.filter(id => includeUnconfigured || configured[id]);
  const active = OPERATOR_IDS.filter(id => configured[id]);
  const services = [...ids, ...Object.entries(SERVICES).filter(([, id]) => id && ids.includes(id)).map(([service]) => service)];
  const managed = (["gemini", "groq", "openrouter", "openrouter_paid"] as const).filter(id => configured[id]);
  const [official, prices, rows, recent, fortytwo, cloudflare, x, modelLimits, [openrouterBilling], openrouterPaid] = await adminReads([
    () => readProviderBalances(sql),
    () => sql<Price[]>`SELECT service, model, currency, input_per_mtok, cached_per_mtok, output_per_mtok
      FROM service_prices WHERE service = ANY(${services}) ORDER BY service, model`,
    () => sql<Usage[]>`
      SELECT a.service, a.model, r.purpose, (a.started_at AT TIME ZONE 'UTC')::date::text AS day, a.currency, count(*)::int AS calls,
             coalesce(sum((a.usage->>'prompt_tokens')::bigint), 0) AS tokens,
             coalesce(sum(${cachedTokensSql(sql`a.usage`)}), 0) AS cached,
             coalesce(sum((a.usage->>'completion_tokens')::bigint), 0) AS output,
             coalesce(sum((a.usage->>'cloudflare_settled_micro')::bigint), 0)::float8 / 1000000 AS neurons,
             coalesce(sum(q.consumed_units), 0) AS credits,
             sum(a.cost) FILTER (WHERE a.cost_basis = 'actual') AS actual,
             sum(a.cost) FILTER (WHERE a.cost_basis = 'estimated') AS estimate,
             coalesce(sum((a.usage->>'prompt_tokens')::bigint) FILTER (WHERE a.cost IS NULL), 0) AS "unpricedTokens",
             coalesce(sum(${cachedTokensSql(sql`a.usage`)}) FILTER (WHERE a.cost IS NULL), 0) AS "unpricedCached",
             coalesce(sum((a.usage->>'completion_tokens')::bigint) FILTER (WHERE a.cost IS NULL), 0) AS "unpricedOutput"
      FROM receipt_attempts a JOIN receipts r ON r.id = a.receipt_id
      LEFT JOIN twitter_quota_charges q ON q.attempt_id = a.id
      WHERE a.origin = 'live' AND a.started_at >= ${since} AND a.service = ANY(${services})
        AND NOT coalesce(a.usage ? 'cloudflare_unsent', false) AND a.usage->>'fortytwo_state' IS DISTINCT FROM 'unsent'
        AND a.usage#>>'{openrouter_paid,status}' IS DISTINCT FROM 'unsent'
      GROUP BY 1, 2, 3, 4, 5 ORDER BY 4, 1, 2`,
    () => sql<{ at: Date; service: string; model: string | null; kind: string; detail: string }[]>`
      SELECT a.started_at AS at, a.service, a.model,
        CASE WHEN a.usage ?| array['fortytwo_fallback','cloudflare_fallback','openrouter_paid_fallback'] THEN 'fallback'
             WHEN a.error LIKE '%429%' THEN 'rate_limit' ELSE a.status END AS kind,
        left(coalesce(a.error, a.usage->>'fortytwo_fallback', a.usage->>'cloudflare_fallback', a.usage->>'openrouter_paid_fallback', a.status), 220) AS detail
      FROM receipt_attempts a WHERE a.origin = 'live' AND a.started_at >= ${since} AND a.service = ANY(${services})
        AND (a.status IN ('failed', 'unknown') OR a.usage ?| array['fortytwo_fallback','cloudflare_fallback','openrouter_paid_fallback'])
      ORDER BY a.started_at DESC, a.id DESC LIMIT 40`,
    () => active.includes("fortytwo") ? fortytwoOverview(sql) : Promise.resolve(null),
    () => active.includes("cloudflare") ? cloudflareOverview(now, sql) : Promise.resolve(null),
    () => active.includes("weir") || active.includes("brightdata") ? twitterStatus(sql) : Promise.resolve(null),
    () => managed.length ? modelQuotaOverview(now, sql, managed) : Promise.resolve([]),
    () => sql<{ value: { status?: string } }[]>`SELECT value FROM settings WHERE key = 'model.openrouter.billing'`,
    () => active.includes("openrouter_paid") ? openRouterPaidOverview(days, sql) : Promise.resolve(null),
  ]);
  const totals = noUsage();
  const byDay = new Map<string, AdminProvidersOverview["dailySeries"][number]>();
  const byPurpose = new Map<string, AdminProvidersOverview["byPurpose"][number]>();
  const periods = new Map<OperatorId, AdminProviderUsage>();
  for (const row of rows) {
    const id = operator(row.service);
    // Drivers can expose SUM(bigint) as numeric text. Keep all API counters numeric.
    const tokens = Number(row.tokens);
    const cached = Number(row.cached);
    const usage = { ...noUsage(), calls: row.calls, tokensFresh: freshTokens(tokens, cached), tokensCached: cached,
      tokensOut: Number(row.output), neurons: row.neurons, credits: Number(row.credits) };
    if (row.actual !== null) spend(usage, row.currency, "actual", Number(row.actual));
    if (row.estimate !== null) spend(usage, row.currency, "estimate", Number(row.estimate));
    const price = id === "llm" ? priceFor(prices, row.service, row.model) ?? priceFor(prices, "llm", row.model) : undefined;
    if (price && (Number(row.unpricedTokens) || Number(row.unpricedOutput))) {
      spend(usage, price.currency, "estimate", estimatedCharge(price, {
        fresh: freshTokens(Number(row.unpricedTokens), Number(row.unpricedCached)), cached: Number(row.unpricedCached), output: Number(row.unpricedOutput),
      }));
    }

    const dayKey = `${row.day}:${id}`;
    const daily = byDay.get(dayKey) ?? { ...noUsage(), day: row.day, provider: id };
    const purpose = byPurpose.get(row.purpose) ?? { ...noUsage(), purpose: row.purpose };
    const period = periods.get(id) ?? noUsage();
    for (const target of [totals, daily, purpose, period]) add(target, usage);
    byDay.set(dayKey, daily);
    byPurpose.set(row.purpose, purpose);
    periods.set(id, period);
  }

  const tiers = managedRouting() ? managedTiers() : [];
  const providers: Provider[] = ids.map(id => {
    const quotas: AdminProviderQuota[] = [];
    const snapshot = configured[id] ? official[id] ?? null : null;
    const xProvider = x?.providers.find(p => p.name === id);
    const limitRows = modelLimits.filter(row => row.provider === id);
    let health: string | null = null;
    if (id === "fortytwo" && fortytwo) {
      health = fortytwo.blocked ?? fortytwo.cooldowns[0]?.reason ?? fortytwo.priceError ?? fortytwo.configWarnings[0] ?? null;
      if (fortytwo.limits) {
        for (const metric of ["dailyInput", "dailyOutput"] as const) {
          quotas.push(quota(metric, fortytwo.used[metric], fortytwo.limits.hard[metric], fortytwo.limits.soft[metric], fortytwo.used.dayReset));
        }
      }
    }
    if (id === "cloudflare" && cloudflare) {
      health = cloudflare.block ?? cloudflare.cooldown?.reason ?? null;
      quotas.push(quota("Neurons / UTC day", cloudflare.used, cloudflare.hard ?? cloudflare.free, cloudflare.soft, cloudflare.resetAt, cloudflare.held));
    }
    if (id === "openrouter" && openrouterBilling?.value.status) health = `Billing: ${openrouterBilling.value.status}`;
    if (id === "openrouter_paid" && openrouterPaid) {
      const b = openrouterPaid.budgets;
      health = openrouterPaid.blocked
        ?? openrouterPaid.cooldownReason
        ?? (b.dailyRemainingUsd <= 0 ? "Daily USD budget exhausted"
          : b.monthlyRemainingUsd <= 0 ? "Monthly USD budget exhausted" : null);
      quotas.push(quota("USD / UTC day", b.dailySpentUsd, b.dailyLimitUsd, null, b.dayResetAt, b.dailyReservedUsd));
      quotas.push(quota("USD / UTC month", b.monthlySpentUsd, b.monthlyLimitUsd, null, b.monthResetAt, b.monthlyReservedUsd));
    }
    const models = new Set<string>();
    for (const entry of limitRows) {
      const { used, limits } = id === "openrouter" || id === "openrouter_paid" ? entry.shared : entry;
      const label = id === "openrouter" ? "OpenRouter" : id === "openrouter_paid" ? "OpenRouter Paid" : entry.model;
      if (models.has(label)) continue;
      models.add(label);
      health ??= entry.cooldown[0]?.reason ?? null;
      for (const metric of ["rpm", "tpm", "rpd", "tpd"] as const) {
        if (!limits[metric]) continue;
        const softCap = metric === "rpm" ? limits.softRpm : metric === "tpm" ? limits.softTpm : metric === "rpd" ? limits.softRpd : null;
        quotas.push(quota(`${label} ${metric.toUpperCase()}`, used[metric], limits[metric], softCap,
          metric === "rpm" || metric === "tpm" ? used.minuteReset : used.dayReset));
      }
    }
    if (xProvider) {
      const q = xProvider.quota;
      health = xProvider.configuration ?? (xProvider.circuit && xProvider.circuit.until > now.getTime() ? xProvider.circuit.reason : null);
      if (q.dailyCap) quotas.push(quota("UTC day", q.daily.used, q.dailyCap, null, new Date(now.getTime() - now.getTime() % DAY + DAY), q.daily.held));
      if (q.monthlyCap) quotas.push(quota("Month", q.monthly.used, q.monthlyCap, null, q.resetsAt, q.monthly.held));
    }
    for (const metric of ["rpd", "tpm", "monthly"] as const) {
      const reported = snapshot?.[metric];
      if (reported && (!reported.resetAt || Date.parse(reported.resetAt) > now.getTime())) {
        quotas.push({ ...quota(metric.toUpperCase(), reported.limit - reported.remaining, reported.limit, null, reported.resetAt), source: "official" });
      }
    }
    const period = periods.get(id) ?? noUsage();
    const runways = snapshot?.balances?.flatMap(balance => {
      const spend = period.spendByCurrency[balance.currency];
      return spend && spend.actual + spend.estimate > 0 ? [Math.max(0, balance.remaining) * days * 24 / (spend.actual + spend.estimate)] : [];
    }) ?? [];
    const tier = id === "openrouter_paid" ? (managedRouting() ? 4 : null)
      : (() => {
        const index = tiers.findIndex(members => members.some(member => member === id));
        return index < 0 ? null : index + 1;
      })();
    return { id, configured: configured[id], billingModel: BILLING_MODELS[id], tier,
      health, official: snapshot, models: operatorModels(id), quotas, period, runwayHours: runways.length ? Math.min(...runways) : null,
      priceVerifiedAt: id === "fortytwo" ? fortytwo?.priceVerifiedAt ?? null : null,
      syncCapability: id === "groq" ? "passive" : canSyncProvider(id) ? "official" : "ledger_only",
      tariff: prices.filter(p => operator(p.service) === id).map(p => ({
        model: p.model, currency: p.currency, input: p.input_per_mtok, cached: p.cached_per_mtok, output: p.output_per_mtok,
      })),
    };
  });
  return { days, totals, providers, dailySeries: [...byDay.values()],
    byPurpose: [...byPurpose.values()].sort((a, b) => b.calls - a.calls),
    recentEvents: recent.map(event => ({ at: event.at, provider: operator(event.service), model: event.model, kind: event.kind, detail: event.detail })),
  };
}

export async function syncAdminProviders(id?: OperatorId) {
  const targets = id ? [id] : OPERATOR_IDS.filter(canSyncProvider);
  return { results: await adminReads(targets.map(target => () => syncProviderBalance(target, sql))) };
}

const rate = z.number().min(0).max(99_999_999).nullable();
const priceInput = z.object({
  model: z.string().trim().max(200).default(""),
  currency: z.enum(["USD", "CNY"]), input: rate, cached: rate, output: rate,
}).refine(value => value.input !== null || value.cached !== null || value.output !== null, "Enter at least one price");

export async function updateProviderPrice(service: string, input: unknown, actor: string): Promise<AdminProviderPrice> {
  if (service !== "llm") throw Object.assign(new Error("Only direct model tariffs can be edited."), { statusCode: 400 });
  const next = priceInput.parse(input);
  return sql.begin(async tx => {
    const [before] = await tx<Price[]>`SELECT service, model, currency, input_per_mtok, cached_per_mtok, output_per_mtok
      FROM service_prices WHERE service = ${service} AND model = ${next.model} FOR UPDATE`;
    await tx`INSERT INTO service_prices (service, model, currency, input_per_mtok, cached_per_mtok, output_per_mtok)
      VALUES (${service}, ${next.model}, ${next.currency}, ${next.input}, ${next.cached}, ${next.output})
      ON CONFLICT (service, model) DO UPDATE SET currency = EXCLUDED.currency, input_per_mtok = EXCLUDED.input_per_mtok,
        cached_per_mtok = EXCLUDED.cached_per_mtok, output_per_mtok = EXCLUDED.output_per_mtok, updated_at = clock_timestamp()`;
    await audit(actor, "provider.price", `service:${service}`, null, before ?? null, next, { db: tx });
    return next;
  });
}
