import { randomUUID } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import { sql, type Db, type Tx } from "../../db.ts";
import { shutdownSignal } from "../../lib/shutdown.ts";
import { tweetIdFromUrl } from "../../lib/url.ts";
import { receiptState, completeReceipt, BudgetExceededError, ReceiptBusyError, ReceiptUnknownError, logicalKeyFor } from "../../providers/receipts.ts";
import { brightDataProvider, isSnapshotId } from "../../providers/twitter/brightdata.ts";
import { providerConfig, twitterConfig, twitterEnabled } from "../../providers/twitter/config.ts";
import { chargeTwitter, saveTwitterState, scheduledAllowance, settleTwitterFailure, settleTwitterPage, syncTwitterUsage, twitterBudget, twitterReceipt, twitterState } from "../../providers/twitter/quota.ts";
import { TWITTER_PROVIDERS, TwitterError, TwitterRejected, type SnapshotProvider, type SearchProvider, type TwitterFailure, type TwitterPage, type TwitterProviderName } from "../../providers/twitter/types.ts";
import { weirProvider } from "../../providers/twitter/weir.ts";
import { xIdTimestampMs } from "../../content/posts.ts";
import { nextStaggeredFetchAt, twitterCohortPhaseMs } from "../stagger.ts";
import type { SourceRow } from "../types.ts";
import { twitterAccount } from "./accounts.ts";
import { storeTwitterPost, twitterCandidate } from "./material.ts";

const MINUTE = 60_000;
const PLAN = "twitter.collection";
const BRIGHT = "twitter.snapshot";
const ROUTER = "twitter.router";
const circuitKey = (name: TwitterProviderName) => `twitter.circuit.${name}`;
const asId = (value: unknown) => typeof value === "string" && /^\d{1,19}$/.test(value) ? BigInt(value) : 0n;

type Member = { id: string; handle: string | null; lastId?: string; keywords?: string; since: string; scope: string };
type Position = { scope: string; checkedThrough?: string; lastTweetId?: string };
type Plan = {
  id: string; members: Member[]; language: string; until: string; limit: number;
  page: number; cursors: string[]; newest: Record<string, string>; found: number; created: number;
  counts?: Record<string, { found: number; created: number }>;
};
type BrightJob = {
  plan: Plan; part: "discover" | "lookup"; cap: number; perAccount: number; urls?: string[]; snapshot?: string;
  receiptId?: number; nextPoll?: number; blocked?: boolean;
};
type Circuit = { failures: number; until: number; reason: TwitterFailure; at: string };
type Router = { current: TwitterProviderName | null; last: string; result: string; switches: Array<{ from: TwitterProviderName | null; to: TwitterProviderName | null; at: string }> };
type CollectionResult = { status: string; provider?: TwitterProviderName; found?: number; created?: number; errors?: string[]; retryAt?: string };

async function locked<T>(fn: () => Promise<T>): Promise<T | null> {
  // Keep the connection available during HTTP. The token scopes renewal and release
  // to this owner, even if a stalled process resumes after its lease expired.
  const owner = randomUUID();
  const lease = await sql`INSERT INTO settings (key, value, updated_by)
    VALUES ('twitter-collection-lease', to_jsonb(${owner}::text), 'twitter')
    ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()
      WHERE settings.updated_at < now() - interval '10 minutes' RETURNING key`;
  if (!lease.length) return null;
  const timer = setInterval(() => {
    void sql`UPDATE settings SET updated_at = now()
      WHERE key = 'twitter-collection-lease' AND value = to_jsonb(${owner}::text)`
      .catch(() => console.warn("twitter collection lease renewal failed"));
  }, MINUTE).unref();
  try { return await fn(); }
  finally {
    clearInterval(timer);
    await sql`DELETE FROM settings WHERE key = 'twitter-collection-lease' AND value = to_jsonb(${owner}::text)`;
  }
}

