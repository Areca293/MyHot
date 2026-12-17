import { z } from "zod";
import type { AdminOpenRouterPaid, ProviderBalance } from "@aihot/contracts/admin";
import { credential } from "../config.ts";
import { sql, type Db } from "../db.ts";
import { activeCircuitUntil, modelCircuits } from "./circuit.ts";
import { managedRouting } from "./model-config.ts";
import { readModelQuotaLimits } from "./model-quota.ts";
import { money, OPENROUTER_ENDPOINT, parseOpenRouterJson, record } from "./openrouter-policy.ts";
import {
  estimateOpenRouterPaidUsd, inspectOpenRouterPaidConfig, openRouterPaidBlockReason, openRouterPaidConfigured,
  openRouterPaidKey, OPENROUTER_PAID_SERVICE, requireOpenRouterPaid, type OpenRouterPaidConfig,
} from "./openrouter-paid-policy.ts";
import { annotateReceiptAttempt, BudgetExceededError } from "./receipts.ts";
import { providerTransport, responseText } from "./transport.ts";

const METADATA_TIMEOUT_MS = 5_000;

const generationId = (id: unknown): string | null =>
  typeof id === "string" && /^gen-[a-zA-Z0-9_-]{1,180}$/.test(id) ? id : null;
const modelId = (id: unknown): string | null =>
  typeof id === "string" && /^[a-z0-9._-]+\/[a-zA-Z0-9._:-]{1,150}$/.test(id) ? id : null;

/** Round a USD amount cleanly to 6 decimal places without rounding tiny positive costs down to zero. */
export function roundUsd6(value: number): number {
  if (!Number.isFinite(value) || value <= 0) return 0;
  if (value < 0.000001) return 0.000001;
  return Number(value.toFixed(6));
}

interface SpendWindow {
  now: Date;
  dayReset: Date;
  monthReset: Date;
  daySpent: number;
  monthSpent: number;
  dayReserved: number;
  monthReserved: number;
  dayCalls: number;
  monthCalls: number;
}

async function readSpendWindow(db: Db): Promise<SpendWindow> {
  const [row] = await db<SpendWindow[]>`
    WITH clock AS (
      SELECT clock_timestamp() AS now,
             date_trunc('day', clock_timestamp() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC' AS day_start,
             (date_trunc('day', clock_timestamp() AT TIME ZONE 'UTC') + interval '1 day') AT TIME ZONE 'UTC' AS day_reset,
             date_trunc('month', clock_timestamp() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC' AS month_start,
             (date_trunc('month', clock_timestamp() AT TIME ZONE 'UTC') + interval '1 month') AT TIME ZONE 'UTC' AS month_reset
    ),
    attempts AS (
      SELECT a.started_at, a.status, a.cost,
        CASE
          WHEN a.status = 'failed' AND a.cost IS NULL AND a.usage#>>'{openrouter_paid,status}' IN ('rejected', 'unsent') THEN 0::float8
          WHEN a.cost IS NOT NULL THEN greatest(a.cost::float8, coalesce((a.usage#>>'{openrouter_paid,effectiveCostUsd}')::float8, 0::float8))
          ELSE coalesce((a.usage#>>'{openrouter_paid,reservedUsd}')::float8, 0::float8)
        END AS effective_usd,
        CASE
          WHEN a.cost IS NULL AND a.status = 'pending' THEN coalesce((a.usage#>>'{openrouter_paid,reservedUsd}')::float8, 0::float8)
          ELSE 0::float8
        END AS reserved_usd,
        NOT (a.status = 'failed' AND a.cost IS NULL AND a.usage#>>'{openrouter_paid,status}' = 'unsent') AS counted
      FROM receipt_attempts a, clock
      WHERE a.service = ${OPENROUTER_PAID_SERVICE} AND a.origin = 'live'
        AND (a.error IS NULL OR a.error NOT LIKE 'connect failed:%')
        AND a.started_at >= clock.month_start
    )
    SELECT
      clock.now,
      clock.day_reset AS "dayReset",
      clock.month_reset AS "monthReset",
      coalesce(sum(attempts.effective_usd) FILTER (WHERE attempts.started_at >= clock.day_start), 0)::float8 AS "daySpent",
      coalesce(sum(attempts.effective_usd), 0)::float8 AS "monthSpent",
      coalesce(sum(attempts.reserved_usd) FILTER (WHERE attempts.started_at >= clock.day_start), 0)::float8 AS "dayReserved",
      coalesce(sum(attempts.reserved_usd), 0)::float8 AS "monthReserved",
      count(*) FILTER (WHERE attempts.counted AND attempts.started_at >= clock.day_start)::int AS "dayCalls",
      count(*) FILTER (WHERE attempts.counted)::int AS "monthCalls"
    FROM clock
    LEFT JOIN attempts ON true
    GROUP BY clock.now, clock.day_reset, clock.month_reset`;
  return row!;
}

