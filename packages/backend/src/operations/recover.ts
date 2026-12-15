// In-doubt work. A stopped process leaves "pending" receipts and deliveries: they become
// "unknown" and are never re-sent on their own. An unknown receipt is released once automatically after
// half an hour without checking the provider's bill, so a lost answer costs at most one repeat; one that
// turns unknown again waits for an authorized manual release with the billing state and an optional note. A released
// receipt lets its request call again, and an article that stopped on it goes back to processing.
// A primary already handed to a backup is retained for billing; only the backup may need recovery.
import { z } from "zod";
import { audit, Conflict } from "../audit.ts";
import { adminSql, sql } from "../db.ts";
import { invalidateEnglishIdleMark } from "../editorial/english.ts";
import { resumeAfterRelease } from "../jobs/content.ts";
import { sweepUngrouped } from "../jobs/events.ts";
import { retryReleasedReceiptJobs } from "../jobs/queue.ts";
import { closeInterruptedRuns } from "../jobs/runs.ts";
import { markStaleDeliveries } from "../notify/deliver.ts";
import { recoverOpenRouterAvailability } from "../providers/openrouter.ts";
import { AUTO_RELEASE_NOTE, alreadyAutoReleased, awaitingRelease, markStalePendingReceipts, releaseUnknownReceipt } from "../providers/receipts.ts";

const AUTO_RELEASE_AFTER_MS = 30 * 60_000;

async function release(id: number, error: string, actor: string, note: string | null, billed: boolean | null, autoReleased = false) {
  const db = autoReleased ? sql : adminSql;
  const released = await db.begin(async (tx) => {
    const receipt = await releaseUnknownReceipt(tx, id, error, { autoReleased });
    if (!receipt) {
      if (autoReleased) return null;
      const [row] = await tx<{ status: string; service: string; awaiting: boolean }[]>`
        SELECT status, service, ${awaitingRelease()} AS awaiting
        FROM receipts WHERE id = ${id}`;
      if (!row) return null;
      if (row.status !== "unknown") throw new Conflict("只有结果未知的回执需要人工核对");
      if (!row.awaiting) throw new Conflict("备用模型已接管此请求，原回执仅用于核账。", "superseded_by_fallback");
      if (row.service === "openrouter") throw new Conflict("请先完成 OpenRouter 账单核验，再放行此回执。", "openrouter_review_required");
      throw new Conflict("回执状态已改变，请刷新后重试");
    }
    const requeued = await resumeAfterRelease(receipt, tx);
    await audit(actor, "receipt.release", `receipt:${id}`, note, { status: "unknown" }, { status: "failed", billed, requeued }, { db: tx });
    return { id, status: "failed", subject: receipt.subject, purpose: receipt.purpose, requeued };
  });
  if (released) invalidateEnglishIdleMark();
  return released;
}

/** Record verified billing, or explicitly unknown billing for an authorized manual recovery. */
export async function releaseReceipt(id: number, input: { billed: boolean | null; note?: string | null }, actor: string) {
  const { billed, note } = z.object({
    billed: z.boolean().nullable(),
    note: z.string().trim().max(500).nullish(),
  }).parse(input);
  const error = billed === null ? "人工放行：计费未知，按授权恢复"
    : `人工核对：${billed ? "供应商已计费但结果未取回" : "供应商未计费"}`;
  return release(id, note ? `${error}。 ${note}` : error, actor, note || null, billed);
}

/**
 * Unknown receipts older than half an hour, released without checking the provider's bill. A request
 * released this way once and unknown again stays for the admin (the alerts' follow-ups list it).
 * Primaries continued by a backup are not awaiting release: that would revive their old request.
 */
export async function autoReleaseUnknownReceipts(now = Date.now()) {
  const rows = await sql<{ id: number }[]>`
    SELECT r.id FROM receipts r
    WHERE r.service <> 'openrouter' AND ${awaitingRelease(sql`r`)} AND r.updated_at < ${new Date(now - AUTO_RELEASE_AFTER_MS)}
      AND NOT ${alreadyAutoReleased}
    ORDER BY r.id LIMIT 200`;
  let released = 0;
  let requeued = 0;
  for (const r of rows) {
    const done = await release(r.id, AUTO_RELEASE_NOTE, "ops.recover", "结果未知，自动放行一次", null, true);
    if (done) released += 1;
    if (done?.requeued) requeued += 1;
  }
  return { released, requeued };
}

/** ops.recover, every 10 minutes. */
export async function recoverStaleWork() {
  return { runs: await closeInterruptedRuns(), receipts: await markStalePendingReceipts(), openRouter: await recoverOpenRouterAvailability(),
    released: await autoReleaseUnknownReceipts(), jobs: await retryReleasedReceiptJobs(), grouping: await sweepUngrouped(), deliveries: await markStaleDeliveries() };
}