function failure(error: unknown): TwitterError {
  if (error instanceof TwitterError) return error;
  if (error instanceof TwitterRejected) return new TwitterError(error.kind, error.retryAt);
  if (error instanceof ReceiptUnknownError && (error.cause instanceof TwitterError || error.cause instanceof TwitterRejected)) return failure(error.cause);
  if (error instanceof BudgetExceededError) return new TwitterError("quota", Date.now() + (error.retryAfterSeconds ?? 60) * 1000);
  if (error instanceof ReceiptBusyError || error instanceof ReceiptUnknownError) return new TwitterError("unknown");
  throw error;
}

async function stop(name: TwitterProviderName, error: TwitterError) {
  const config = twitterConfig();
  const previous = await twitterState<Circuit>(circuitKey(name));
  const failures = (previous?.failures ?? 0) + 1;
  const immediate = ["rate-limit", "authentication", "permission", "configuration", "billing-protection-required", "invalid-response", "timeout", "quota", "unknown"].includes(error.kind);
  const fallbackWait = config.cooldown * 1000;
  const until = Math.max(error.retryAt ?? 0, Date.now() + (immediate || failures >= config.threshold ? fallbackWait : MINUTE));
  const state = { failures, until, reason: error.kind, at: new Date().toISOString() };
  await saveTwitterState(sql, circuitKey(name), state);
  return state;
}

async function routeResult(current: TwitterProviderName | null, result: string) {
  const previous = await twitterState<Router>(ROUTER);
  const at = new Date().toISOString();
  const switches = previous?.switches ?? [];
  if ((previous?.current ?? null) !== current) switches.push({ from: previous?.current ?? null, to: current, at });
  if (previous?.current === current && previous.result === result && result === "unavailable") return;
  await saveTwitterState(sql, ROUTER, { current, last: at, result, switches: switches.slice(-20) });
}

async function eligibleSources(now: Date, sourceId?: string) {
  const windowStart = +now - twitterConfig().windowHours * 3_600_000;
  const sources = await sql<(SourceRow & { last_fetch_at: Date | null })[]>`
    SELECT id, name, kind, config, tier, participation_mode, uses, interval_minutes, enabled, cursor, fail_count, last_fetch_at
    FROM sources WHERE enabled AND kind = 'x_search' AND config ? 'twitter'
      AND (next_fetch_at IS NULL OR next_fetch_at <= ${now} OR id = ${sourceId ?? null})
      AND (${sourceId ?? null}::text IS NULL OR id = ${sourceId ?? null})
    ORDER BY next_fetch_at NULLS FIRST, id`;
  return sources.flatMap(source => {
    const account = twitterAccount(source.config);
    const stale = source.last_fetch_at !== null && +source.last_fetch_at <= windowStart;
    return account && (!account.startAfter || Date.parse(account.startAfter) < +now) ? [{ source, account, stale }] : [];
  }).sort((a, b) => Number(a.source.last_fetch_at !== null) - Number(b.source.last_fetch_at !== null)
    || Number(b.stale) - Number(a.stale)
    || a.account.priority - b.account.priority);
}

function accountScope(account: NonNullable<ReturnType<typeof twitterAccount>>, language: string) {
  const identity = [account.handle?.toLowerCase(), account.keywords, language];
  if (account.startAfter) identity.push(account.startAfter);
  return JSON.stringify(identity);
}