/**
 * Runs inside the paidRequest transaction under the `budget:openrouter_paid` advisory lock.
 * Rejects before sending if daily or monthly USD spend plus this call's worst-case reservation exceeds the cap.
 */
export async function admitOpenRouterPaid(
  tx: Db,
  config: OpenRouterPaidConfig,
  estimatedPromptTokens: number,
  maxTokens: number,
): Promise<number> {
  requireOpenRouterPaid(config.model);
  const reservedUsd = roundUsd6(estimateOpenRouterPaidUsd(estimatedPromptTokens, maxTokens, config));
  const spend = await readSpendWindow(tx);
  const dayRetry = Math.max(1, Math.ceil((spend.dayReset.getTime() - spend.now.getTime()) / 1000));
  const monthRetry = Math.max(1, Math.ceil((spend.monthReset.getTime() - spend.now.getTime()) / 1000));

  if (spend.daySpent >= config.dailyUsdLimit || spend.daySpent + reservedUsd > config.dailyUsdLimit) {
    throw new BudgetExceededError(OPENROUTER_PAID_SERVICE, "daily USD budget", dayRetry);
  }
  if (spend.monthSpent >= config.monthlyUsdLimit || spend.monthSpent + reservedUsd > config.monthlyUsdLimit) {
    throw new BudgetExceededError(OPENROUTER_PAID_SERVICE, "monthly USD budget", monthRetry);
  }
  return reservedUsd;
}

export function openRouterPaidReservation(
  config: OpenRouterPaidConfig,
  reservedUsd: number,
  fallbackFrom?: string,
  fallbackReason?: string,
): Record<string, unknown> {
  return {
    openrouter_paid: {
      status: "pending",
      reservedUsd,
      maxPromptPrice: config.maxPromptPrice,
      maxCompletionPrice: config.maxCompletionPrice,
      maxRequestPrice: config.maxRequestPrice,
      fallbackFrom: fallbackFrom ?? null,
      fallbackReason: fallbackReason ?? null,
    },
    openrouter_paid_fallback: fallbackReason ?? fallbackFrom ?? "tier4",
  };
}

export async function recordOpenRouterPaidTransportLoss(
  attemptId: number,
  reservedUsd: number,
  headerId: string | null,
  unsent: boolean,
): Promise<void> {
  if (unsent) {
    await annotateReceiptAttempt(sql, attemptId, {
      openrouter_paid: { status: "unsent", reservedUsd: 0, generationId: null, actualCost: null, effectiveCostUsd: 0 },
    });
    return;
  }
  const conservative = roundUsd6(reservedUsd);
  await annotateReceiptAttempt(
    sql,
    attemptId,
    {
      openrouter_paid: {
        status: "unverified",
        reservedUsd: conservative,
        generationId: generationId(headerId),
        actualCost: null,
        effectiveCostUsd: conservative,
      },
    },
    { requestId: generationId(headerId), cost: conservative.toFixed(6), basis: "estimated" },
  );
}

