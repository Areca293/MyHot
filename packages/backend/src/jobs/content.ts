// Content processing: body extraction when the source needs it → analysis → publish → event grouping.
// Every article reaches the queues through queueProcessing, which records when it was queued. A failed
// step records when to try again, and the sweep (content.sweep) is the timer that queues it then; it
// also queues articles whose job was never created or has waited half an hour. A provider outage makes
// an article wait and retry with backoff; only a permanent refusal, exhausted retries or a report with
// nothing to judge on end in "failed", which the admin re-queues in bulk.
import type { PgBoss } from "pg-boss";
import { config, modelCallsEnabled } from "../config.ts";
import { sql, type Db } from "../db.ts";
import { extractArticleBody, pageFetchable } from "../content/extract.ts";
import { analyzeArticle, awaitsMaterial, waitsForPage } from "../editorial/analyze.ts";
import { loadPrefilterInputs } from "../editorial/input.ts";
import { prefilterBatchSize, warmPrefilterBatch } from "../editorial/prefilter.ts";
import { ANALYSIS_PURPOSES } from "../editorial/models.ts";
import { isHistorical, NOTHING_TO_JUDGE, STALE_ON_DISCOVERY_MS } from "../content/materials.ts";
import { publishArticle } from "../publication/publish.ts";
import { managedRouting } from "../providers/model-config.ts";
import { MODEL_RECHECK_SECONDS, modelRetrySeconds } from "../providers/model-quota.ts";
import { isOpenRouterMinuteBudget } from "../providers/openrouter.ts";
import { BudgetExceededError, budgetMessage, failedReceiptId, failureKind } from "../providers/receipts.ts";
import { editorialPolicy } from "../modules.ts";
import { readsWholePost, sourceFetchesBody } from "../sources/uses.ts";
import { shutdownSignal } from "../lib/shutdown.ts";
import { articlePriority, enqueue, enqueueBatch, type BatchJob, ensureQueue, QUEUES, work } from "./queue.ts";

/** Minutes to wait after the n-th failed attempt; one more failure after the last ends in "failed". */
const RETRY_MINUTES = [5, 10, 20, 40, 60, 120, 240, 360];
/** Unusable model output is retried less: each retry is a paid call. */
const MAX_OUTPUT_FAILURES = 3;
/** Extraction gives up after this many errors and the article is judged on what it has. */
const MAX_EXTRACT_FAILURES = 3;
/** An article queued this long ago is queued again, in case its job was lost. */
const QUEUED_STALE = "30 minutes";

type Step = "extract" | "analyze";

interface Route {
  step: Step;
  /** Not an editorial source: no analysis; the post goes straight to event grouping as discussion evidence. */
  signal: boolean;
  historical: boolean;
  discovered_at: Date;
}

function processingPriority(row: { historical: boolean; signal?: boolean; discovered_at: Date }): number {
  // Keep the live feed moving when a long model outage leaves days of ordinary work queued.
  return !row.historical && !row.signal && Date.now() - row.discovered_at.getTime() < STALE_ON_DISCOVERY_MS ? 1 : articlePriority(row);
}

function enqueueAnalysis(articleId: string, priority: number, opts: { attemptTag?: string; startAfter?: Date; db?: Db } = {}) {
  const { attemptTag, startAfter, db } = opts;
  return enqueue(QUEUES.analyze, attemptTag ? { articleId, attemptTag } : { articleId },
    { singletonKey: attemptTag ? `manual:analyze:${articleId}:${attemptTag}` : articleId, priority, startAfter }, db);
}

/**
 * The article's next step: its body first while none is confirmed and the source asks for full text,
 * when there is only a title or a feed summary (the analysis judges the whole article), or when an X
 * post links an X Article (fetched before judging; a discussion post only while it is news, as
 * history adds no heat). A post of a source a module reads (sources.uses) is fetched like a report
 * while it is news: the module reads all of it.
 */
type RouteRow = { title: string; excerpt: string | null; body_text: string | null; body_status: string; site_fulltext: boolean; participation_mode: string; kind: string; config: Record<string, unknown>; uses: string[]; url: string; bare: boolean; backfill: boolean; published_at: Date | null; discovered_at: Date };

