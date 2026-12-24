import { z } from "zod";
import { ENGLISH, needsEnglish } from "@aihot/contracts/english";
import { modelCallsEnabled } from "../config.ts";
import { sql } from "../db.ts";
import { sha256 } from "../lib/ids.ts";
import { shutdownSignal } from "../lib/shutdown.ts";
import { chatTranslation, type ChatJsonResult } from "../providers/llm.ts";
import { cloudflareTranslationEnabled, countTranslationCacheHits } from "../providers/cloudflare.ts";
import { completeReceipt, failedReceiptId, failureKind, stopsBatchRun } from "../providers/receipts.ts";
import { saveChineseCopy, type EditorialCopy, type ReaderCopy } from "../publication/reader-copy.ts";
import { modelRoute } from "./models.ts";
import { promptText, promptVersion } from "./prompts.ts";
import { shieldModelSizes, translateSegments, translationAnswers, translationNumbers, translationText } from "./translation-cache.ts";
import { notifyPublicCache } from "../lib/cache-notify.ts";
import { saveLocalizedFactTitle, saveLocalizedStory } from "../events/copy.ts";
import { saveLocalizedPeriod } from "../reports/correct.ts";

const SYSTEM = promptText("translate-copy-zh");
const VERSION = promptVersion("translate-copy-zh");
const MAX_FAILURES = 3;

const translation = z.string().trim().min(1).max(4000);
const Copy = z.object({ title: translation, summary: translation.nullable(), reason: translation.nullable() });
const Output = z.object({ copies: z.array(Copy.extend({ id: z.string() }).catch({ id: "", title: "", summary: null, reason: null })) });

type Pending = EditorialCopy & { id: string; revision: number; state: ReaderCopy };
const FIELDS = ["title", "summary", "reason"] as const;
const MONTHS = "January|February|March|April|May|June|July|August|September|October|November|December".split("|");
const MONTH_NUMBER = new Map(MONTHS.flatMap((month, i) => [[month, i + 1], [month.slice(0, 3), i + 1]] as const));
const NAMED_MONTH = [...MONTH_NUMBER.keys(), "Sept"].join("|");
const ABBREV_MONTH = [...MONTHS.filter(month => month !== "May").map(month => month.slice(0, 3)), "Sept"].join("|");
const NAMED_DATE = new RegExp(`\\b(${NAMED_MONTH})\\.?\\s+(\\d{1,2})(?:st|nd|rd|th)?,?\\s+(\\d{4})\\b`, "g");
const DAY_FIRST_DATE = new RegExp(`\\b(\\d{1,2})(?:st|nd|rd|th)?\\s+(${NAMED_MONTH})\\.?\\s+(\\d{4})\\b`, "g");
const MONTH_ONLY = new RegExp(`\\b(${MONTHS.filter(month => month !== "May").join("|")})\\b|\\b(?:in|since|by|from|until|after|before) (May)\\b|\\b(May)(?=\\s+\\d)|\\b(${ABBREV_MONTH})\\.?(?=\\s+\\d{1,2}\\b)`, "g");
const ZH_MONTH_NUMBER: Record<string, number> = {
  一: 1, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9, 十: 10, 十一: 11, 十二: 12,
};
const ZH_QUARTER: Record<string, number> = { 一: 1, 二: 2, 三: 3, 四: 4 };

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