export async function auditOpenRouterPaid(
  attemptId: number,
  config: OpenRouterPaidConfig,
  reservedUsd: number,
  body: unknown,
  usage: Record<string, unknown> | null,
  response: { status: number; headers: Headers; rejected: boolean },
  fallback?: { from?: string; reason?: string },
) {
  const reply = record(body);
  const wireUsage = record(reply?.usage);
  const id = generationId(reply?.id) ?? generationId(response.headers.get("x-generation-id"));
  const actualModel = modelId(reply?.model);
  const fallbackMeta = { fallbackFrom: fallback?.from ?? null, fallbackReason: fallback?.reason ?? null };

  // Clean upstream error without generation or usage: release the reservation.
  if (
    response.rejected
    && record(reply?.error)
    && [400, 401, 402, 403, 404, 429].includes(response.status)
    && !reply?.id
    && !reply?.usage
    && !Array.isArray(reply?.choices)
  ) {
    const audit = {
      status: "rejected",
      generationId: null,
      actualModel: null,
      actualCost: null,
      effectiveCostUsd: 0,
      reservedUsd: 0,
      ...fallbackMeta,
    };
    await annotateReceiptAttempt(sql, attemptId, { openrouter_paid: audit });
    return { requestId: null, cost: null, settlement: { openrouter_paid: audit } };
  }

  const promptTokens = typeof usage?.prompt_tokens === "number" ? usage.prompt_tokens : null;
  const completionTokens = typeof usage?.completion_tokens === "number" ? usage.completion_tokens : null;
  const hasTokens = (promptTokens ?? 0) + (completionTokens ?? 0) > 0;
  const tokenEstimate = promptTokens !== null && completionTokens !== null
    ? estimateOpenRouterPaidUsd(promptTokens, completionTokens, config)
    : reservedUsd;
  const conservativeUsd = roundUsd6(hasTokens ? Math.max(tokenEstimate, 0.000001) : reservedUsd);

  const rawCostStr = money(wireUsage?.cost);
  const parsedCost = rawCostStr !== null ? Number(rawCostStr) : NaN;
  const validActual = rawCostStr !== null
    && Number.isFinite(parsedCost)
    && parsedCost >= 0
    && !(parsedCost === 0 && hasTokens);

  let status: "billed" | "estimated" | "anomaly";
  let basis: "actual" | "estimated";
  let effectiveCostUsd: number;
  let storedAmount: number;

  if (validActual) {
    const anomalyThreshold = Math.max(reservedUsd * 3, 0.05);
    status = parsedCost > anomalyThreshold ? "anomaly" : "billed";
    basis = "actual";
    effectiveCostUsd = parsedCost;
    storedAmount = roundUsd6(parsedCost);
    if (status === "anomaly") {
      console.warn(JSON.stringify({
        level: "warn",
        event: "ai.openrouter_paid_cost_anomaly",
        at: new Date().toISOString(),
        attemptId,
        model: config.model,
        actualModel,
        generationId: id,
        actualCostUsd: parsedCost,
        reservedUsd,
      }));
    }
  } else {
    status = "estimated";
    basis = "estimated";
    effectiveCostUsd = conservativeUsd;
    storedAmount = conservativeUsd;
    console.warn(JSON.stringify({
      level: "warn",
      event: "ai.openrouter_paid_cost_estimated",
      at: new Date().toISOString(),
      attemptId,
      model: config.model,
      actualModel,
      generationId: id,
      reportedCost: wireUsage?.cost ?? null,
      estimatedUsd: conservativeUsd,
      reservedUsd,
    }));
  }

  const audit = {
    status,
    generationId: id,
    actualModel,
    actualCost: rawCostStr,
    effectiveCostUsd,
    reservedUsd,
    ...fallbackMeta,
  };

  if (response.rejected) {
    await annotateReceiptAttempt(
      sql,
      attemptId,
      { ...usage, openrouter_paid: audit },
      { requestId: id, cost: storedAmount.toFixed(6), basis },
    );
  }

  return {
    requestId: id,
    cost: { amount: storedAmount, currency: "USD", basis },
    settlement: { openrouter_paid: audit },
  };
}

async function metadata(path: string, key: string): Promise<unknown> {
  const response = await fetch(OPENROUTER_ENDPOINT + path, {
    ...providerTransport,
    redirect: "error",
    signal: AbortSignal.timeout(METADATA_TIMEOUT_MS),
    headers: { authorization: `Bearer ${key}` },
  });
  if (!response.ok) {
    await response.body?.cancel();
    throw new Error(`OpenRouter paid metadata HTTP ${response.status}`);
  }
  return parseOpenRouterJson(await responseText(response));
}

const keyBalance = z.object({
  data: z.object({
    limit: z.number().nullable(),
    limit_remaining: z.number().nullable(),
    usage: z.number().nonnegative(),
    limit_reset: z.enum(["daily", "weekly", "monthly"]).nullish(),
  }),
});
const accountBalance = z.object({
  data: z.object({ total_credits: z.number().nonnegative(), total_usage: z.number().nonnegative() }),
});

export async function openRouterPaidBalance(): Promise<Omit<ProviderBalance, "checkedAt" | "syncedAt">> {
  const key = openRouterPaidKey();
  const management = credential("models", "OPENROUTER_MANAGEMENT_KEY");
  const [keyResult, accountResult] = await Promise.all([
    key ? metadata("/key", key).catch(() => null) : null,
    management ? metadata("/credits", management).catch(() => null) : null,
  ]);
  const info = keyBalance.safeParse(keyResult).data?.data;
  const account = accountBalance.safeParse(accountResult).data?.data;
  return {
    status: account ? "official" : info ? "partial" : "unavailable",
    ...(info && { keyLimit: { limit: info.limit, remaining: info.limit_remaining, used: info.usage, cycle: info.limit_reset ?? null } }),
    ...(account && { balances: [{ currency: "USD", remaining: account.total_credits - account.total_usage, limit: account.total_credits }] }),
  };
}

