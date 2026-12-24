import { sql, type Db } from "../../db.ts";
import { paidRequest, receiptState, ReceiptUnknownError, type ReceiptRequest } from "../receipts.ts";
import { providerConfig, twitterConfig } from "./config.ts";
import { TwitterError, TwitterRejected, type TwitterPage, type TwitterProvider, type TwitterProviderName, type TwitterUsage } from "./types.ts";

const usageKey = (name: TwitterProviderName) => `twitter.usage.${name}`;

export async function twitterState<T>(key: string, db: Db = sql): Promise<T | null> {
  const [row] = await db<{ value: T }[]>`SELECT value FROM settings WHERE key = ${key}`;
  return row?.value ?? null;
}

export async function saveTwitterState<T>(db: Db, key: string, value: T | null): Promise<void> {
  if (value === null) await db`DELETE FROM settings WHERE key = ${key}`;
  else await db`INSERT INTO settings (key, value, updated_by) VALUES (${key}, ${db.json(value as never)}, 'twitter')
    ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()`;
}

export async function syncTwitterUsage(provider: Pick<TwitterProvider, "name" | "usage">): Promise<TwitterUsage> {
  // Count any local reservations begun while this read was in flight against the balance it returns.
  const syncedAt = new Date().toISOString();
  const usage = { ...await provider.usage(), syncedAt };
  await saveTwitterState(sql, usageKey(provider.name), usage);
  return usage;
}

type Period = { used: number; held: number; requests: number; posts: number; successes: number; failures: number };

// Allow one batch at midnight, then unlock the remaining daily credits by UTC
// hour. Idle hours carry forward. The provider and monthly caps still apply.
export function scheduledAllowance(dailyCap: number, spent: number, batch: number, now: Date) {
  const first = Math.min(dailyCap, batch);
  const released = first + Math.floor((dailyCap - first) * now.getUTCHours() / 23);
  return Math.max(0, released - spent);
}

export async function twitterBudget(name: TwitterProviderName, usage?: TwitterUsage | null, db: Db = sql, now = new Date()) {
  const cfg = providerConfig(name);
  if (usage === undefined) usage = await twitterState<TwitterUsage>(usageKey(name), db);
  const day = new Date(now);
  day.setUTCHours(0, 0, 0, 0);
  const month = new Date(day);
  month.setUTCDate(1);
  const resetsAt = usage?.resetsAt ?? null;
  const valid = usage && Date.parse(usage.resetsAt) > +now;
  const shadowSince = usage ? new Date(Date.parse(usage.syncedAt) - (name === "brightdata" ? 600_000 : 0)) : now;
  const [totals] = await db<{ daily: Period; monthly: Period; shadow: number }[]>`
    WITH entries AS (
      SELECT q.*, started_at >= ${day} OR settled_at >= ${day} OR settled_at IS NULL AS in_day,
        started_at >= ${month} OR settled_at >= ${month} OR settled_at IS NULL AS in_month
      FROM twitter_quota_charges q WHERE provider = ${name}
        AND (started_at >= ${month} OR settled_at >= ${month} OR settled_at IS NULL OR settled_at >= ${shadowSince})
    )
    SELECT
      jsonb_build_object('used', coalesce(sum(consumed_units) FILTER (WHERE in_day), 0),
        'held', coalesce(sum(reserved_units) FILTER (WHERE in_day AND settled_at IS NULL), 0),
        'requests', count(*) FILTER (WHERE started_at >= ${day}),
        'posts', coalesce(sum(returned_posts) FILTER (WHERE in_day), 0),
        'successes', count(*) FILTER (WHERE in_day AND outcome = 'ok'),
        'failures', count(*) FILTER (WHERE in_day AND outcome IN ('failed', 'uncertain'))) AS daily,
      jsonb_build_object('used', coalesce(sum(consumed_units) FILTER (WHERE in_month), 0),
        'held', coalesce(sum(reserved_units) FILTER (WHERE in_month AND settled_at IS NULL), 0),
        'requests', count(*) FILTER (WHERE started_at >= ${month}),
        'posts', coalesce(sum(returned_posts) FILTER (WHERE in_month), 0),
        'successes', count(*) FILTER (WHERE in_month AND outcome = 'ok'),
        'failures', count(*) FILTER (WHERE in_month AND outcome IN ('failed', 'uncertain'))) AS monthly,
      coalesce(sum(CASE WHEN settled_at IS NULL THEN reserved_units
        WHEN started_at >= ${shadowSince} OR settled_at >= ${shadowSince} OR outcome = 'uncertain' AND in_month
        THEN consumed_units ELSE 0 END), 0) AS shadow
    FROM entries`;
  const { daily, monthly, shadow } = totals!;
  const monthlyCap = valid ? Math.min(cfg.monthly, Math.floor(usage!.free * (100 - twitterConfig().reserve) / 100)) : 0;
  const dailyLeft = cfg.daily - daily.used - daily.held;
  const monthlyLeft = monthlyCap - monthly.used - monthly.held;
  const officialLeft = valid ? usage!.spendable - shadow : 0;
  const nextDay = +day + 86_400_000;
  // Failed checks against unresolved holds are retried by the next collection tick.
  const retryAt = !valid ? undefined : monthlyLeft <= 0 && !monthly.held ? Date.parse(usage!.resetsAt)
    : officialLeft <= 0 && !shadow ? Date.parse(usage!.resetsAt) : dailyLeft <= 0 && !daily.held ? nextDay : undefined;
  return { unit: name === "weir" ? "credits" : "records", source: "local-ledger", daily, monthly,
    dailyCap: cfg.daily, monthlyCap, remaining: Math.max(0, Math.min(dailyLeft, monthlyLeft, officialLeft)),
    official: usage, resetsAt, periodStartedAt: month.toISOString(), retryAt, dailyLeft, monthlyLeft, officialLeft };
}