const routeRows = sql`
    SELECT a.id, a.body_status, s.site_fulltext, s.participation_mode, s.kind, s.config, s.uses, a.url, a.title, a.excerpt, a.body_text, (coalesce(a.body_text, '') = '' AND a.x_post IS NULL) AS bare,
           a.backfill, a.published_at, a.discovered_at
    FROM articles a JOIN sources s ON s.id = a.source_id`;

function route(row: RouteRow): Route {
  const historical = isHistorical(row);
  const signal = row.participation_mode !== "editorial";
  const whole = readsWholePost(row, { title: row.title, excerpt: row.excerpt, bodyText: row.body_text, url: row.url }) && (!signal || !historical);
  const pending = row.body_status === "pending";
  const wantsBody = sourceFetchesBody(row.kind, row.config, row.site_fulltext);
  const needsPage = whole && pageFetchable(row.url, row.kind) && (wantsBody || row.bare);
  const needsXArticle = row.kind === "x_search" && (whole || (row.participation_mode === "hot_signal" && !historical));
  return { step: pending && (needsPage || needsXArticle) ? "extract" : "analyze", signal, historical, discovered_at: row.discovered_at };
}

/**
 * The one way to hand an article to processing. `attemptTag` makes an explicit re-evaluation a new
 * (paid) request; the same tag reuses its receipt. With `db`, the job commits with the caller's write.
 * Posts of non-editorial sources skip the analysis queue: they only need recording and grouping.
 */
export async function queueProcessing(articleId: string, opts: { step?: Step; attemptTag?: string; db?: Db } = {}): Promise<string | null> {
  const db = opts.db ?? sql;
  const [row] = await db<RouteRow[]>`${routeRows} WHERE a.id = ${articleId}`;
  if (!row) return null;
  const r = route(row);
  const [queued] = await db<{ processing_attempt_tag: string | null }[]>`
    UPDATE articles SET processing_queued_at = now(), processing_attempt_tag = coalesce(${opts.attemptTag ?? null}, processing_attempt_tag)
    WHERE id = ${articleId} RETURNING processing_attempt_tag`;
  if (!queued) return null;
  // Extraction and the sweep only carry articleId; retain the current evaluation's paid identity.
  const job = routedJob(articleId, r, opts.step ?? r.step, queued.processing_attempt_tag ?? undefined);
  return enqueue(job.name, job.data, { singletonKey: job.singletonKey, priority: job.priority }, opts.db);
}

function routedJob(articleId: string, r: Route, step: Step, attemptTag?: string): BatchJob {
  const priority = processingPriority(r);
  if (step === "extract") return { name: QUEUES.extractBody, data: { articleId }, singletonKey: articleId, priority };
  if (r.signal && !attemptTag) {
    return { name: QUEUES.groupSignal, data: { articleId, signalOnly: true }, singletonKey: articleId, priority: articlePriority(r) };
  }
  if (!attemptTag && modelCallsEnabled() && prefilterBatchSize() > 1) {
    return { name: QUEUES.prefilter, data: { articleId }, singletonKey: articleId, priority };
  }
  return { name: QUEUES.analyze, data: { articleId, attemptTag }, priority,
    singletonKey: attemptTag ? `manual:analyze:${articleId}:${attemptTag}` : articleId };
}

/**
 * Whether processed material goes on to event grouping: an editorial report its analysis passed
 * (history too, which groupArticle settles without founding events), or a discussion post while it is
 * news. Everything else is finished once processed, and its grouping stays pending.
 */
export function needsGrouping(m: { participationMode: string; historical: boolean; relevance?: string | null }): boolean {
  return m.participationMode === "editorial" ? m.relevance === "pass" : m.participationMode === "hot_signal" && !m.historical;
}

/**
 * A post of a non-editorial source: recorded (hot_signal material only feeds heat; isolated material
 * never reaches public surfaces). Returns whether it is discussion evidence to group.
 */
export async function settleNonEditorial(articleId: string): Promise<{ group: boolean }> {
  const [row] = await sql<{ participation_mode: string; backfill: boolean; published_at: Date | null; discovered_at: Date; has_pub: boolean }[]>`
    UPDATE articles a SET processing_state = 'skipped', processing_attempts = 0, processing_retry_at = NULL, processing_queued_at = NULL
    FROM sources s WHERE s.id = a.source_id AND a.id = ${articleId} AND s.participation_mode <> 'editorial'
    RETURNING s.participation_mode, a.backfill, a.published_at, a.discovered_at,
      EXISTS (SELECT 1 FROM publications p WHERE p.article_id = a.id) AS has_pub`;
  if (!row) return { group: false };
  // Non-editorial material (hot_signal / isolated) never creates new publication rows; only an
  // existing row (from an editorial source later downgraded) is updated so old visibility retracts.
  if (row.has_pub) await publishArticle(articleId);
  return { group: needsGrouping({ participationMode: row.participation_mode, historical: isHistorical(row) }) };
}