export async function openRouterPaidOverview(days = 7, db: Db = sql): Promise<AdminOpenRouterPaid | null> {
  const { config } = inspectOpenRouterPaidConfig();
  const enabled = openRouterPaidConfigured();
  const keyConfigured = Boolean(openRouterPaidKey());
  const since = new Date(Date.now() - days * 86_400_000);

  const [spend, periodRows, [totalRow], cooldownRows, circuits] = await Promise.all([
    readSpendWindow(db),
    db<{ purpose: string; fallbackFrom: string | null; reason: string | null; calls: number; costUsd: number }[]>`
      SELECT r.purpose,
             a.usage#>>'{openrouter_paid,fallbackFrom}' AS "fallbackFrom",
             coalesce(a.usage#>>'{openrouter_paid,fallbackReason}', r.request->>'fallbackReason') AS reason,
             count(*)::int AS calls,
             coalesce(sum(coalesce(a.cost::float8, (a.usage#>>'{openrouter_paid,effectiveCostUsd}')::float8, 0)), 0)::float8 AS "costUsd"
      FROM receipt_attempts a JOIN receipts r ON r.id = a.receipt_id
      WHERE a.service = ${OPENROUTER_PAID_SERVICE} AND a.origin = 'live' AND a.started_at >= ${since}
        AND NOT (a.status = 'failed' AND a.cost IS NULL AND a.usage#>>'{openrouter_paid,status}' = 'unsent')
      GROUP BY 1, 2, 3 ORDER BY calls DESC, 1`,
    db<{ total: number }[]>`
      SELECT count(*)::int AS total FROM receipt_attempts WHERE service = ${OPENROUTER_PAID_SERVICE} AND origin = 'live'`,
    db<{ value: { until: number; reason: string } }[]>`
      SELECT value FROM settings
      WHERE key IN (${`model.quota.${OPENROUTER_PAID_SERVICE}`}, ${`model.quota.${OPENROUTER_PAID_SERVICE}:${encodeURIComponent(config.model)}`})
        AND (value->>'until')::bigint > ${Date.now()}
      ORDER BY (value->>'until')::bigint DESC LIMIT 1`,
    modelCircuits(),
  ]);

  if (!managedRouting() && !enabled && !keyConfigured && !(totalRow?.total ?? 0)) return null;

  let limits: AdminOpenRouterPaid["limits"] = null;
  try {
    const parsed = readModelQuotaLimits("OPENROUTER_PAID_LIMITS");
    limits = { rpm: parsed.rpm, rpd: parsed.rpd, softRpm: parsed.softRpm, softRpd: parsed.softRpd };
  } catch {
    limits = null;
  }

  const circuitUntilMs = activeCircuitUntil(circuits[`${OPENROUTER_PAID_SERVICE}:${config.model}`], Date.now());
  const cooldown = cooldownRows[0]?.value ?? null;
  const periodCalls = periodRows.reduce((sum, row) => sum + row.calls, 0);

  return {
    enabled,
    killSwitch: process.env.OPENROUTER_PAID_KILL_SWITCH === "true",
    keyConfigured,
    blocked: openRouterPaidBlockReason(),
    model: config.model,
    providers: config.providers,
    reasoningEnabled: config.reasoningEnabled,
    structuredOutputs: config.structuredOutputs,
    vision: config.vision,
    maxPrice: {
      prompt: config.maxPromptPrice,
      completion: config.maxCompletionPrice,
      request: config.maxRequestPrice,
    },
    budgets: {
      dailyLimitUsd: config.dailyUsdLimit,
      monthlyLimitUsd: config.monthlyUsdLimit,
      dailySpentUsd: roundUsd6(spend.daySpent),
      monthlySpentUsd: roundUsd6(spend.monthSpent),
      dailyRemainingUsd: roundUsd6(Math.max(0, config.dailyUsdLimit - spend.daySpent)),
      monthlyRemainingUsd: roundUsd6(Math.max(0, config.monthlyUsdLimit - spend.monthSpent)),
      dailyReservedUsd: roundUsd6(spend.dayReserved),
      monthlyReservedUsd: roundUsd6(spend.monthReserved),
      dayResetAt: spend.dayReset.toISOString(),
      monthResetAt: spend.monthReset.toISOString(),
    },
    limits,
    circuitUntil: circuitUntilMs === null ? null : new Date(circuitUntilMs).toISOString(),
    cooldownUntil: cooldown ? new Date(cooldown.until).toISOString() : null,
    cooldownReason: cooldown?.reason ?? null,
    fallbackCalls: {
      today: spend.dayCalls,
      month: spend.monthCalls,
      period: periodCalls,
      byPurpose: periodRows.map(row => ({
        purpose: row.purpose,
        fallbackFrom: row.fallbackFrom,
        reason: row.reason,
        calls: row.calls,
        costUsd: roundUsd6(row.costUsd),
      })),
    },
  };
}
