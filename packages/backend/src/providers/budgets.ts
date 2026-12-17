// Synchronises the `budgets` circuit-breaker rows with the active providers and their .env quota limits.
import { OPERATOR_IDS, type OperatorId } from "@aihot/contracts/admin";
import { sql, type Db } from "../db.ts";
import { configuredProviders } from "./balance-sync.ts";
import { cloudflareLimits } from "./cloudflare.ts";
import { fortytwoLimits } from "./fortytwo.ts";
import { MANAGED_MODELS } from "./model-config.ts";
import { readModelQuotaLimits } from "./model-quota.ts";
import { providerConfig } from "./twitter/config.ts";

export const ENV_BUDGET_NOTE = "Synced from .env";

export const BUDGET_SERVICE_BY_OPERATOR: Record<OperatorId, string> = {
  fortytwo: "fortytwo",
  openrouter: "openrouter",
  gemini: "gemini",
  cloudflare: "cloudflare",
  groq: "groq",
  openrouter_paid: "openrouter_paid",
  llm: "llm",
  weir: "twitter-weir",
  brightdata: "twitter-brightdata",
};

export interface ProviderBudgetTarget {
  operator: OperatorId;
  service: string;
  perMinute: number;
  perHour: number;
  perDay: number;
}

function safeModelLimits(envName: string) {
  try {
    return readModelQuotaLimits(envName);
  } catch {
    return { rpm: 0, tpm: 0, rpd: 0, tpd: 0, softRpm: 0, softTpm: 0, softRpd: 0 };
  }
}

/**
 * Aggregates distinct model RPM/RPD caps for a managed provider (`gemini` or `groq`),
 * clamped by the optional project/org-wide cap (`GEMINI_PROJECT_LIMITS` / `GROQ_ORG_LIMITS`).
 */
function aggregatedManagedLimits(service: "gemini" | "groq", sharedEnv: string): { perMinute: number; perHour: number; perDay: number } {
  const byModel = new Map<string, { rpm: number; rpd: number }>();
  for (const model of Object.values(MANAGED_MODELS)) {
    if (model.service !== service) continue;
    const lim = safeModelLimits(model.limitsEnv);
    const prev = byModel.get(model.model);
    if (!prev) {
      byModel.set(model.model, { rpm: lim.rpm, rpd: lim.rpd });
    } else {
      // Two roles sharing the exact same upstream model ID share that model's cap: keep the tighter cap.
      byModel.set(model.model, {
        rpm: prev.rpm && lim.rpm ? Math.min(prev.rpm, lim.rpm) : prev.rpm || lim.rpm,
        rpd: prev.rpd && lim.rpd ? Math.min(prev.rpd, lim.rpd) : prev.rpd || lim.rpd,
      });
    }
  }
  let rpm = 0;
  let rpd = 0;
  for (const entry of byModel.values()) {
    rpm += entry.rpm;
    rpd += entry.rpd;
  }
  const shared = safeModelLimits(sharedEnv);
  if (shared.rpm > 0) rpm = rpm > 0 ? Math.min(rpm, shared.rpm) : shared.rpm;
  if (shared.rpd > 0) rpd = rpd > 0 ? Math.min(rpd, shared.rpd) : shared.rpd;
  const perMinute = Math.max(1, rpm || 30);
  const perDay = Math.max(perMinute, rpd || 1000);
  const perHour = Math.min(perMinute * 60, perDay);
  return { perMinute, perHour, perDay };
}