function planFor(rows: Awaited<ReturnType<typeof eligibleSources>>, now: Date, limit: number, maxAccounts: number): Plan | null {
  const config = twitterConfig();
  const [first] = rows;
  if (!first || limit <= 0 || maxAccounts <= 0) return null;
  const language = first.account.language ?? config.language;
  const selected = first.account.keywords ? [first] : rows.filter(row => row.account.handle && !row.account.keywords &&
    (row.account.language ?? config.language) === language).slice(0, maxAccounts);
  const floor = +now - config.windowHours * 3_600_000;
  return { id: randomUUID(), language, until: now.toISOString(), limit, page: 0, cursors: [], newest: {}, found: 0, created: 0, counts: {},
    members: selected.map(({ source, account }) => {
      const scope = accountScope(account, language);
      const previous = source.cursor?.twitter as Position | undefined;
      const cursor = previous?.scope === scope ? previous : undefined;
      const checked = Date.parse(cursor?.checkedThrough ?? "");
      const boundary = account.startAfter ? Math.max(floor, Date.parse(account.startAfter)) : floor;
      const since = Number.isFinite(checked) ? Math.min(+now, Math.max(boundary, checked - 10 * MINUTE)) : boundary;
      return { id: source.id, handle: account.handle, keywords: account.keywords, lastId: cursor?.lastTweetId, since: new Date(since).toISOString(), scope };
    }),
  };
}

function stillMember(source: SourceRow, member: Member | undefined, plan: Plan): member is Member {
  const account = twitterAccount(source.config);
  return !!account && !!member && accountScope(account, account.language ?? twitterConfig().language) === member.scope
    && (account.language ?? twitterConfig().language) === plan.language;
}

async function applyPage(tx: Tx, plan: Plan, page: TwitterPage, name: TwitterProviderName, now: Date): Promise<Plan> {
  const rows = await tx<SourceRow[]>`SELECT id, name, kind, config, tier, participation_mode, uses, interval_minutes, enabled, cursor, fail_count
    FROM sources WHERE enabled AND id = ANY(${plan.members.map(member => member.id)}::text[]) ORDER BY id FOR UPDATE`;
  const allowModel = providerConfig(name).modelAllowed;
  const byHandle = new Map(rows.flatMap(source => {
    const member = plan.members.find(account => account.id === source.id);
    return stillMember(source, member, plan) ? [[member.handle?.toLowerCase() ?? "", { source, member }] as const] : [];
  }));
  const next = { ...plan, newest: { ...plan.newest }, found: plan.found + page.returned, counts: { ...plan.counts } };
  for (const post of page.posts) {
    const match = byHandle.get(post.handle.toLowerCase()) ?? byHandle.get("");
    if (!match || (match.source.config.xUserId && post.authorId && match.source.config.xUserId !== post.authorId)
      || post.createdAt < match.member.since || post.createdAt >= plan.until || asId(post.id) <= asId(match.member.lastId)) continue;
    if (asId(post.id) > asId(next.newest[match.source.id])) next.newest[match.source.id] = post.id;
    const candidate = twitterCandidate(post, plan.language, match.source);
    const stored = candidate && await storeTwitterPost(tx, match.source, candidate, post, name, allowModel, now) ? 1 : 0;
    next.created += stored;
    const counts = next.counts[match.source.id] ?? { found: 0, created: 0 };
    next.counts[match.source.id] = { found: counts.found + 1, created: counts.created + stored };
  }
  return next;
}

async function recordBatchFailure(db: Db, plan: Plan, name: TwitterProviderName, now: Date, reason: string) {
  const failureScope = reason === "quota" ? "budget" : "provider";
  await db`INSERT INTO fetch_runs (source_id, started_at, finished_at, status, error, detail)
    SELECT id, ${now}, ${now}, 'skipped', ${reason}, ${db.json({ failureScope, twitterProvider: name })}
    FROM sources WHERE enabled AND id = ANY(${plan.members.map(member => member.id)}::text[])`;
}

