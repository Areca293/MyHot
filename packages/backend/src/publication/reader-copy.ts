import { ENGLISH, HAN } from "@aihot/contracts/english";
import type { Locale } from "@aihot/contracts/i18n";
import { sql, type Tx } from "../db.ts";
import { cacheNotifyEpoch, isCacheNotifyConnected, matchesCacheScope, notifyPublicCache, registerLocalCacheInvalidator } from "../lib/cache-notify.ts";
import { sha256 } from "../lib/ids.ts";

export interface EditorialCopy {
  title: string;
  summary: string | null;
  reason: string | null;
}

export interface ReaderCopy {
  inputRevision: number;
  pending?: true;
  legacy?: true;
  zh?: EditorialCopy;
  failures?: number;
  retryPromptVersion?: string;
  retryAfter?: string;
  heldBy?: number;
}

/** Legacy translations that used an original title lose that evidence when the original is withheld. */
export const originalShown = (alias: string) => sql`(${sql(alias)}.visibility <> 'withdrawn' AND NOT ${sql(alias)}.suppress_original)`;
export const usableCopy = sql`(c.original_of IS NULL OR EXISTS (SELECT 1 FROM publications w WHERE w.article_id = c.original_of AND ${originalShown("w")} OFFSET 0))`;

function englishText(text: ReturnType<typeof sql>) {
  return sql`(coalesce(${text}, '') !~ ${HAN} OR EXISTS (
    SELECT 1 FROM english_copy c
    WHERE c.zh_hash = encode(sha256(convert_to(${text}, 'UTF8')), 'hex')
      AND c.en IS NOT NULL AND btrim(c.en) <> '' AND c.en !~ ${HAN} AND ${usableCopy}))`;
}

let readyIndex = false;

/** The index is deployed only after all writers have upgraded and the backfill has finished. */
export async function detectReaderReadyIndex() {
  const [index] = await sql`SELECT 1 FROM pg_index WHERE indexrelid = to_regclass('publications_pool_timeline_ready_idx')
    AND indrelid = 'publications'::regclass AND indisvalid`;
  if (index) {
    const [missing] = await sql`SELECT 1 FROM publications WHERE zh_ready IS NULL OR en_ready IS NULL LIMIT 1`;
    readyIndex = !missing;
  }
}

/** Apply to the same publication scope before counting or paginating. A null locale is the canonical projection. */
export function readerReady(locale?: Locale, alias = "p") {
  if (!ENGLISH || !locale) return sql`true`;
  const flag = locale === "zh" ? sql`${sql(alias)}.zh_ready` : sql`${sql(alias)}.en_ready`;
  // Old rows remain readable throughout the online backfill. COALESCE evaluates its
  // second argument only for an unmaterialized row.
  if (readyIndex) return flag;
  return sql`coalesce(${flag}, ${computeReady(locale, alias)})`;
}

function computeReady(locale: Locale, alias: string) {
  const p = sql(alias);
  const current = sql`coalesce(${p}.reader_copy->>'pending', 'false') <> 'true'`;
  if (locale === "zh") return sql`(${p}.reader_copy IS NULL OR ${p}.reader_copy ? 'legacy' OR (${current} AND ${p}.reader_copy ? 'zh'))`;
  return sql`(${current} AND btrim(${p}.title) <> ''
    AND ${englishText(sql`${p}.title`)} AND ${englishText(sql`${p}.summary`)} AND ${englishText(sql`CASE WHEN ${p}.visibility = 'public' AND ${p}.selected THEN ${p}.reason END`)})`;
}

/** Refresh after the source writes in the same transaction, including all users of shared translations. */
export async function refreshReaderReady(tx: Tx, ids: string[], texts: string[] = []) {
  if (!ids.length && !texts.length) return;
  const affected = texts.length ? sql`OR p.title = ANY(${texts}::text[]) OR p.summary = ANY(${texts}::text[])
    OR p.reason = ANY(${texts}::text[])` : sql``;
  await tx`UPDATE publications p SET zh_ready = ${computeReady("zh", "p")}, en_ready = ${computeReady("en", "p")}
    WHERE p.article_id = ANY(${ids}::text[]) ${affected}`;
}

export async function backfillReaderReady(after: string, batchSize = 200) {
  return sql.begin(async tx => {
    const rows = await tx<{ article_id: string }[]>`SELECT article_id FROM publications
      WHERE article_id > ${after} AND (zh_ready IS NULL OR en_ready IS NULL) ORDER BY article_id LIMIT ${batchSize} FOR UPDATE SKIP LOCKED`;
    await refreshReaderReady(tx, rows.map(row => row.article_id));
    return { count: rows.length, last: rows.at(-1)?.article_id };
  });
}

export interface ReaderVersion extends EditorialCopy {
  id: string;
}

export async function chineseVersions(ids: readonly (string | null | undefined)[]) {
  const keys = [...new Set(ids.filter((id): id is string => !!id))];
  if (!ENGLISH || keys.length === 0) return new Map<string, { original: EditorialCopy; copy: EditorialCopy | null }>();
  const rows = await sql<(ReaderVersion & { copy: EditorialCopy | null })[]>`
    SELECT p.article_id AS id, p.title, p.summary, p.reason,
           CASE WHEN ${readerReady("zh")} THEN p.reader_copy->'zh' END AS copy
    FROM publications p
    WHERE p.article_id = ANY(${keys}::text[]) AND p.reader_copy IS NOT NULL AND NOT (p.reader_copy ? 'legacy') AND p.visibility <> 'withdrawn'`;
  return new Map(rows.map(({ id, copy, ...original }) => [id, { original, copy }]));
}

