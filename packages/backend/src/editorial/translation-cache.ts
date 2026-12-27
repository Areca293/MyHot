import { z } from "zod";
import { inBatches, sql } from "../db.ts";
import { sha256 } from "../lib/ids.ts";
import { chatTranslation } from "../providers/llm.ts";
import { countTranslationCacheHits } from "../providers/cloudflare.ts";
import { promptText, promptVersion } from "./prompts.ts";

const SYSTEM = promptText("translate-segments");
const VERSION = promptVersion("translate-segments");
const Output = z.object({ translations: z.array(z.object({ id: z.number().int(), text: z.string() }).catch({ id: -1, text: "" })) });

/** Reject obvious reasoning leaks while preserving source code and markup intentionally being translated. */
export function translationText(text: string | null | undefined, source: string | null | undefined): text is string {
  if (!text?.trim() || source == null || text.length > source.length * 8 + 200) return false;
  if (/<\/?(?:think|thinking|analysis|reasoning)\b|<\|(?:analysis|reasoning|channel|start|end)\|>/i.test(text)) return false;
  if (/^\s*```/.test(text) && !/^\s*```/.test(source)) return false;
  const anchors = (s: string) => (s.match(/https?:\/\/[^\s<>"'`]+|`[^`\n]+`|(?<!\w)@[\w]+/g) ?? [])
    .map(anchor => anchor.replace(/[.,;:!?，。；：！？)）]+$/u, "")).sort().join("\n");
  return anchors(text) === anchors(source);
}

const SCALES: Record<string, number> = {
  k: 3, m: 6, mn: 6, b: 9, bn: 9, t: 12, million: 6, billion: 9, trillion: 12,
  千: 3, 万: 4, 百万: 6, 千万: 7, 亿: 8, 十亿: 9, 百亿: 10, 千亿: 11, 万亿: 12,
};
const MODEL_SIZE = /(?<![\w./])\d+(?:[.,]\d+)*[KMBT](?=[\s-]+(?:parameters?|tokens?)\b)/gi;
const MODEL_SIZE_MARKER = /⟪N(\d+)⟫/g;

/** Preserve abbreviated model sizes and contexts exactly, including their scale suffixes. */
export function shieldModelSizes(text: string) {
  const sizes: string[] = [];
  // Source text that already uses this notation still goes through ordinary numeric validation.
  if (text.includes("⟪N")) return { text, restore: (answer: string) => answer };
  const shielded = text.replace(MODEL_SIZE, size => `⟪N${sizes.push(size) - 1}⟫`);
  return { text: shielded, restore: (answer: string) => {
    const seen = new Set<number>();
    let intact = true;
    const restored = answer.replace(MODEL_SIZE_MARKER, (_marker, index: string) => {
      const id = Number(index);
      if (seen.has(id) || sizes[id] === undefined || index !== String(id)) intact = false;
      seen.add(id);
      return sizes[id] ?? "";
    });
    return intact && seen.size === sizes.length && !restored.includes("⟪N") ? restored : null;
  } };
}

/** Compare quantities without float rounding or mistaking a change of notation for a change in value. */
export function translationNumbers(text: string) {
  const values = /(百分之\s*)?((?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?)(?:(?:\s+|-(?=(?:million|billion|trillion)\b))?(million\b|billion\b|trillion\b|mn\b|bn\b|[kmbt]\b|万亿|千亿|百亿|十亿|千万|百万|亿|万|千|percentage points?\b|个百分点|百分点|percent\b|per\s+cent\b|%))?/gi;
  const quantities = Array.from(text.matchAll(values), ([, percentPrefix, amount, unit = ""]) => {
    const [digits, fraction = ""] = amount!.replaceAll(",", "").split(".");
    const scale = SCALES[unit.toLowerCase()] ?? 0;
    const notation = /^(?:percentage points?|个百分点|百分点)$/i.test(unit) ? "pp"
      : percentPrefix || /^(?:percent|per\s+cent|%)$/i.test(unit) ? "%" : "";
    const mantissa = `${digits}${fraction}`.replace(/^0+(?=\d)/, "");
    if (/^0+$/.test(mantissa)) return `0${notation}`;
    const significant = mantissa.replace(/0+$/, "");
    return `${significant}e${scale - fraction.length + mantissa.length - significant.length}${notation}`;
  });
  const currencies: Record<string, string> = { "$": "USD", "US$": "USD", 美元: "USD", "€": "EUR", 欧元: "EUR", "£": "GBP", 英镑: "GBP", "CA$": "CAD", 加元: "CAD", "A$": "AUD", 澳元: "AUD",
    "HK$": "HKD", 港元: "HKD", 港币: "HKD", "S$": "SGD", 新加坡元: "SGD", "NZ$": "NZD", 新西兰元: "NZD", "NT$": "TWD", 新台币: "TWD" };
  const foundCurrencies = new Set<string>();
  for (const [currency] of text.matchAll(/(?:US|CA|A|HK|S|NZ|NT)?\$|€|£|美元|欧元|英镑|加元|澳元|港元|港币|新加坡元|新西兰元|新台币|\b(?:USD|EUR|GBP|CAD|AUD|HKD|SGD|NZD|TWD)\b/g)) {
    foundCurrencies.add(currencies[currency!] ?? currency!);
  }
  if (/\beuros?\b/i.test(text)) foundCurrencies.add("EUR");
  const dollars: Record<string, string> = { canadian: "CAD", australian: "AUD", "hong kong": "HKD", singapore: "SGD", "new zealand": "NZD", taiwan: "TWD" };
  for (const [, region] of text.matchAll(/\b(?:(U\.S\.|US|American|Canadian|Australian|Hong Kong|Singapore|New Zealand|Taiwan)[\s-]+)?dollars?\b/gi)) {
    foundCurrencies.add(dollars[region?.toLowerCase() ?? ""] ?? "USD");
  }
  quantities.push(...foundCurrencies);
  return quantities.sort().join(" ");
}

const MONTHS = "January|February|March|April|May|June|July|August|September|October|November|December".split("|");
const MONTH_NUMBER = new Map(MONTHS.flatMap((month, i) => [[month, i + 1], [month.slice(0, 3), i + 1]] as const));
const NAMED_MONTH = [...MONTH_NUMBER.keys(), "Sept"].join("|");
const ABBREV_MONTH = [...MONTHS.filter(month => month !== "May").map(month => month.slice(0, 3)), "Sept"].join("|");
const NAMED_DATE = new RegExp(`\\b(${NAMED_MONTH})\\.?\\s+(\\d{1,2})(?:st|nd|rd|th)?\\b(?:,?\\s+(\\d{4})\\b)?`, "g");
const DAY_FIRST_DATE = new RegExp(`\\b(\\d{1,2})(?:st|nd|rd|th)?\\s+(${NAMED_MONTH})\\b\\.?(?:\\s+(\\d{4})\\b)?`, "g");
const MONTH_RANGE = new RegExp(`\\b(${NAMED_MONTH})\\.?\\s*[-–—]\\s*(${NAMED_MONTH})\\b\\.?`, "g");
const MONTH_ONLY = new RegExp(`\\b(${MONTHS.filter(month => month !== "May").join("|")})\\b|\\b(?:in|since|by|from|until|after|before) (May)\\b|\\b(May)(?=\\s+\\d)|\\b(${ABBREV_MONTH})\\.?(?=\\s+\\d{1,4}\\b)`, "g");
const ZH_MONTH_NUMBER: Record<string, number> = {
  一: 1, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9, 十: 10, 十一: 11, 十二: 12,
};
const ZH_QUARTER: Record<string, number> = { 一: 1, 二: 2, 三: 3, 四: 4 };

/** Keep dates and month ranges in order when comparing the quantities in bilingual editorial copy. */
export function editorialNumbers(text: string) {
  const dates: string[] = [];
  const monthNumber = (name: string) => MONTH_NUMBER.get(name === "Sept" ? "Sep" : name)!;
  const date = (year: string | undefined, month: string | number, day: string) => {
    dates.push(`${year ?? ""}-${Number(month)}-${Number(day)}`);
    return " ";
  };
  const rest = text
    .replace(/[\u00a0\u202f]/g, " ")
    .replace(NAMED_DATE, (_match, month: string, day: string, year: string | undefined) => date(year, monthNumber(month), day))
    .replace(DAY_FIRST_DATE, (_match, day: string, month: string, year: string | undefined) => date(year, monthNumber(month), day))
    .replace(/(?<![\d.])(\d{4})-(\d{2})-(\d{2})(?!\d)/g, (_match, year: string, month: string, day: string) => date(year, month, day))
    .replace(/(?<![\d.])(?:(\d{4})\s*年\s*)?(\d{1,2})\s*月\s*(\d{1,2})\s*[日号]/g, (_match, year: string | undefined, month: string, day: string) => date(year, month, day))
    .replace(MONTH_RANGE, (_match, from: string, to: string) => ` ${monthNumber(from)}–${monthNumber(to)}月 `)
    .replace(/(?<![\d.])(\d{1,2})\s*月?\s*[-–—至到]\s*(\d{1,2})\s*月/g, (_match, from: string, to: string) => {
      dates.push(`months:${Number(from)}-${Number(to)}`);
      return " ";
    })
    .replace(MONTH_ONLY, (_match, name: string | undefined, afterPreposition: string | undefined, beforeDay: string | undefined, abbrev: string | undefined) =>
      ` ${monthNumber((name ?? afterPreposition ?? beforeDay ?? abbrev)!)} `)
    .replace(/(?<![\d一二三四五六七八九十百千万亿])(十二|十一|十|[一二三四五六七八九])月/g, (_match, month: string) => ` ${ZH_MONTH_NUMBER[month]!} `)
    .replace(/第([一二三四])季度/g, (_match, q: string) => ` Q${ZH_QUARTER[q]!} `)
    .replace(/一百万/g, " 1000000 ")
    .replace(/前十/g, " 前 10 ")
    .replace(/十周年/g, " 10 周年 ")
    .replace(/三维/g, " 3 维 ")
    .replace(/每千/g, " 每 1000 ");
  return `${dates.sort().join(" ")}|${translationNumbers(rest)}`;
}

/** Duplicate and unknown IDs cannot overwrite a valid result. The caller retries only missing IDs. */
export function translationAnswers<K, V>(ids: ReadonlySet<K>, rows: V[], key: (value: V) => K) {
  const answers = new Map<K, V>();
  const seen = new Set<K>();
  for (const row of rows) {
    const id = key(row);
    if (!ids.has(id)) continue;
    if (seen.has(id)) answers.delete(id);
    else answers.set(id, row);
    seen.add(id);
  }
  return answers;
}

export async function pruneTranslationCache(before: Date) {
  await sql`DELETE FROM settings WHERE key LIKE 'model.translation.cache_hits.%' AND updated_at < ${before}`;
  return inBatches(1000, limit => sql`DELETE FROM translation_segment_cache WHERE cache_key IN (
    SELECT cache_key FROM translation_segment_cache WHERE created_at < ${before} LIMIT ${limit})`);
}

export async function translateSegments(opts: {
  model: string; purpose: "translate_body" | "translate_quoted" | "translate_copy_zh"; subject: string; attemptTag?: string;
  sourceLanguage: string | null; targetLanguage: string; parts: string[]; valid: (text: string, index: number) => boolean;
}) {
  const language = opts.sourceLanguage?.trim().toLowerCase().replaceAll("_", "-") || "auto";
  const sourceLanguage = /^[a-z]{2,3}(?:-[a-z0-9]{2,8})*$/.test(language) ? language : "auto";
  const keys = opts.parts.map(text => sha256(JSON.stringify([VERSION, sourceLanguage, opts.targetLanguage, text])));
  const uniques = new Map(keys.map((key, index) => [key, index]));
  const saved = await sql<{ cache_key: string; translated_text: string }[]>`
    SELECT cache_key, translated_text FROM translation_segment_cache WHERE cache_key = ANY(${[...uniques.keys()]}::text[])`;
  const numbers = opts.purpose === "translate_copy_zh" ? editorialNumbers : translationNumbers;
  const valid = (text: string, index: number) => translationText(text, opts.parts[index])
    && numbers(text) === numbers(opts.parts[index]!) && opts.valid(text, index);
  const results = new Map(saved.filter(r => valid(r.translated_text, uniques.get(r.cache_key)!)).map(r => [r.cache_key, r.translated_text]));
  const missing = [...uniques].filter(([key]) => !results.has(key));
  await countTranslationCacheHits(keys.length - missing.length);
  if (!missing.length) return { translated: keys.map(key => results.get(key)!), receiptIds: [] };
  const protectedParts = missing.map(([, index]) => shieldModelSizes(opts.parts[index]!));
  const segments = protectedParts.map(({ text }, id) => ({ id, text }));
  const ids = new Set(segments.map(segment => segment.id));
  const accepted = (data: z.infer<typeof Output>) => [...translationAnswers(ids, data.translations, answer => answer.id)]
    .flatMap(([id, answer]) => {
      const text = protectedParts[id]!.restore(answer.text);
      const [cache_key, index] = missing[id]!;
      return text && valid(text, index) ? [{ cache_key, translated_text: text.trim() }] : [];
    });
  const chars = segments.reduce((n, row) => n + row.text.length, 0);
  const res = await chatTranslation({
    model: opts.model, purpose: opts.purpose, subject: opts.subject, promptVersion: VERSION, system: SYSTEM,
    deferPaid: !opts.attemptTag && opts.purpose !== "translate_copy_zh",
    user: JSON.stringify({ sourceLanguage, targetLanguage: opts.targetLanguage, segments }), schema: Output,
    maxTokens: Math.min(8000, Math.ceil(chars * 1.2) + 400), temperature: 0.2, attemptTag: opts.attemptTag,
    batchSize: segments.length, countTranslations: data => accepted(data).length,
  });
  const translated = accepted(res.data);
  if (translated.length) await sql`INSERT INTO translation_segment_cache ${sql(translated, "cache_key", "translated_text")}
    ON CONFLICT (cache_key) DO UPDATE SET translated_text = EXCLUDED.translated_text, created_at = now()`;
  for (const row of translated) results.set(row.cache_key, row.translated_text);
  return { translated: keys.map(key => results.get(key) ?? null), receiptIds: [res.receiptId] };
}