/** Localize the generated event and briefing copy in one segment batch. */
export async function translateChineseEditorial() {
  if (!ENGLISH || !modelCallsEnabled() || shutdownSignal.signal.aborted || await freshAnalysisPending()) return { stored: 0 };
  type Story = { id: number; title: string; digest: string | null; summary: string | null };
  type Fact = { id: number; title: string };
  type Issue = { id: number; revision: number; overview: string | null; sections: { key: string; summary: string | null }[] };
  const [stories, facts, reports] = await Promise.all([
    sql<Story[]>`SELECT id, title, digest, summary FROM stories
      WHERE merged_into IS NULL AND (zh_copy IS NULL OR zh_copy->'source' IS DISTINCT FROM
        jsonb_build_object('title', title, 'digest', digest, 'summary', summary))
        AND (coalesce(digest, title) !~ '[一-鿿]' OR coalesce(summary, '') ~ '[A-Za-z]{4}')
      ORDER BY updated_at DESC LIMIT 3`,
    sql<Fact[]>`SELECT id, title FROM facts WHERE title_zh IS NULL AND title ~ '[A-Za-z]{3}' AND title !~ '[一-鿿]'
      ORDER BY updated_at DESC LIMIT 5`,
    sql<Issue[]>`SELECT id, revision, content->>'overview' AS overview, coalesce(content->'themes','[]'::jsonb) AS sections
      FROM reports WHERE kind IN ('weekly','monthly') AND content->>'editorialLocale' = 'en' AND zh_copy IS NULL
      ORDER BY generated_at DESC LIMIT 1`,
  ]);
  const texts = new Set<string>();
  const include = (text: string | null) => {
    if (text?.trim() && !needsEnglish(text)) texts.add(text);
  };
  for (const story of stories) for (const field of ["title", "digest", "summary"] as const) include(story[field]);
  for (const fact of facts) include(fact.title);
  for (const report of reports) {
    include(report.overview);
    for (const section of report.sections) include(section.summary);
  }
  if (!texts.size) return { stored: 0 };
  const parts = [...texts].slice(0, 20);
  const result = await translateSegments({
    model: (await modelRoute("translateCopy")).model, purpose: "translate_copy_zh",
    subject: `editorial-copy:${sha256(JSON.stringify(parts))}`, sourceLanguage: "en", targetLanguage: "zh-CN", parts,
    valid: () => true,
  });
  const translated = new Map(parts.map((part, i) => [part, result.translated[i] ?? null]));
  const localize = (value: string | null) => value && !needsEnglish(value) ? translated.get(value) ?? null : value;
  const missing = (text: string | null) => !!text && !needsEnglish(text) && !localize(text);
  let stored = 0;
  await sql.begin(async tx => {
    for (const story of stories) {
      const { id, ...source } = story;
      if (Object.values(source).some(missing)) continue;
      const copy = { source, title: localize(source.title), digest: localize(source.digest), summary: localize(source.summary) };
      stored += await saveLocalizedStory(tx, id, copy);
    }
    for (const { id, title } of facts) {
      const local = localize(title);
      if (!local) continue;
      stored += await saveLocalizedFactTitle(tx, id, title, local);
    }
    for (const { id, revision, overview, sections } of reports) {
      if (missing(overview) || sections.some(section => missing(section.summary))) continue;
      const copy = { overview: localize(overview), sections: Object.fromEntries(sections.map(s => [s.key, localize(s.summary)])) };
      stored += await saveLocalizedPeriod(tx, id, revision, copy);
    }
    if (stored) await notifyPublicCache("chinese", tx);
    for (const receipt of new Set(result.receiptIds)) await completeReceipt(tx, receipt);
  });
  return { stored };
}