function currentChineseItem<T extends ReaderVersion>(item: T, versions: Awaited<ReturnType<typeof chineseVersions>>): T | null {
  const version = versions.get(item.id);
  if (!version) return item;
  if (!version.copy || version.original.title !== item.title || version.original.summary !== item.summary) return null;
  return { ...item, title: version.copy.title, summary: version.copy.summary, reason: item.reason ? version.copy.reason : null };
}

export async function inChineseItems<T extends ReaderVersion>(items: readonly T[]): Promise<T[]> {
  const versions = await chineseVersions(items.map((item) => item.id));
  return items.flatMap((item) => {
    const localized = currentChineseItem(item, versions);
    return localized ? [localized] : [];
  });
}

/** Read the lead and its developments from the same publication snapshot. */
export async function inChineseRows<R extends { item: ReaderVersion; developments?: Array<{ id: string; title: string }> }>(rows: readonly R[]): Promise<R[]> {
  const versions = await chineseVersions(rows.flatMap(({ item, developments }) => [item.id, ...(developments ?? []).map(({ id }) => id)]));
  return rows.flatMap((row) => {
    const item = currentChineseItem(row.item, versions);
    if (!item) return [];
    const developments = row.developments?.flatMap((entry) => {
      const version = versions.get(entry.id);
      if (!version) return [entry];
      return version.copy && version.original.title === entry.title ? [{ ...entry, title: version.copy.title }] : [];
    });
    return [{ ...row, item, ...(developments ? { developments } : {}) }];
  });
}

export async function itemLanguages(id: string) {
  const [row] = await sql<{ en: boolean; zh: boolean }[]>`
    SELECT ${readerReady("en")} AS en, ${readerReady("zh")} AS zh
    FROM publications p WHERE p.article_id = ${id} AND p.visibility <> 'withdrawn'`;
  return row ?? { en: false, zh: false };
}

export const copyKey = (zh: string) => sha256(zh);

let translations = new Map<string, { at: number; en: string | null; original: boolean }>();
registerLocalCacheInvalidator(scope => {
  if (scope === "english") {
    for (const [hash, entry] of translations) if (!entry.en || entry.original) translations.delete(hash);
  } else if (matchesCacheScope(scope, [])) translations = new Map();
  else if (scope === "lists") {
    for (const [hash, entry] of translations) if (!entry.en || entry.original) translations.delete(hash);
  }
});

/** The English of these texts, where the worker has it. */
export async function englishOf(texts: Iterable<string>): Promise<Map<string, string>> {
  const result = new Map<string, string>();
  const missing = new Map<string, string>();
  const store = isCacheNotifyConnected() ? translations : null;
  const epoch = cacheNotifyEpoch();
  const now = Date.now();
  for (const zh of new Set(texts)) {
    const hash = copyKey(zh);
    const entry = store?.get(hash);
    if (store && entry && now - entry.at < 60_000) {
      store.delete(hash);
      store.set(hash, entry);
      if (entry.en !== null) result.set(zh, entry.en);
    } else missing.set(hash, zh);
  }
  if (!missing.size) return result;
  const rows = await sql<{ zh_hash: string; en: string; original_of: string | null }[]>`
    SELECT c.zh_hash, c.en, c.original_of FROM english_copy c WHERE c.zh_hash = ANY(${[...missing.keys()]}::text[]) AND c.en IS NOT NULL AND btrim(c.en) <> '' AND c.en !~ ${HAN} AND ${usableCopy}`;
  const found = new Map(rows.map(r => [r.zh_hash, r]));
  const canStore = store === translations && epoch === cacheNotifyEpoch() && isCacheNotifyConnected();
  for (const [hash, zh] of missing) {
    const en = found.get(hash)?.en ?? null;
    if (en !== null) result.set(zh, en);
    if (store && canStore) {
      store.delete(hash);
      store.set(hash, { at: now, en, original: !!found.get(hash)?.original_of });
      if (store.size > 20_000) store.delete(store.keys().next().value!);
    }
  }
  return result;
}

/** Install a localized draft only if the publication still matches the worker's input. */
export async function saveChineseCopy(tx: Tx, article: { id: string; revision: number; state: ReaderCopy }, state: ReaderCopy): Promise<boolean> {
  const result = await tx`
    UPDATE publications SET reader_copy = ${tx.json(state as never)}, updated_at = CASE WHEN ${!!state.zh} THEN now() ELSE updated_at END
    WHERE article_id = ${article.id} AND revision = ${article.revision} AND reader_copy = ${tx.json(article.state as never)}
      AND eligible AND visibility = 'public'`;
  if (result.count) await refreshReaderReady(tx, [article.id]);
  if (result.count && state.zh) await notifyPublicCache(`content-wide:${article.id}`, tx);
  return result.count > 0;
}