function budgetForOperator(id: OperatorId): ProviderBudgetTarget {
  const service = BUDGET_SERVICE_BY_OPERATOR[id];
  switch (id) {
    case "fortytwo": {
      let rpm = 10;
      let rph = 250;
      try {
        const caps = fortytwoLimits();
        rpm = caps.hard.rpm;
        rph = caps.hard.rph;
      } catch {
        // Fallback to documented Free tier defaults when FORTYTWO_LIMITS is invalid.
      }
      return { operator: id, service, perMinute: rpm, perHour: rph, perDay: rph * 24 };
    }
    case "openrouter": {
      const lim = safeModelLimits("OPENROUTER_LIMITS");
      const perMinute = Math.max(1, lim.rpm || 20);
      const perDay = Math.max(perMinute, lim.rpd || 1000);
      return { operator: id, service, perMinute, perHour: Math.min(perMinute * 60, perDay), perDay };
    }
    case "openrouter_paid": {
      const lim = safeModelLimits("OPENROUTER_PAID_LIMITS");
      const perMinute = Math.max(1, lim.rpm || 20);
      const perDay = Math.max(perMinute, lim.rpd || 5000);
      return { operator: id, service, perMinute, perHour: Math.min(perMinute * 60, perDay), perDay };
    }
    case "gemini":
      return { operator: id, service, ...aggregatedManagedLimits("gemini", "GEMINI_PROJECT_LIMITS") };
    case "groq":
      return { operator: id, service, ...aggregatedManagedLimits("groq", "GROQ_ORG_LIMITS") };
    case "cloudflare": {
      const neurons = cloudflareLimits()?.hard ?? 10_000;
      const perDay = Math.max(100, Math.ceil(neurons / 10));
      const perHour = Math.min(perDay, 300);
      const perMinute = Math.min(perHour, 30);
      return { operator: id, service, perMinute, perHour, perDay };
    }
    case "llm":
      return { operator: id, service, perMinute: 60, perHour: 1000, perDay: 10_000 };
    case "weir":
    case "brightdata": {
      const daily = Math.max(0, providerConfig(id).daily);
      return { operator: id, service, perMinute: Math.min(30, daily), perHour: daily, perDay: daily };
    }
  }
}

/** Returns budget targets derived from `.env` for every currently configured operator. */
export function envProviderBudgets(): ProviderBudgetTarget[] {
  const configured = configuredProviders();
  return OPERATOR_IDS.filter((id) => configured[id]).map(budgetForOperator);
}

/**
 * Ensures configured providers have budget rows aligned with `.env`.
 * Without `force`, only inserts missing rows or updates rows previously synced from `.env`
 * so explicit admin overrides are preserved until the operator requests a sync.
 */
export async function syncEnvBudgets(db: Db = sql, opts: { force?: boolean } = {}): Promise<ProviderBudgetTarget[]> {
  const targets = envProviderBudgets();
  for (const t of targets) {
    if (opts.force) {
      await db`
        INSERT INTO budgets (service, per_minute, per_hour, per_day, note)
        VALUES (${t.service}, ${t.perMinute}, ${t.perHour}, ${t.perDay}, ${ENV_BUDGET_NOTE})
        ON CONFLICT (service) DO UPDATE SET
          per_minute = EXCLUDED.per_minute,
          per_hour = EXCLUDED.per_hour,
          per_day = EXCLUDED.per_day,
          note = EXCLUDED.note,
          updated_at = now()
        WHERE budgets.per_minute IS DISTINCT FROM EXCLUDED.per_minute
           OR budgets.per_hour IS DISTINCT FROM EXCLUDED.per_hour
           OR budgets.per_day IS DISTINCT FROM EXCLUDED.per_day
           OR budgets.note IS DISTINCT FROM EXCLUDED.note`;
    } else {
      await db`
        INSERT INTO budgets (service, per_minute, per_hour, per_day, note)
        VALUES (${t.service}, ${t.perMinute}, ${t.perHour}, ${t.perDay}, ${ENV_BUDGET_NOTE})
        ON CONFLICT (service) DO UPDATE SET
          per_minute = EXCLUDED.per_minute,
          per_hour = EXCLUDED.per_hour,
          per_day = EXCLUDED.per_day,
          updated_at = now()
        WHERE budgets.note = ${ENV_BUDGET_NOTE}
          AND (budgets.per_minute IS DISTINCT FROM EXCLUDED.per_minute
            OR budgets.per_hour IS DISTINCT FROM EXCLUDED.per_hour
            OR budgets.per_day IS DISTINCT FROM EXCLUDED.per_day)`;
    }
  }
  return targets;
}