async function processingInput(articleId: string, db: Db = sql) {
  const [row] = await db<{ participation_mode: string; revision: number; backfill: boolean; published_at: Date | null; discovered_at: Date; processing_attempt_tag: string | null }[]>`
    SELECT s.participation_mode, a.revision, a.backfill, a.published_at, a.discovered_at, a.processing_attempt_tag
    FROM articles a JOIN sources s ON s.id = a.source_id WHERE a.id = ${articleId}`;
  return row ? { ...row, historical: isHistorical(row) } : null;
}

/**
 * The analysis job: the article's current revision through analysis and publication; failures wait,
 * retry or end in "failed" (afterFailure). attemptTag makes an explicit re-evaluation a new (paid)
 * request; the same tag reuses its receipt.
 */
export async function processArticle(articleId: string, opts: { attemptTag?: string } = {}): Promise<{ state: string; retryAt?: Date }> {
  const row = await processingInput(articleId);
  if (!row) return { state: "missing" };
  try {
    return await processRevision(articleId, row, opts);
  } catch (error) {
    return afterFailure(articleId, row.revision, error);
  }
}

async function processRevision(articleId: string, row: NonNullable<Awaited<ReturnType<typeof processingInput>>>, opts: { attemptTag?: string }): Promise<{ state: string }> {
  if (row.participation_mode !== "editorial") {
    // Normally queued straight for grouping (queueProcessing); an explicit re-evaluation lands here.
    const { group } = await settleNonEditorial(articleId);
    if (group) await enqueue(QUEUES.groupSignal, { articleId, signalOnly: true }, { singletonKey: articleId, priority: articlePriority({ signal: true, historical: row.historical }) });
    return { state: "skipped" };
  }
  try {
    const result = await analyzeArticle(articleId, { attemptTag: opts.attemptTag });
    if (!result) return { state: "missing" };
    // Only a title or a feed summary: the article page first; extraction queues the analysis again.
    if (result.needsBody || !result.output) {
      await queueProcessing(articleId, { step: "extract" });
      return { state: "fetching-body" };
    }
    if (result.stale) return { state: "stale" }; // the newer revision has its own job
    const willGroup = needsGrouping({ participationMode: row.participation_mode, historical: row.historical, relevance: result.output.relevance });
    if (willGroup) {
      // Brand-new editorial reports publish once after grouping settles fact_id/story_id/selected,
      // eliminating redundant double publications/pool_search writes and cache purges. Existing
      // rows publish immediately to retract stale copy. English-first copy also goes out while grouping is queued.
      if (result.copyLocale === "en" || (await sql`SELECT 1 FROM publications WHERE article_id = ${articleId}`).length) {
        await publishArticle(articleId);
      }
      await enqueue(QUEUES.group, { articleId }, { singletonKey: articleId, priority: articlePriority({ signal: false, historical: row.historical }) });
    } else {
      await publishArticle(articleId);
    }
    await sql`UPDATE articles SET processing_attempts = 0, processing_retry_at = NULL, processing_queued_at = NULL
              WHERE id = ${articleId} AND revision = ${row.revision}`;
    return { state: result.output.relevance };
  } catch (error) {
    if (shutdownSignal.signal.aborted) throw error;
    if (failureKind(error) === "unknown") {
      // The provider may have billed this request: stop; ops.recover releases it once and requeues the article.
      await sql`UPDATE articles SET processing_state = 'failed', processing_error = ${`receipt ${failedReceiptId(error)} outcome unknown`}
                WHERE id = ${articleId} AND revision = ${row.revision}`;
      return { state: "unknown-receipt" };
    }
    throw error;
  }
}