export async function translateChineseCopy(period: "current" | "history" = "current") {
  if (!ENGLISH || !modelCallsEnabled() || shutdownSignal.signal.aborted) {
    return { stored: 0, attempted: 0, deferred: true };
  }
  const protectedRoute = cloudflareTranslationEnabled();
  const analysisPending = await freshAnalysisPending();
  if (analysisPending && !protectedRoute) return { stored: 0, attempted: 0, deferred: true };
  const pending = await sql<Pending[]>`
    SELECT p.article_id AS id, p.revision, p.reader_copy AS state, p.title, p.summary, p.reason
    FROM publications p
    WHERE p.reader_copy IS NOT NULL AND p.eligible AND p.visibility = 'public'
      AND NOT (p.reader_copy ? 'zh') AND NOT (p.reader_copy ? 'pending')
      AND (coalesce((p.reader_copy->>'failures')::int, 0) < ${MAX_FAILURES}
        OR (${protectedRoute} AND p.reader_copy->>'retryPromptVersion' IS DISTINCT FROM ${VERSION}))
      AND (p.reader_copy->>'retryAfter' IS NULL OR (p.reader_copy->>'retryAfter')::timestamptz <= now())
      AND NOT EXISTS (SELECT 1 FROM receipts r WHERE r.id = (p.reader_copy->>'heldBy')::bigint AND r.status IN ('pending', 'unknown'))
      AND ${period === "current"
        ? sql`NOT p.backfill AND p.discovered_at > now() - interval '3 days'`
        : sql`(p.backfill OR p.discovered_at <= now() - interval '3 days')`}
    ORDER BY p.selected DESC, p.timeline_at DESC, p.article_id DESC LIMIT 8`;
  if (!pending.length) return { stored: 0, attempted: 0, deferred: false };

  const work: Pending[] = [];
  const maxBatchChars = protectedRoute ? 5500 : 3000;
  let chars = 0;
  for (const row of pending) {
    const failures = attemptCount(row, protectedRoute);
    if (failures && work.length) break;
    const size = row.title.length + (row.summary?.length ?? 0) + (row.reason?.length ?? 0);
    if (work.length && chars + size > maxBatchChars) break;
    work.push(row);
    chars += size;
    if (failures) break;
  }
  const copies = work.map(({ id, title, summary, reason }) => ({ id, title, summary, reason }));
  const cacheKeys = new Map(copies.map(({ id, ...copy }) => [id, sha256(JSON.stringify([VERSION, "en", "zh-CN", copy]))]));
  const templates = new Map(copies.map(copy => [cacheKeys.get(copy.id)!, copy]));
  const cached = new Map<string, EditorialCopy>();
  {
    const saved = await sql<{ cache_key: string; translated_text: string }[]>`
      SELECT cache_key, translated_text FROM translation_segment_cache WHERE cache_key = ANY(${[...templates.keys()]}::text[])`;
    for (const { cache_key, translated_text } of saved) {
      const source = templates.get(cache_key)!;
      let raw: unknown;
      try { raw = JSON.parse(translated_text); } catch { continue; }
      const answer = Copy.safeParse(raw);
      if (answer.success && validCopy(source, answer.data, true)) cached.set(cache_key, answer.data);
    }
  }
  const missing = [...templates].filter(([key]) => !cached.has(key)).map(([, copy]) => copy);
  if (protectedRoute) await countTranslationCacheHits(copies.length - missing.length);
  const shield = (text: string | null) => protectedRoute && text !== null ? shieldModelSizes(text) : undefined;
  const requested = new Map(missing.map(copy => [copy.id, { copy, fields: {
    title: shield(copy.title), summary: shield(copy.summary), reason: shield(copy.reason),
  } }]));
  const input = missing.map(copy => {
    const { fields } = requested.get(copy.id)!;
    return { id: copy.id, title: fields.title?.text ?? copy.title, summary: fields.summary?.text ?? copy.summary, reason: fields.reason?.text ?? copy.reason };
  });
  const answersOf = (data: z.infer<typeof Output>) => new Map([...translationAnswers(new Set(requested.keys()), data.copies, copy => copy.id)]
    .flatMap(([id, answer]) => {
      const { copy, fields } = requested.get(id)!;
      const restored = Object.fromEntries(FIELDS.map(field => [field,
        fields[field] && answer[field] !== null ? fields[field].restore(answer[field]) : answer[field],
      ]));
      const parsed = Copy.safeParse(restored);
      return parsed.success && validCopy(copy, parsed.data, protectedRoute) ? [[id, parsed.data] as const] : [];
    }));
  const subject = sha256(JSON.stringify(work.map(({ id, revision, state }) => [id, revision, state.inputRevision, state.failures ?? 0])));
  let response: ChatJsonResult<z.infer<typeof Output>> | undefined;
  let deferred = false;
  let held: number | null = null;
  let failed = false;
  try {
    if (missing.length) response = await chatTranslation({
      ...await modelRoute("translateCopy"), purpose: "translate_copy_zh", subject: `chinese:${subject}`,
      deferPaid: period === "history",
      promptVersion: VERSION, system: SYSTEM, user: JSON.stringify({ copies: input }), schema: Output,
      temperature: 0.2, maxTokens: Math.min(4096, chars * 2 + 400), timeoutMs: 90_000,
      ...(protectedRoute ? { batchSize: missing.length, countTranslations: (data: z.infer<typeof Output>) => answersOf(data).size } : {}),
    }, { allowFallback: !analysisPending });
  } catch (error) {
    if (shutdownSignal.signal.aborted) return { stored: 0, attempted: 0, deferred: true };
    deferred = stopsBatchRun(error);
    failed = !deferred;
    held = failureKind(error) === "unknown" ? failedReceiptId(error) : null;
  }

  const answers = response ? answersOf(response.data) : new Map<string, EditorialCopy>();
  return sql.begin(async (tx) => {
    let stored = 0;
    const translated = new Map<string, EditorialCopy>();
    for (const [id, { title, summary, reason }] of answers) translated.set(cacheKeys.get(id)!, { title, summary, reason });
    for (const row of work) {
      const key = cacheKeys.get(row.id)!;
      const copy = cached.get(key) ?? translated.get(key) ?? answers.get(row.id);
      if (!copy && deferred) continue;
      const state = copy
        ? { inputRevision: row.state.inputRevision, zh: { title: copy.title, summary: copy.summary, reason: copy.reason } }
        : retry(row, protectedRoute, failed ? held : null);
      const updated = await saveChineseCopy(tx, row, state);
      if (updated && copy) stored++;
    }
    if (translated.size) await tx`INSERT INTO translation_segment_cache ${tx([...translated].map(([cache_key, copy]) => ({ cache_key, translated_text: JSON.stringify(copy) })), "cache_key", "translated_text")}
      ON CONFLICT (cache_key) DO UPDATE SET translated_text = EXCLUDED.translated_text, created_at = now()`;
    if (response) await completeReceipt(tx, response.receiptId);
    return { stored, attempted: deferred ? stored : work.length, deferred };
  });
}