async function finish(tx: Tx, plan: Plan, name: TwitterProviderName, now: Date, problem?: string, budgetTight = false) {
  if (problem) {
    await recordBatchFailure(tx, plan, name, now, problem);
    return;
  }
  const rows = await tx<SourceRow[]>`SELECT id, name, kind, config, tier, participation_mode, uses, interval_minutes, enabled, cursor, fail_count
    FROM sources WHERE enabled AND id = ANY(${plan.members.map(member => member.id)}::text[]) ORDER BY id FOR UPDATE`;
  const options = twitterConfig();
  for (const source of rows) {
    const member = plan.members.find(account => account.id === source.id);
    if (!stillMember(source, member, plan)) continue;
    const account = twitterAccount(source.config)!;
    const interval = account.intervalMinutes ?? Math.max(source.interval_minutes, options.interval * 2 ** (account.priority - 1));
    const pace = budgetTight && account.priority > 1 ? interval * 2 : interval;
    const saved = source.cursor?.twitter as Position | undefined;
    const previous = saved?.scope === member.scope ? saved : undefined;
    const lastTweetId = [plan.newest[source.id], member.lastId, previous?.lastTweetId].reduce((a, b) => asId(a) >= asId(b) ? a : b);
    const checkedThrough = [plan.until, previous?.checkedThrough ?? ""].sort().at(-1);
    const cursor = { ...source.cursor, initializedAt: source.cursor?.initializedAt ?? now.toISOString(),
      lastOkAt: now.toISOString(), twitter: { scope: member.scope, checkedThrough, lastTweetId } };
    const paceMinutes = Math.min(pace, 1440);
    const nextFetchAt = nextStaggeredFetchAt(source.id, paceMinutes, +now, twitterCohortPhaseMs(source.id, paceMinutes));
    await tx`UPDATE sources SET cursor = ${tx.json(cursor as never)}, last_fetch_at = ${now},
      last_ok_at = ${now}, last_error = NULL, fail_count = 0, health = 'ok',
      next_fetch_at = ${nextFetchAt}, updated_at = now() WHERE id = ${source.id}`;
    const counts = plan.counts?.[source.id];
    await tx`INSERT INTO fetch_runs (source_id, started_at, finished_at, status, found_count, new_count, error, detail)
      VALUES (${source.id}, ${new Date(plan.until)}, ${now}, 'ok', ${counts?.found ?? 0}, ${counts?.created ?? 0},
        NULL, ${tx.json({ twitterProvider: name, accounts: rows.length, pages: plan.page + 1, unmeasured: true })})`;
  }
}

async function retry<T>(fn: () => Promise<T>): Promise<T> {
  const { retries } = twitterConfig();
  for (let attempt = 0;; attempt += 1) {
    try { return await fn(); }
    catch (error) {
      // Only a definitive refusal can safely be re-sent. Polling retries happen on later cron ticks.
      if (!(error instanceof TwitterRejected) || error.kind !== "server" || attempt >= retries) throw error;
      const delay = Math.max(error.retryAt ? error.retryAt - Date.now() : 0, 1000 * 2 ** attempt + Math.random() * 500);
      if (delay > 5000) throw error;
      await sleep(delay, undefined, { signal: shutdownSignal.signal });
    }
  }
}

async function weirPage(provider: SearchProvider, plan: Plan, now: Date, usage?: Awaited<ReturnType<SearchProvider["usage"]>>): Promise<CollectionResult> {
  const since = plan.members.map(member => member.since).sort()[0]!;
  const minId = plan.members.map(member => asId(member.lastId)).reduce((a, b) => a < b ? a : b);
  const sinceId = minId && xIdTimestampMs(String(minId)) >= Date.parse(since) ? String(minId) : undefined;
  const { answer, receiptId } = await retry(() => chargeTwitter(provider, twitterReceipt(provider.name, plan.id, String(plan.page)), 1 + plan.limit,
    async () => ({ page: await provider.search({ handles: plan.members.flatMap(member => member.handle ?? []), query: plan.members[0]?.keywords,
      language: plan.language, since, until: plan.until, sinceId, limit: plan.limit, cursor: plan.cursors.at(-1) }) }), usage));
  const { page } = answer;
  const broken = page.paginationError || (page.next && plan.cursors.includes(page.next)) || (page.returned > 0 && page.rejected === page.returned);
  // A fixed query window/cursor survives restart. Catch-up spans at most three pages per batch.
  const cursor = !broken && plan.page < 2 ? page.next : undefined;
  const saved = await sql.begin(async tx => {
    const next = await applyPage(tx, plan, page, "weir", now);
    await settleTwitterPage(tx, "weir", receiptId, page);
    await completeReceipt(tx, receiptId, "payload");
    if (cursor) await saveTwitterState(tx, PLAN, { ...next, page: next.page + 1, cursors: [...next.cursors, cursor] });
    else {
      await saveTwitterState(tx, PLAN, null);
      await finish(tx, next, "weir", now, broken ? "invalid-response" : undefined, plan.limit < twitterConfig().pageSize);
    }
    return next;
  });
  if (cursor && (await twitterBudget("weir")).remaining >= 1 + plan.limit) {
    return weirPage(provider, { ...saved, page: saved.page + 1, cursors: [...saved.cursors, cursor] }, now);
  }
  return { status: broken ? "invalid-response" : cursor ? "paging" : page.next ? "capped" : "ok", provider: "weir" as const, found: saved.found, created: saved.created };
}