/** Waits and retries for passing trouble; marks "failed" for refusals and exhausted retries. */
async function afterFailure(articleId: string, revision: number, error: unknown): Promise<{ state: string; retryAt?: Date }> {
  // Let pg-boss retry this job after restart, reusing settled receipts. A deploy is not an article
  // failure and must neither consume processing_attempts nor turn an incomplete chain terminal.
  if (shutdownSignal.signal.aborted) throw error;
  const message = String(error instanceof Error ? error.message : error).slice(0, 500);
  const kind = failureKind(error);
  if (kind === "busy" || kind === "budget") {
    // Not the article's fault: the same request is in flight, or the budget window is full.
    const seconds = error instanceof BudgetExceededError ? modelRetrySeconds(error) : 60;
    const retryAt = new Date(Date.now() + seconds * 1000);
    if (isOpenRouterMinuteBudget(error, true)
      || (error instanceof BudgetExceededError && error.service !== "openrouter_paid" && error.retryAfterSeconds <= 90)) {
      // Keep the article in the priority queue when the next minute slot opens, including when
      // the optional batch prefilter could not start. No application-level retry of a sent POST.
      await sql.begin(async tx => {
        const [updated] = await tx`
          UPDATE articles SET processing_state='new', processing_error=${message}, processing_retry_at=${retryAt}, processing_queued_at=now()
          WHERE id=${articleId} AND revision=${revision} RETURNING id`;
        if (!updated) return;
        const row = await processingInput(articleId, tx);
        if (row) await enqueueAnalysis(articleId, processingPriority(row), {
          attemptTag: row.processing_attempt_tag ?? undefined, startAfter: retryAt, db: tx,
        });
      });
    } else {
      await sql`UPDATE articles SET processing_state = 'new', processing_error = ${message}, processing_retry_at = ${retryAt}, processing_queued_at = NULL
                WHERE id = ${articleId} AND revision = ${revision}`;
    }
    return { state: "waiting", retryAt };
  }
  const [a] = await sql<{ processing_attempts: number }[]>`SELECT processing_attempts FROM articles WHERE id = ${articleId} AND revision = ${revision}`;
  if (!a) return { state: "stale" };
  const attempts = a.processing_attempts + 1;
  const refused = kind === "refused";
  const exhausted = attempts > RETRY_MINUTES.length || (kind === "unusable" && attempts >= MAX_OUTPUT_FAILURES);
  if (refused || exhausted) {
    await sql`UPDATE articles SET processing_state = 'failed', processing_error = ${message}, processing_attempts = ${attempts},
                processing_retry_at = NULL, processing_queued_at = NULL WHERE id = ${articleId} AND revision = ${revision}`;
    return { state: "failed" };
  }
  const retryAt = new Date(Date.now() + RETRY_MINUTES[attempts - 1]! * 60_000);
  await sql`UPDATE articles SET processing_state = 'new', processing_error = ${message}, processing_attempts = ${attempts},
              processing_retry_at = ${retryAt}, processing_queued_at = NULL WHERE id = ${articleId} AND revision = ${revision}`;
  return { state: "retrying", retryAt };
}

export async function registerContentJobs(boss: PgBoss) {
  await work(boss, QUEUES.analyze, { localConcurrency: config.analysisConcurrency, pollingIntervalSeconds: 2 }, ({ articleId, attemptTag }) => processArticle(articleId, { attemptTag }));
  await ensureQueue(QUEUES.prefilter);
  // Drain existing jobs even when an operator turns batching off between deployments.
  await boss.work<{ articleId: string }>(QUEUES.prefilter, { batchSize: prefilterBatchSize(), notifyPollingIntervalSeconds: 5, burstWhenBatchFull: true, pollingIntervalSeconds: 2, perJobResults: true }, async jobs => {
    const inputs = await loadPrefilterInputs(jobs.map(job => job.data.articleId));
    const candidates = inputs.flatMap(input => input && !waitsForPage(input) && !awaitsMaterial(input) ? [input] : []);
    const failures = modelCallsEnabled() ? await warmPrefilterBatch(candidates) : new Map<string, unknown>();
    return Promise.all(jobs.map(async job => {
      const { articleId } = job.data;
      const row = await processingInput(articleId);
      const error = failures.get(articleId);
      const input = inputs.find(value => value?.id === articleId);
      const output = !row ? { state: "missing" } : error && row.revision === input?.revision
        ? await afterFailure(articleId, row.revision, error)
        : { state: "enqueued", jobId: await enqueueAnalysis(articleId, processingPriority(row)) };
      return { id: job.id, status: "completed" as const, output };
    }));
  });
}

