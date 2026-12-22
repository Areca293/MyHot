// Operator settings: per-service request budgets (the circuit breaker paid calls check before sending).
import type { AdminBudget, AdminSettings, BeforeJson } from "@aihot/contracts/admin";
import { adminSql as sql } from "../db.ts";
import { audit } from "../audit.ts";
import { envProviderBudgets, syncEnvBudgets } from "../providers/budgets.ts";

/** The settings page: paid-service budgets. */
export async function settingsOverview(): Promise<BeforeJson<AdminSettings>> {
  return { budgets: await listBudgets() };
}

/** Paid services retired from active collection stay in historical receipts/budgets without exposing live budget knobs. */
const RETIRED_BUDGET_SERVICES = ["dajiala", "fortytwo", "socialdata", "jina"];

export async function listBudgets(): Promise<BeforeJson<AdminBudget>[]> {
  const configured = await syncEnvBudgets(sql);
  const activeServices = configured.map((b) => b.service);
  const rows = await sql<BeforeJson<AdminBudget>[]>`
    SELECT b.service, b.per_minute, b.per_hour, b.per_day, b.note, b.updated_at,
           (SELECT count(*)::int FROM receipt_attempts a
            WHERE a.service = b.service AND a.origin = 'live' AND a.started_at > clock_timestamp() - interval '1 minute'
              AND (a.error IS NULL OR a.error NOT LIKE 'connect failed:%')
              AND NOT coalesce(a.service = 'openrouter' AND a.status = 'failed' AND a.usage#>>'{openrouter,status}' = 'rejected' AND a.error LIKE 'openrouter HTTP 400:%', false)
              AND NOT coalesce(a.service = 'gemini' AND a.status = 'failed' AND a.error LIKE 'gemini HTTP 503:%', false)
              AND NOT coalesce(a.usage ? 'cloudflare_unsent', false)
              AND a.usage#>>'{openrouter_paid,status}' IS DISTINCT FROM 'unsent') AS used_minute,
           (SELECT count(*)::int FROM receipt_attempts a
            WHERE a.service = b.service AND a.origin = 'live' AND a.started_at > clock_timestamp() - interval '1 hour'
              AND (a.error IS NULL OR a.error NOT LIKE 'connect failed:%')
              AND NOT coalesce(a.service = 'openrouter' AND a.status = 'failed' AND a.usage#>>'{openrouter,status}' = 'rejected' AND a.error LIKE 'openrouter HTTP 400:%', false)
              AND NOT coalesce(a.service = 'gemini' AND a.status = 'failed' AND a.error LIKE 'gemini HTTP 503:%', false)
              AND NOT coalesce(a.usage ? 'cloudflare_unsent', false)
              AND a.usage#>>'{openrouter_paid,status}' IS DISTINCT FROM 'unsent') AS used_hour,
           (SELECT count(*)::int FROM receipt_attempts a
            WHERE a.service = b.service AND a.origin = 'live'
              AND a.started_at >= CASE
                WHEN b.service = 'gemini' THEN date_trunc('day', clock_timestamp() AT TIME ZONE 'America/Los_Angeles') AT TIME ZONE 'America/Los_Angeles'
                WHEN b.service IN ('openrouter', 'openrouter_paid', 'cloudflare') THEN date_trunc('day', clock_timestamp() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC'
                ELSE clock_timestamp() - interval '1 day'
              END
              AND (a.error IS NULL OR a.error NOT LIKE 'connect failed:%')
              AND NOT coalesce(a.service = 'openrouter' AND a.status = 'failed' AND a.usage#>>'{openrouter,status}' = 'rejected' AND a.error LIKE 'openrouter HTTP 400:%', false)
              AND NOT coalesce(a.service = 'gemini' AND a.status = 'failed' AND a.error LIKE 'gemini HTTP 503:%', false)
              AND NOT coalesce(a.usage ? 'cloudflare_unsent', false)
              AND a.usage#>>'{openrouter_paid,status}' IS DISTINCT FROM 'unsent') AS used_day
    FROM budgets b
    WHERE b.service <> ALL(${RETIRED_BUDGET_SERVICES}::text[])
      AND (${activeServices.length === 0} OR b.service = ANY(${activeServices}::text[]))
    ORDER BY b.service`;
  if (!activeServices.length) return rows;
  const order = new Map(activeServices.map((service, index) => [service, index]));
  return rows.sort((a, b) => (order.get(a.service) ?? 999) - (order.get(b.service) ?? 999));
}

export async function syncBudgetsFromEnv(actor: string) {
  const targets = envProviderBudgets();
  const before = targets.length
    ? await sql`SELECT service, per_minute, per_hour, per_day FROM budgets WHERE service = ANY(${targets.map((t) => t.service)}::text[])`
    : [];
  await syncEnvBudgets(sql, { force: true });
  await audit(actor, "budget.sync_env", "budget:env", "Synced paid request limits from .env", before, targets);
  return { synced: targets.length, budgets: await listBudgets() };
}

export async function updateBudget(service: string, input: { perMinute: number; perHour: number; perDay: number; reason: string }, actor: string) {
  if (RETIRED_BUDGET_SERVICES.includes(service)) throw new Error(`retired service budget cannot be modified: ${service}`);
  if (!input.reason?.trim()) throw new Error("reason is required");
  for (const v of [input.perMinute, input.perHour, input.perDay]) if (!Number.isInteger(v) || v < 0) throw new Error("budgets are non-negative integers (0 stops the service)");
  const [before] = await sql`SELECT per_minute, per_hour, per_day FROM budgets WHERE service = ${service}`;
  const [after] = await sql`
    INSERT INTO budgets (service, per_minute, per_hour, per_day, note) VALUES (${service}, ${input.perMinute}, ${input.perHour}, ${input.perDay}, ${input.reason})
    ON CONFLICT (service) DO UPDATE SET per_minute = EXCLUDED.per_minute, per_hour = EXCLUDED.per_hour, per_day = EXCLUDED.per_day, note = EXCLUDED.note, updated_at = now()
    RETURNING service, per_minute, per_hour, per_day`;
  await audit(actor, "budget.update", `budget:${service}`, input.reason, before ?? null, after);
  return after;
}