async function brightStep(provider: SnapshotProvider, job: BrightJob, now: Date, usage?: Awaited<ReturnType<SnapshotProvider["usage"]>>): Promise<CollectionResult> {
  if (!job.snapshot) {
    const selection = job.urls ? { urls: job.urls } : { handles: job.plan.members.map(member => member.handle!), limit: job.perAccount };
    const { answer, receiptId } = await chargeTwitter(provider, twitterReceipt(provider.name, job.plan.id, job.part), job.cap,
      async () => ({ snapshot: await provider.submit(selection) }), usage);
    await saveTwitterState(sql, BRIGHT, { ...job, snapshot: answer.snapshot, receiptId, nextPoll: +now + MINUTE });
    return { status: "submitted", provider: "brightdata" };
  }
  const snapshot = job.snapshot;
  const state = await provider.poll(snapshot);
  const page = state === "ready" ? await provider.download(snapshot, job.cap) : null;
  if (state === "pending" || state === "ready" && !page) {
    await saveTwitterState(sql, BRIGHT, { ...job, nextPoll: +now + MINUTE });
    return { status: "pending", provider: "brightdata" };
  }
  return sql.begin(async tx => {
    const receiptId = job.receiptId!;
    await completeReceipt(tx, receiptId, "payload");
    if (!page) {
      await recordBatchFailure(tx, job.plan, "brightdata", now, "server");
      await settleTwitterFailure(tx, "brightdata", receiptId);
      await saveTwitterState(tx, BRIGHT, null);
      return { status: "snapshot-failed", provider: "brightdata" };
    }
    const next = await applyPage(tx, job.plan, page, "brightdata", now);
    await settleTwitterPage(tx, "brightdata", receiptId, page);
    const urls = job.part === "discover" ? [...new Set(page.urls)].filter(url => {
      const id = tweetIdFromUrl(url);
      const handle = url.split("/")[3]?.toLowerCase();
      const member = job.plan.members.find(member => member.handle?.toLowerCase() === handle);
      return !!member && !!id && asId(id) > asId(member.lastId) && xIdTimestampMs(id) >= Date.parse(member.since)
        && xIdTimestampMs(id) < Date.parse(job.plan.until) && !page.posts.some(post => post.id === id);
    }) : [];
    const known = urls.length ? await tx<{ identity_key: string }[]>`SELECT identity_key FROM articles
      WHERE identity_key = ANY(${urls.map(url => `x:${tweetIdFromUrl(url)}`)}::text[])` : [];
    const pending = urls.filter(url => !known.some(row => row.identity_key === `x:${tweetIdFromUrl(url)}`));
    if (pending.length) {
      await saveTwitterState(tx, BRIGHT, { plan: next, part: "lookup", cap: pending.length, perAccount: job.perAccount, urls: pending } satisfies BrightJob);
      return { status: "discovered", provider: "brightdata", found: next.found, created: next.created };
    }
    const broken = page.returned > 0 && page.rejected === page.returned || job.part === "lookup" && page.urls.length > 0;
    await finish(tx, next, "brightdata", now, broken ? "invalid-response" : undefined);
    await saveTwitterState(tx, BRIGHT, null);
    return { status: broken ? "invalid-response" : "ok", provider: "brightdata", found: next.found, created: next.created };
  });
}

