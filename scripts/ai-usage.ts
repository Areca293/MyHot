import { closeDb, sql } from "@aihot/backend/db";
import { modelQuotaOverview } from "@aihot/backend/providers/model-quota";
import { activeCircuitUntil, modelCircuits } from "@aihot/backend/providers/circuit";
import { cloudflareOverview } from "@aihot/backend/providers/cloudflare";
import { modelCircuitKey } from "@aihot/backend/providers/llm";
import { MANAGED_MODELS, managedCredentials, managedFallback, managedRouting, managedTiers } from "@aihot/backend/providers/model-config";
import { checkOpenRouterPrice, openRouterStatus } from "@aihot/backend/providers/openrouter";
import { openRouterPaidOverview } from "@aihot/backend/providers/openrouter-paid";
import { validateProviderConfig } from "@aihot/backend/providers/config-validation";
import { enabledOpenRouterBackups } from "@aihot/backend/providers/openrouter-policy";
import { modelSources } from "@aihot/backend/editorial/models";

const args = process.argv.slice(2);
const checkConfigOnly = args.includes("--check-config");
const validFlags = ["--check-config", "--openrouter-price", "--openrouter-key"];
if (args.some((arg) => !validFlags.includes(arg))) {
  throw new Error("Usage: node scripts/ai-usage.ts [--check-config] [--openrouter-price] [--openrouter-key]");
}

const configIssues = validateProviderConfig();
if (checkConfigOnly) {
  console.log(JSON.stringify({ ok: configIssues.length === 0, configIssues }, null, 2));
  if (configIssues.length > 0) process.exitCode = 1;
} else {
  try {
    let openRouterPriceCheck: string | null = null;
    const backupPriceChecks: Record<string, string> = {};
    if (args.includes("--openrouter-price")) {
      try { await checkOpenRouterPrice(); openRouterPriceCheck = "verified"; }
      catch { openRouterPriceCheck = "unverified"; process.exitCode = 1; }
      for (const route of enabledOpenRouterBackups()) {
        try { await checkOpenRouterPrice(route); backupPriceChecks[route.id] = "verified"; }
        catch { backupPriceChecks[route.id] = "unverified"; process.exitCode = 1; }
      }
    }
    const [quotas, attempts, openRouter, openRouterPaid, route, cloudflare, circuits] = await Promise.all([
      modelQuotaOverview(),
      sql`
        SELECT a.service, a.model, r.purpose, count(*)::int AS attempts,
               count(*) FILTER (WHERE a.status = 'received')::int AS received,
               count(*) FILTER (WHERE a.status = 'failed')::int AS failed,
               count(*) FILTER (WHERE a.status IN ('pending', 'unknown'))::int AS unresolved,
               count(*) FILTER (WHERE a.attempt > 1)::int AS retries,
               count(*) FILTER (WHERE r.request->>'fallback' = 'true')::int AS fallback_attempts,
               sum(coalesce((r.request->>'batchSize')::int, 1)) AS items_requested,
               sum((a.usage->>'prompt_tokens')::bigint) AS actual_input,
               sum((a.usage->>'completion_tokens')::bigint) AS actual_completion,
               sum((a.usage#>>'{prompt_tokens_details,cached_tokens}')::bigint) AS reported_cached,
               sum((a.usage->>'total_tokens')::bigint) AS reported_total,
               sum(a.cost) FILTER (WHERE a.service = 'openrouter_paid') AS openrouter_paid_usd,
               sum((a.usage#>>'{completion_tokens_details,reasoning_tokens}')::bigint) AS reported_reasoning,
               sum((a.usage->>'estimated_prompt_tokens')::bigint) FILTER (WHERE a.usage->>'prompt_tokens' IS NULL) AS estimated_input_without_usage,
               sum((a.usage->>'estimated_completion_tokens')::bigint) FILTER (WHERE a.usage->>'completion_tokens' IS NULL) AS reserved_completion_without_usage,
               percentile_disc(0.95) WITHIN GROUP (ORDER BY a.latency_ms) AS p95_ms
        FROM receipt_attempts a JOIN receipts r ON r.id = a.receipt_id
        WHERE a.origin = 'live' AND a.model IS NOT NULL AND a.started_at > now() - interval '24 hours'
        GROUP BY a.service, a.model, r.purpose ORDER BY attempts DESC`,
      openRouterStatus(args.includes("--openrouter-key")),
      openRouterPaidOverview(),
      modelSources(),
      cloudflareOverview(),
      modelCircuits(),
    ]);
    const configuredRoutes = Object.fromEntries(Object.entries(route).map(([step, { model, source }]) =>
      [step, { model, source, firstBackup: managedFallback(model) }]));
    const asOf = new Date();
    const providers = Object.fromEntries(Object.entries(MANAGED_MODELS).map(([role, model]) => {
      const until = activeCircuitUntil(circuits[modelCircuitKey(role)], asOf.getTime());
      return [role, { provider: model.service, eligible: managedRouting() && Boolean(managedCredentials(model).apiKey),
        circuitUntil: until === null ? null : new Date(until) }];
    }));
    console.log(JSON.stringify({ asOf, configIssues, quotasAreLocalEstimates: true, quotas, attemptsLast24Hours: attempts,
      openRouter: { ...openRouter, cooldowns: openRouter.cooldowns.filter(({ value }) => value.until > asOf.getTime()),
        priceCheck: openRouterPriceCheck, backupPriceChecks }, openRouterPaid, cloudflare,
      tiers: managedTiers(), route: configuredRoutes, providers }, null, 2));
  } finally {
    await closeDb();
  }
}