/**
 * Graceful degradation onto the excerpt needs an excerpt: with no body, no excerpt and no post there
 * is nothing left to judge the article on, and completing it "unconfirmed" would strand it analyzed
 * but unjudged with no path back (an analysis of nothing commits no model call). Such an extraction
 * ends the article as a failure a requeue can retry once the page is fetchable again. Only an editorial
 * source's article is judged: discussion posts and those a module reads are recorded and grouped without.
 * A fetch that broke, rather than a page without a body, keeps its own error.
 */
async function failIfNothingToJudge(articleId: string, revision: number, error = NOTHING_TO_JUDGE): Promise<boolean> {
  const [row] = await sql<{ failed: boolean }[]>`
    UPDATE articles a SET processing_state = 'failed', processing_error = ${error},
      processing_attempts = 0, processing_retry_at = NULL, processing_queued_at = NULL
    FROM sources s WHERE s.id = a.source_id AND s.participation_mode = 'editorial'
      AND a.id = ${articleId} AND a.revision = ${revision} AND a.body_status <> 'ok'
      AND coalesce(a.body_text, '') = '' AND coalesce(a.excerpt, '') = '' AND a.x_post IS NULL
    RETURNING true AS failed`;
  return !!row?.failed;
}

/**
 * Body extraction before analysis. Failures are retried a few times; after that the article is judged
 * on the excerpt it has ("unconfirmed" body, never a wrong one) — or fails when there is no excerpt.
 */
export async function registerExtractionJobs(boss: PgBoss) {
  await work(boss, QUEUES.extractBody, { localConcurrency: 4, pollingIntervalSeconds: 2 }, async ({ articleId }) => {
    const [input] = await sql<{ revision: number }[]>`SELECT revision FROM articles WHERE id = ${articleId}`;
    if (!input) return { state: "missing" };
    try {
      const state = await extractArticleBody(articleId);
      // Extraction's failures do not count against the analysis that follows (a new revision starts over anyway).
      if (state !== "skipped") await sql`UPDATE articles SET processing_attempts = 0, processing_retry_at = NULL WHERE id = ${articleId} AND revision = ${input.revision}`;
      // An unreadable page ("unconfirmed") degrades onto the excerpt — unless there is none to judge on.
      if (state === "unconfirmed" && (await failIfNothingToJudge(articleId, input.revision))) return { state: "failed" };
      // A newer revision may still need a body after this task's result was discarded.
      await queueProcessing(articleId);
      return { state };
    } catch (error) {
      // A deploy is not the article's failure: pg-boss retries this job after the restart, as for analysis.
      if (shutdownSignal.signal.aborted) throw error;
      const message = String(error instanceof Error ? error.message : error).slice(0, 500);
      const [a] = await sql<{ processing_attempts: number }[]>`
        UPDATE articles SET processing_attempts = processing_attempts + 1, processing_error = ${`extract: ${message}`},
          processing_queued_at = NULL, processing_retry_at = now() + interval '10 minutes'
        WHERE id = ${articleId} AND revision = ${input.revision} AND body_status <> 'ok' RETURNING processing_attempts`;
      if (!a) {
        await queueProcessing(articleId);
        return { state: "skipped" };
      }
      if (a.processing_attempts < MAX_EXTRACT_FAILURES) return { state: "retrying" };
      await sql`UPDATE articles SET body_status = 'unconfirmed', processing_attempts = 0, processing_retry_at = NULL
        WHERE id = ${articleId} AND revision = ${input.revision} AND body_status = 'pending'`;
      if (await failIfNothingToJudge(articleId, input.revision, `extract: ${message}`)) return { state: "failed" };
      await queueProcessing(articleId);
      return { state: "unconfirmed" };
    }
  });
}

/**
 * The retry timer (content.sweep): articles waiting for processing whose retry time has come, whose
 * job was never created (a crash between write and enqueue), or whose job has waited half an hour
 * (pg-boss refuses the duplicate while it still exists). Older managed budget delays are also
 * reconsidered so a still-available fallback can pick them up. Returns the jobs actually created.
 */