async function runCollection(sourceId?: string): Promise<CollectionResult> {
  const now = new Date();
  const config = twitterConfig();
  const errors: string[] = [];
  let retryAt: number | undefined;
  const note = (name: TwitterProviderName, reason: string, time?: number) => {
    errors.push(`${name}: ${reason}`);
    if (time && time > +now) retryAt = Math.min(retryAt ?? time, time);
  };
  const brightConfig = providerConfig("brightdata");
  const waiting = await twitterState<BrightJob>(BRIGHT);
  if (waiting?.snapshot && !waiting.blocked && waiting.nextPoll && waiting.nextPoll > +now
    && config.priority.includes("brightdata") && !brightConfig.reason) return { status: "pending", provider: "brightdata" };
  if (waiting && config.priority.includes("brightdata") && !brightConfig.reason && !waiting.blocked && (waiting.nextPoll ?? 0) <= +now) {
    let recorded = false;
    try {
      const result = await brightStep(brightDataProvider(brightConfig), waiting, now);
      if (result.status === "snapshot-failed" || result.status === "invalid-response") {
        recorded = true;
        throw new TwitterError(result.status === "snapshot-failed" ? "server" : "invalid-response");
      }
      await saveTwitterState(sql, circuitKey("brightdata"), null);
      await routeResult("brightdata", result.status);
      return result;
    } catch (error) {
      const problem = failure(error);
      if (!recorded && !shutdownSignal.signal.aborted) await recordBatchFailure(sql, waiting.plan, "brightdata", now, problem.kind);
      const state = await stop("brightdata", problem);
      note("brightdata", problem.kind, state.until);
      const remaining = await twitterState<BrightJob>(BRIGHT);
      if (remaining?.snapshot) {
        // No resubmission while the existing snapshot can still be polled.
        if (error instanceof TwitterRejected && error.status === 404) {
          await sql.begin(async tx => {
            await settleTwitterFailure(tx, "brightdata", remaining.receiptId!);
            await completeReceipt(tx, remaining.receiptId!, "payload");
            await saveTwitterState(tx, BRIGHT, null);
          });
        } else {
          await saveTwitterState(sql, BRIGHT, { ...remaining, nextPoll: state.until });
          await routeResult("brightdata", "poll-deferred");
          return { status: "poll-deferred", provider: "brightdata", errors, retryAt: new Date(state.until).toISOString() };
        }
      } else if (remaining && (error instanceof ReceiptUnknownError || problem.kind === "unknown")) {
        await saveTwitterState(sql, BRIGHT, { ...remaining, blocked: true });
      } else if (remaining && remaining.part === "lookup" && problem.kind === "quota") {
        await saveTwitterState(sql, BRIGHT, { ...remaining, nextPoll: state.until });
      } else {
        await saveTwitterState(sql, BRIGHT, null);
      }
    }
  }

  const rows = await eligibleSources(now, sourceId);
  let weir = await twitterState<Plan>(PLAN);
  if (weir && Date.parse(weir.until) < +now - config.windowHours * 3_600_000) {
    await saveTwitterState(sql, PLAN, null);
    weir = null;
  }
  if (!rows.length && !weir) return { status: "idle", ...(errors.length ? { errors } : {}) };
  const day = new Date(now);
  day.setUTCHours(0, 0, 0, 0);
  const [total] = await sql<{ count: number }[]>`SELECT count(*) FROM articles
    WHERE discovered_at >= ${day} AND raw ? 'twitter'`;
  if (!weir && (total?.count ?? 0) >= config.target) {
    await routeResult(null, "target-reached");
    day.setUTCDate(day.getUTCDate() + 1);
    return { status: "target-reached", retryAt: day.toISOString() };
  }

  for (const name of config.priority) {
    const cfg = providerConfig(name);
    if (cfg.reason) { note(name, cfg.reason); continue; }
    const circuit = await twitterState<Circuit>(circuitKey(name));
    if (circuit && circuit.until > +now) { note(name, circuit.reason, circuit.until); continue; }
    if (name === "brightdata" && await twitterState<BrightJob>(BRIGHT)) { note(name, "snapshot outstanding"); continue; }
    let started: Plan | null = null;
    let recorded = false;
    try {
      if (name === "weir" && weir) {
        started = weir;
        const result = await weirPage(weirProvider(cfg), weir, now);
        if (result.status === "invalid-response") { recorded = true; throw new TwitterError("invalid-response"); }
        await saveTwitterState(sql, circuitKey(name), null);
        await routeResult(name, result.status);
        return result;
      }
      const compatible = name === "weir" ? rows : rows.filter(row => row.account.handle && !row.account.keywords);
      if (!compatible.length) { note(name, "source capability unavailable"); continue; }
      // Pace new scheduled batches only. Resume already admitted pages and
      // snapshots above, and retain the operator's explicit fetch-now action.
      let allowance = Infinity;
      if (!sourceId) {
        const { daily, dailyCap, dailyLeft } = await twitterBudget(name, null, sql, now);
        const batch = name === "weir" ? config.pageSize + 1 : config.brightPerAccount * config.batchSize;
        const minimum = name === "weir" ? 2 : 1;
        allowance = scheduledAllowance(dailyCap, daily.used + daily.held, batch, now);
        if (allowance < minimum && dailyLeft >= minimum) {
          const nextHour = new Date(now);
          nextHour.setUTCMinutes(60, 0, 0);
          retryAt = Math.min(retryAt ?? Infinity, +nextHour);
          continue;
        }
      }
      const provider = name === "weir" ? weirProvider(cfg) : brightDataProvider(cfg);
      const usage = await syncTwitterUsage(provider);
      const budget = await twitterBudget(name, usage);
      const available = Math.min(allowance, budget.remaining);
      const limit = name === "weir" ? Math.min(config.pageSize, available - 1) : Math.min(config.brightPerAccount, available);
      const maxAccounts = name === "weir" ? config.batchSize : Math.min(config.batchSize, Math.floor(available / Math.max(1, limit)));
      const plan = planFor(compatible, now, limit, maxAccounts);
      if (!plan) {
        const needed = name === "weir" ? 2 : 1;
        const nextDay = new Date(now);
        nextDay.setUTCHours(24, 0, 0, 0);
        const retryAt = budget.retryAt ?? (budget.dailyLeft < needed ? +nextDay
          : budget.monthlyLeft < needed || budget.officialLeft < needed && !budget.monthly.held ? Date.parse(usage.resetsAt) : undefined);
        throw new TwitterError("quota", retryAt);
      }
      started = plan;
      let result: CollectionResult;
      if (provider.name === "weir") {
        await saveTwitterState(sql, PLAN, plan);
        result = await weirPage(provider, plan, now, usage);
        if (result.status === "invalid-response") { recorded = true; throw new TwitterError("invalid-response"); }
      } else {
        const job: BrightJob = { plan, part: "discover", cap: plan.members.length * limit, perAccount: limit };
        await saveTwitterState(sql, BRIGHT, job);
        result = await brightStep(provider, job, now, usage);
      }
      await saveTwitterState(sql, circuitKey(name), null);
      await routeResult(name, result.status);
      return result;
    } catch (error) {
      const problem = failure(error);
      if (started && !recorded && !shutdownSignal.signal.aborted) await recordBatchFailure(sql, started, name, now, problem.kind);
      const stopped = await stop(name, problem);
      note(name, problem.kind, stopped.until);
      if (started && name === "weir") {
        const interrupted = await twitterState<Plan>(PLAN);
        if (interrupted?.id === started.id && !(interrupted.page > 0 && problem.kind === "quota")) {
          const state = await receiptState(twitterReceipt("weir", interrupted.id, String(interrupted.page)));
          if (state !== "received") await saveTwitterState(sql, PLAN, null);
        }
      }
      if (started && name === "brightdata") {
        const pending = await twitterState<BrightJob>(BRIGHT);
        if (pending && error instanceof ReceiptUnknownError) await saveTwitterState(sql, BRIGHT, { ...pending, blocked: true });
        else if (pending && !pending.snapshot) {
          const state = await receiptState(twitterReceipt("brightdata", pending.plan.id, pending.part));
          if (state !== "received") await saveTwitterState(sql, BRIGHT, null);
        }
      }
    }
  }
  if (!errors.length && retryAt) return { status: "pending", retryAt: new Date(retryAt).toISOString() };
  await routeResult(null, "unavailable");
  return { status: "unavailable", errors, ...(retryAt ? { retryAt: new Date(retryAt).toISOString() } : {}) };
}

