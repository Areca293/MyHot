import { closeDb, sql } from "@aihot/backend/db";
import { resetOpenRouterBilling } from "@aihot/backend/providers/openrouter";
import { releaseReceipt } from "@aihot/backend/operations/recover";

try {
  const [command, id, confirmation] = process.argv.slice(2);
  const attempt = Number(id);
  if (process.argv.length !== 5 || command !== "reset" || !/^\d+$/.test(id ?? "") || !Number.isSafeInteger(attempt)
    || attempt <= 0 || confirmation !== "--reviewed-openrouter-activity") {
    throw new Error("Usage: node scripts/openrouter-billing.ts reset <attempt-id> --reviewed-openrouter-activity");
  }
  await resetOpenRouterBilling(attempt);
  const [row] = await sql<{ id: number }[]>`
    SELECT r.id FROM receipts r JOIN receipt_attempts a ON a.receipt_id = r.id
    WHERE a.id = ${attempt} AND r.status = 'unknown' AND r.attempts = a.attempt AND r.request->>'fallbackReceiptId' IS NULL`;
  if (row) await releaseReceipt(row.id, { billed: null, note: "OpenRouter billing audit reviewed" }, "openrouter-cli");
  console.log(JSON.stringify({ reviewedAttemptId: attempt, billingReset: true }));
} finally {
  await closeDb();
}