function validCopy(source: EditorialCopy, copy: EditorialCopy, protectedRoute: boolean) {
  return FIELDS.every(field => localizedField(source[field], copy[field], protectedRoute)
    && (!protectedRoute || source[field] === null || translationText(copy[field], source[field])));
}

function localizedField(english: string | null, chinese: string | null, protectedRoute: boolean): boolean {
  if (english === null || chinese === null) return english === chinese;
  const numbers = protectedRoute ? copyNumbers : (text: string) => (text.match(/\d+(?:[.,]\d+)*/g) ?? []).sort().join(" ");
  return numbers(english) === numbers(chinese) && (needsEnglish(chinese) || (/^[\p{Lu}\d ._+/-]+$/u.test(english) && chinese === english));
}

/** Treat complete calendar dates as a unit and allow Chinese numeric/character month names. */
function copyNumbers(text: string) {
  const dates: string[] = [];
  const monthNumber = (name: string) => MONTH_NUMBER.get(name === "Sept" ? "Sep" : name)!;
  const date = (year: string, month: string | number, day: string) => {
    dates.push(`${year}-${Number(month)}-${Number(day)}`);
    return " ";
  };
  const rest = text
    .replace(/[\u00a0\u202f]/g, " ")
    .replace(NAMED_DATE, (_match, month: string, day: string, year: string) => date(year, monthNumber(month), day))
    .replace(DAY_FIRST_DATE, (_match, day: string, month: string, year: string) => date(year, monthNumber(month), day))
    .replace(/(?<![\d.])(\d{4})-(\d{2})-(\d{2})(?!\d)/g, (_match, year: string, month: string, day: string) => date(year, month, day))
    .replace(/(?<![\d.])(\d{4})\s*年\s*(\d{1,2})\s*月\s*(\d{1,2})\s*[日号]/g, (_match, year: string, month: string, day: string) => date(year, month, day))
    .replace(MONTH_ONLY, (_match, name: string | undefined, afterPreposition: string | undefined, beforeDay: string | undefined, abbrev: string | undefined) =>
      ` ${monthNumber((name ?? afterPreposition ?? beforeDay ?? abbrev)!)} `)
    .replace(/(?<![\d一二三四五六七八九十百千万亿])(十二|十一|十|[一二三四五六七八九])月/g, (_match, month: string) => ` ${ZH_MONTH_NUMBER[month]!} `)
    .replace(/第([一二三四])季度/g, (_match, q: string) => ` Q${ZH_QUARTER[q]!} `)
    .replace(/一百万/g, " 1000000 ")
    .replace(/前十/g, " 前 10 ")
    .replace(/十周年/g, " 10 周年 ")
    .replace(/三维/g, " 3 维 ")
    .replace(/每千/g, " 每 1000 ");
  // Short editorial copy often writes "15 points" in English and "15 个百分点" in Chinese; keep "%" distinct.
  return `${dates.sort().join(" ")}|${translationNumbers(rest).replace(/(?<=e-?\d+)pp\b/g, "")}`;
}

function attemptCount(row: Pending, protectedRoute: boolean) {
  return protectedRoute && row.state.retryPromptVersion !== VERSION ? 0 : row.state.failures ?? 0;
}

function retry(row: Pending, protectedRoute: boolean, heldBy: number | null = null): ReaderCopy {
  return {
    inputRevision: row.state.inputRevision,
    failures: heldBy ? MAX_FAILURES - 1 : attemptCount(row, protectedRoute) + 1,
    ...(protectedRoute ? { retryPromptVersion: VERSION } : {}),
    retryAfter: new Date(Date.now() + 5 * 60_000).toISOString(),
    ...(heldBy ? { heldBy } : {}),
  };
}