export async function collectTwitter(sourceId?: string): Promise<CollectionResult> {
  if (!twitterEnabled()) return { status: "disabled" };
  return await locked(() => runCollection(sourceId)) ?? { status: "busy" };
}

export async function twitterStatus(db: Db = sql) {
  const router = await twitterState<Router>(ROUTER, db);
  const pending = await twitterState<BrightJob>(BRIGHT, db);
  const options = twitterConfig();
  const providers = await Promise.all(TWITTER_PROVIDERS.map(async name => {
    const cfg = providerConfig(name);
    const quota = await twitterBudget(name, undefined, db);
    const circuit = await twitterState<Circuit>(circuitKey(name), db);
    return { name, configuration: cfg.reason ?? (!options.priority.includes(name) ? "omitted" : null), modelAllowed: cfg.modelAllowed,
      circuit, quota, usageSource: quota.official ? "official" : "unknown" };
  }));
  return { enabled: twitterEnabled(), router, snapshot: pending ? { status: pending.blocked ? "acknowledgement-unknown" : pending.snapshot ? "running" : "waiting",
    id: pending.snapshot ?? null, nextPoll: pending.nextPoll ?? null } : null, providers };
}

export async function recoverTwitterSnapshot(resolution: string) {
  return locked(async () => {
    const job = await twitterState<BrightJob>(BRIGHT);
    if (!job?.blocked) throw new Error("No Bright Data submission awaiting reconciliation");
    const req = twitterReceipt("brightdata", job.plan.id, job.part);
    const [receipt] = await sql<{ id: number }[]>`SELECT id FROM receipts WHERE logical_key = ${logicalKeyFor(req)}`;
    if (!receipt) throw new Error("Missing Bright Data receipt");
    if (resolution === "confirmed-no-active-job") {
      await sql.begin(async tx => {
        await settleTwitterFailure(tx, "brightdata", receipt.id);
        await completeReceipt(tx, receipt.id, "payload");
        await saveTwitterState(tx, BRIGHT, null);
      });
    } else {
      if (!isSnapshotId(resolution) || !twitterEnabled() || providerConfig("brightdata").reason) throw new Error("Provide an eligible Bright Data configuration and a valid snapshot ID");
      await brightDataProvider(providerConfig("brightdata")).poll(resolution);
      await saveTwitterState(sql, BRIGHT, { ...job, blocked: false, snapshot: resolution, receiptId: receipt.id, nextPoll: Date.now() });
    }
    await saveTwitterState(sql, circuitKey("brightdata"), null);
    return { status: "reconciled" };
  });
}
