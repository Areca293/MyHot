import { readFile } from "node:fs/promises";
import { z } from "zod";
import { closeDb, sql } from "@aihot/backend/db";
import { modelQuotaOverview } from "@aihot/backend/providers/model-quota";
import { activeCircuitUntil, modelCircuits } from "@aihot/backend/providers/circuit";
import { cloudflareOverview } from "@aihot/backend/providers/cloudflare";
import { modelCircuitKey } from "@aihot/backend/providers/llm";
import { MANAGED_MODELS, managedCredentials, managedFallback, managedRouting, managedTiers } from "@aihot/backend/providers/model-config";
import { checkOpenRouterPrice, openRouterStatus } from "@aihot/backend/providers/openrouter";
import { fortytwoOverview, fortytwoPendingAudit, reconcileFortytwo } from "@aihot/backend/providers/fortytwo";
import { fortytwoAccount } from "@aihot/backend/providers/fortytwo-policy";
import { enabledOpenRouterBackups } from "@aihot/backend/providers/openrouter-policy";
import { modelSources } from "@aihot/backend/editorial/models";

try {
  const args = process.argv.slice(2);
  const auditAt = args.indexOf("--fortytwo-reconcile");
  if ((auditAt >= 0 && (!args[auditAt + 1] || args[auditAt + 1]?.startsWith("--")))
    || args.some((arg, index) => !["--openrouter-price", "--openrouter-key", "--fortytwo-pending", "--fortytwo-reconcile"].includes(arg)
      && (auditAt < 0 || index !== auditAt + 1))) {
    throw new Error("Usage: node scripts/ai-usage.ts [--openrouter-price] [--openrouter-key] [--fortytwo-pending] [--fortytwo-reconcile <file.json>]");
  }
  const account = fortytwoAccount();
  if ((auditAt >= 0 || args.includes("--fortytwo-pending")) && !account) throw new Error("FORTYTWO_ACCOUNT_ID is required");
  if (auditAt >= 0 && account) {
    const entries = z.array(z.strictObject({ id: z.int().positive(), requestId: z.string(), cost: z.string() }))
      .parse(JSON.parse(await readFile(args[auditAt + 1]!, "utf8")));
    await reconcileFortytwo(account, entries);
  }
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
  const [quotas, attempts, openRouter, route, fortytwo, pending, cloudflare, circuits] = await Promise.all([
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
             sum((a.usage->>'uncached_input_tokens')::bigint) FILTER (WHERE a.usage->>'fortytwo_cache_reported' = 'true') AS reported_uncached,
             sum((a.usage->>'total_tokens')::bigint) AS reported_total,
             count(*) FILTER (WHERE a.usage ? 'fortytwo_fallback')::int AS fortytwo_fallback_attempts,
             sum(a.cost) FILTER (WHERE a.service = 'fortytwo' AND a.cost_basis = 'actual') AS fortytwo_audited_usd,
             sum((a.usage#>>'{completion_tokens_details,reasoning_tokens}')::bigint) AS reported_reasoning,
             sum((a.usage->>'estimated_prompt_tokens')::bigint) FILTER (WHERE a.usage->>'prompt_tokens' IS NULL) AS estimated_input_without_usage,
             sum((a.usage->>'estimated_completion_tokens')::bigint) FILTER (WHERE a.usage->>'completion_tokens' IS NULL) AS reserved_completion_without_usage,
             percentile_disc(0.95) WITHIN GROUP (ORDER BY a.latency_ms) AS p95_ms
      FROM receipt_attempts a JOIN receipts r ON r.id = a.receipt_id
      WHERE a.origin = 'live' AND a.model IS NOT NULL AND a.started_at > now() - interval '24 hours'
      GROUP BY a.service, a.model, r.purpose ORDER BY attempts DESC`,
    openRouterStatus(args.includes("--openrouter-key")),
    modelSources(),
    fortytwoOverview(),
    account && args.includes("--fortytwo-pending") ? fortytwoPendingAudit(account) : undefined,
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
  console.log(JSON.stringify({ asOf, quotasAreLocalEstimates: true, quotas, attemptsLast24Hours: attempts,
    openRouter: { ...openRouter, cooldowns: openRouter.cooldowns.filter(({ value }) => value.until > asOf.getTime()),
      priceCheck: openRouterPriceCheck, backupPriceChecks }, fortytwo, fortytwoPending: pending, cloudflare,
    tiers: managedTiers(), route: configuredRoutes, providers }, null, 2));
} finally {
  await closeDb();
}
