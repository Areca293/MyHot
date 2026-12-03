import { closeDb, sql } from "@aihot/backend/db";
import { modelQuotaOverview } from "@aihot/backend/providers/model-quota";

try {
  const [quotas, attempts] = await Promise.all([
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
             sum((a.usage#>>'{completion_tokens_details,reasoning_tokens}')::bigint) AS reported_reasoning,
             sum((a.usage->>'estimated_prompt_tokens')::bigint) FILTER (WHERE a.usage->>'prompt_tokens' IS NULL) AS estimated_input_without_usage,
             sum((a.usage->>'estimated_completion_tokens')::bigint) FILTER (WHERE a.usage->>'completion_tokens' IS NULL) AS reserved_completion_without_usage,
             percentile_disc(0.95) WITHIN GROUP (ORDER BY a.latency_ms) AS p95_ms
      FROM receipt_attempts a JOIN receipts r ON r.id = a.receipt_id
      WHERE a.origin = 'live' AND a.model IS NOT NULL AND a.started_at > now() - interval '24 hours'
      GROUP BY a.service, a.model, r.purpose ORDER BY attempts DESC`,
  ]);
  console.log(JSON.stringify({ asOf: new Date(), quotasAreLocalEstimates: true, quotas, attemptsLast24Hours: attempts }, null, 2));
} finally {
  await closeDb();
}
