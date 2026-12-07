import { z } from "zod";
import { ENGLISH, needsEnglish } from "@aihot/contracts/english";
import { modelCallsEnabled } from "../config.ts";
import { sql } from "../db.ts";
import { sha256 } from "../lib/ids.ts";
import { shutdownSignal } from "../lib/shutdown.ts";
import { chatJson } from "../providers/llm.ts";
import { completeReceipt, failedReceiptId, failureKind, stopsBatchRun } from "../providers/receipts.ts";
import { saveChineseCopy, type EditorialCopy, type ReaderCopy } from "../publication/reader-copy.ts";
import { modelRoute } from "./models.ts";
import { promptText, promptVersion } from "./prompts.ts";

const SYSTEM = promptText("translate-copy-zh");
const VERSION = promptVersion("translate-copy-zh");
const MAX_FAILURES = 3;

const translation = z.string().trim().min(1).max(4000);
const Output = z.object({ copies: z.array(z.object({
  id: z.string(), title: translation, summary: translation.nullable(), reason: translation.nullable(),
})) });

type Pending = EditorialCopy & { id: string; revision: number; state: ReaderCopy };

/** Leave ordinary model slots for recent original analysis, including minute-quota retries. */
export async function freshAnalysisPending(): Promise<boolean> {
  const [row] = await sql<{ pending: boolean }[]>`
    SELECT EXISTS (
      SELECT 1 FROM articles a JOIN sources s ON s.id = a.source_id
      WHERE s.participation_mode = 'editorial' AND a.processing_state = 'new' AND NOT a.backfill
        AND a.discovered_at > now() - interval '48 hours'
        AND (a.processing_retry_at IS NULL OR a.processing_retry_at <= now() + interval '1 minute')
    ) AS pending`;
  return row!.pending;
}

export async function translateChineseCopy(period: "current" | "history" = "current") {
  if (!ENGLISH || !modelCallsEnabled() || shutdownSignal.signal.aborted || await freshAnalysisPending()) {
    return { stored: 0, deferred: true };
  }
  const pending = await sql<Pending[]>`
    SELECT p.article_id AS id, p.revision, p.reader_copy AS state, p.title, p.summary, p.reason
    FROM publications p
    WHERE p.reader_copy IS NOT NULL AND p.eligible AND p.visibility = 'public'
      AND NOT (p.reader_copy ? 'zh') AND NOT (p.reader_copy ? 'pending')
      AND coalesce((p.reader_copy->>'failures')::int, 0) < ${MAX_FAILURES}
      AND (p.reader_copy->>'retryAfter' IS NULL OR (p.reader_copy->>'retryAfter')::timestamptz <= now())
      AND NOT EXISTS (SELECT 1 FROM receipts r WHERE r.id = (p.reader_copy->>'heldBy')::bigint AND r.status IN ('pending', 'unknown'))
      AND ${period === "current"
        ? sql`NOT p.backfill AND p.discovered_at > now() - interval '3 days'`
        : sql`(p.backfill OR p.discovered_at <= now() - interval '3 days')`}
    ORDER BY p.selected DESC, p.timeline_at DESC, p.article_id DESC LIMIT 8`;
  if (!pending.length) return { stored: 0, deferred: false };

  const work: Pending[] = [];
  let chars = 0;
  for (const row of pending) {
    if (row.state.failures && work.length) break;
    const size = row.title.length + (row.summary?.length ?? 0) + (row.reason?.length ?? 0);
    if (work.length && chars + size > 3000) break;
    work.push(row);
    chars += size;
    if (row.state.failures) break;
  }
  const copies = work.map(({ id, title, summary, reason }) => ({ id, title, summary, reason }));
  const subject = sha256(JSON.stringify(work.map(({ id, revision, state }) => [id, revision, state.inputRevision, state.failures ?? 0])));
  let response;
  try {
    response = await chatJson({
      ...await modelRoute("translateCopy"), purpose: "translate_copy_zh", subject: `chinese:${subject}`,
      promptVersion: VERSION, system: SYSTEM, user: JSON.stringify({ copies }), schema: Output,
      temperature: 0.2, maxTokens: Math.min(4096, chars * 2 + 400), timeoutMs: 90_000,
    });
  } catch (error) {
    if (shutdownSignal.signal.aborted || stopsBatchRun(error)) return { stored: 0, deferred: true };
    const held = failureKind(error) === "unknown" ? failedReceiptId(error) : null;
    await sql.begin(async (tx) => {
      for (const row of work) await saveChineseCopy(tx, row, retry(row, held));
    });
    return { stored: 0, deferred: false };
  }

  return sql.begin(async (tx) => {
    let stored = 0;
    for (const row of work) {
      const matches = response.data.copies.filter((copy) => copy.id === row.id);
      const copy = matches.length === 1 ? matches[0] : undefined;
      const complete = copy && localizedField(row.title, copy.title)
        && localizedField(row.summary, copy.summary) && localizedField(row.reason, copy.reason);
      const state = complete
        ? { inputRevision: row.state.inputRevision, zh: { title: copy.title, summary: copy.summary, reason: copy.reason } }
        : retry(row);
      const updated = await saveChineseCopy(tx, row, state);
      if (updated && complete) stored++;
    }
    await completeReceipt(tx, response.receiptId);
    return { stored, deferred: false };
  });
}

function localizedField(english: string | null, chinese: string | null): boolean {
  if (english === null || chinese === null) return english === chinese;
  const numbers = (text: string) => (text.match(/\d+(?:[.,]\d+)*/g) ?? []).sort().join(" ");
  return numbers(english) === numbers(chinese) && (needsEnglish(chinese) || (/^[\p{Lu}\d ._+/-]+$/u.test(english) && chinese === english));
}

function retry(row: Pending, heldBy: number | null = null): ReaderCopy {
  return {
    inputRevision: row.state.inputRevision,
    failures: heldBy ? MAX_FAILURES - 1 : (row.state.failures ?? 0) + 1,
    retryAfter: new Date(Date.now() + 5 * 60_000).toISOString(),
    ...(heldBy ? { heldBy } : {}),
  };
}