export async function sweepUnprocessed(): Promise<{ enqueued: number }> {
  const reconsider = managedRouting() && modelCallsEnabled();
  return sql.begin(async tx => {
    const rows = await tx<(RouteRow & { id: string })[]>`${routeRows}
      WHERE a.processing_state = 'new' AND a.created_at < now() - interval '3 minutes'
        AND (a.processing_retry_at IS NULL OR a.processing_retry_at <= now()
          OR (${reconsider} AND a.processing_retry_at > now() + make_interval(secs => ${MODEL_RECHECK_SECONDS})
            AND (a.processing_error LIKE ${budgetMessage("gemini", "%")} OR a.processing_error LIKE ${budgetMessage("groq", "%")})))
        AND (a.processing_queued_at IS NULL OR a.processing_queued_at < now() - ${QUEUED_STALE}::interval)
      ORDER BY a.discovered_at DESC LIMIT 500 FOR UPDATE OF a SKIP LOCKED`;
    if (!rows.length) return { enqueued: 0 };
    const enqueued = await queueRows(tx, rows);
    return { enqueued };
  });
}

/**
 * After a receipt is released (operations/recover.ts), the article that stopped on it goes straight
 * back to processing. An older receipt must not reset a different failure's retry budget.
 */
export async function resumeAfterRelease(receipt: { id: number; purpose: string; subject: string | null; autoReleased: boolean }, db: Db): Promise<boolean> {
  const isAnalysisStep = ANALYSIS_PURPOSES.has(receipt.purpose) || Boolean(editorialPolicy().analysisPurposes?.includes(receipt.purpose));
  const match = isAnalysisStep && /^article:([^@:#]+)(?:@(\d+))?(?:[:#]|$)/.exec(receipt.subject ?? "");
  if (!match) return false;
  const article = match[1]!;
  const revision = match[2] ? db`AND revision::text = ${match[2]}` : db``;
  // Only an operator may resume a failure whose message has no receipt number.
  const unnumbered = receipt.autoReleased ? db`` : db`OR processing_error IS NULL OR processing_error IN ('unknown receipt', 'receipt outcome unknown')`;
  const [a] = await db`UPDATE articles SET processing_state = 'new', processing_attempts = 0, processing_retry_at = NULL, processing_error = NULL
                        WHERE id = ${article} ${revision} AND processing_state = 'failed'
                          AND (processing_error = ${`receipt ${receipt.id} outcome unknown`} ${unnumbered}) RETURNING id`;
  return !!a && !!(await queueProcessing(article, { step: "analyze", db }));
}

async function queueRows(tx: Db, rows: (RouteRow & { id: string })[]) {
  const stamped = await tx<{ id: string; processing_attempt_tag: string | null }[]>`
    UPDATE articles SET processing_queued_at = now() WHERE id = ANY(${rows.map(r => r.id)}::text[]) RETURNING id, processing_attempt_tag`;
  const tags = new Map(stamped.map(r => [r.id, r.processing_attempt_tag]));
  return enqueueBatch(rows.map(row => {
    const r = route(row);
    return routedJob(row.id, r, r.step, tags.get(row.id) ?? undefined);
  }), tx);
}

/** How the runs page groups failures: the message with ids and numbers masked. */
export const failureGroupSql = (column = "processing_error") =>
  sql.unsafe(`regexp_replace(left(coalesce(${column}, '(no message)'), 120), '[0-9a-f]{8,}|[0-9]{4,}', '…', 'g')`);

/**
 * Admin: failed articles of the last 30 days back into processing, all or one failure group. The
 * first ones are queued now; the sweep picks up the rest within minutes.
 */
export async function requeueFailed(group: string | null): Promise<{ requeued: number }> {
  const rows = await sql<{ id: string }[]>`
    UPDATE articles SET processing_state = 'new', processing_attempts = 0, processing_retry_at = NULL, processing_error = NULL
    WHERE processing_state = 'failed' AND discovered_at > now() - interval '30 days'
      AND (${group}::text IS NULL OR ${failureGroupSql()} = ${group})
    RETURNING id`;
  if (rows.length) await sql.begin(async tx => {
    const selected = await tx<(RouteRow & { id: string })[]>`${routeRows}
      WHERE a.id = ANY(${rows.slice(0, 500).map(row => row.id)}::text[]) AND a.processing_state = 'new' FOR UPDATE OF a`;
    await queueRows(tx, selected);
  });
  return { requeued: rows.length };
}