async function settle(db: Db, name: TwitterProviderName, receiptId: number, outcome: "ok" | "uncertain" | "failed", units?: number, posts?: number) {
  // Use the latest attempt; definitive refusals may already have retried this receipt key.
  await db`UPDATE twitter_quota_charges SET consumed_units = coalesce(${units ?? null}, reserved_units), returned_posts = ${posts ?? null},
    outcome = ${outcome}, settled_at = clock_timestamp()
    WHERE provider = ${name} AND settled_at IS NULL AND attempt_id =
      (SELECT max(id) FROM receipt_attempts WHERE receipt_id = ${receiptId})`;
}

export const twitterReceipt = (name: TwitterProviderName, batch: string, part: string): ReceiptRequest => ({
  service: `twitter-${name}`, purpose: "twitter-source-fetch", subject: batch, identity: { batch, part },
});

export async function chargeTwitter<T extends { page: TwitterPage } | { snapshot: string }>(
  provider: TwitterProvider, req: ReceiptRequest, maxUnits: number, call: () => Promise<T>, initialUsage?: TwitterUsage,
): Promise<{ answer: T; receiptId: number }> {
  const name = provider.name;
  // Close a definitive refusal even if the worker exited before bookkeeping after paidRequest.
  await sql`UPDATE twitter_quota_charges q SET consumed_units = 0, outcome = 'failed', settled_at = a.finished_at
    FROM receipt_attempts a WHERE a.id = q.attempt_id AND q.provider = ${name} AND q.settled_at IS NULL
      AND a.status = 'failed' AND a.finished_at IS NOT NULL AND NOT a.auto_released
      AND a.error LIKE 'Twitter provider:%(HTTP %)'`;
  const status = await receiptState(req);
  // A Bright Data submit cannot be replayed after an ambiguous acknowledgement. General receipt
  // recovery may release it; the durable quota hold still identifies it as an outstanding submit.
  if (name === "brightdata" && status === "failed") {
    const [active] = await sql`SELECT 1 FROM twitter_quota_charges q JOIN receipt_attempts a ON a.id = q.attempt_id
      JOIN receipts r ON r.id = a.receipt_id WHERE r.subject = ${req.subject ?? null}
        AND r.service = ${req.service} AND q.settled_at IS NULL LIMIT 1`;
    if (active) throw new TwitterError("unknown");
  }
  const needsRequest = status === null || status === "failed";
  const usage = needsRequest ? initialUsage ?? await syncTwitterUsage(provider) : null;
  let claimed: number | undefined;
  try {
    const got = await paidRequest(req, async () => ({ response: { payload: await call() } }),
      async tx => {
        if (!usage) throw new TwitterError("quota");
        const budget = await twitterBudget(name, usage, tx);
        if (budget.remaining < maxUnits) {
          const nextDay = new Date();
          nextDay.setUTCHours(24, 0, 0, 0);
          const retryAt = budget.retryAt ?? (budget.dailyLeft < maxUnits ? +nextDay : budget.monthlyLeft < maxUnits ? Date.parse(usage.resetsAt) : undefined);
          throw new TwitterError("quota", retryAt);
        }
      }, async (tx, receiptId, attemptId) => {
        claimed = receiptId;
        await tx`INSERT INTO twitter_quota_charges (attempt_id, provider, reserved_units)
          VALUES (${attemptId}, ${name}, ${maxUnits})`;
      });
    const answer = (got.response as { payload: T }).payload;
    return { answer, receiptId: got.receiptId };
  } catch (error) {
    if (error instanceof TwitterRejected && claimed !== undefined) await settle(sql, name, claimed, "failed", 0);
    if (name === "weir" && error instanceof ReceiptUnknownError) {
      await settle(sql, name, error.receiptId, "uncertain");
    }
    throw error;
  }
}

export function settleTwitterPage(db: Db, name: TwitterProviderName, receiptId: number, page: TwitterPage) {
  return settle(db, name, receiptId, "ok", page.units, name === "weir" ? page.returned : page.posts.length + page.urls.length);
}

export function settleTwitterFailure(db: Db, name: TwitterProviderName, receiptId: number) {
  return settle(db, name, receiptId, "uncertain");
}
