import { localizePath } from "@aihot/contracts/reader-pages";
// The English edition's answers (/api/site/en/…, only where the site has an English edition): the same answers
// as the Chinese ones, with each Chinese text the site wrote (titles, summaries, reasons, event digests, report
// paragraphs, source names) replaced by its English. The worker (editorial/english.ts) translates the Chinese
// readers see and stores it under that whole text (english_copy), so a page read never calls a model, and
// English never outlives the Chinese it says: an edited text is a new key. Until the worker has a text, the
// object it belongs to retains its original copy in the general overlay. The reader edition omits pending prose.
// Each answer's overlay runs twice: once to gather the texts it shows, once to put their English in. The worker
// gathers through the same overlays, so what it translates is what the pages show.
import type {
  ChangelogResponse, FeedItemSummary, GroupReportsResponse, HotCard, HotEntryView, HotResponse, ItemAvailability,
  PoolResponse, SearchSuggestions, SiteItemDetail, SiteStats, SourceRef, StoryDetail, StoryFollowupsResponse, StoryReportView, TimelineResponse,
  TopicGroup, TopicLink, TopicPage, TopicSummary, TopicsResponse,
} from "@aihot/contracts/site";
import { sourceInitial } from "@aihot/contracts/site";
import {
  REPORT_NAMES_EN, type ReportCitation, type ReportDetail, type ReportIndexResponse, type ReportKind, type ReportLatestPage, type ReportNavigationResponse,
} from "@aihot/contracts/reports";
import { ENGLISH, HAN, needsEnglish } from "@aihot/contracts/english";

export { HAN, needsEnglish };
import { sectionLabelIn, topicDefinition, topicName } from "@aihot/contracts/taxonomy";
import { TOPIC_GROUP_EN } from "@aihot/industry/english";
import { SITE, withSubject } from "@aihot/site";
import { sql } from "../db.ts";
import { cacheNotifyEpoch, isCacheNotifyConnected, matchesCacheScope, registerLocalCacheInvalidator } from "../lib/cache-notify.ts";
import { sha256 } from "../lib/ids.ts";
import { englishOriginals, englishStoryEvidence, type EnglishOriginal, type EnglishStoryEvidence } from "./english-original.ts";
import { stripTags } from "../lib/text.ts";
import { mentionsIn } from "./mentions.ts";
import type { V1ItemPayload } from "./items.ts";
import { siteUrl } from "./links.ts";
import { COMPOSED_OVERVIEW, SECTION_KEY, type ComposedOverview, type dailyWithNotes, type FeedIssue, type V1DailyResponse, type V1PeriodResponse, type v1Dailies, type v1Periods } from "./reports.ts";
import { publicSourceName } from "./rules.ts";
import { cardText, type v1HotTopics, type v1Story } from "./stories.ts";
import { monogramOf } from "./topics.ts";

/** How a text is translated: a headline, running text, or a name (its established English name, else as written). */
export type CopyKind = "headline" | "text" | "name";
/** A text of an object, how it is translated and, when it is not the object's own, the article it belongs to. */
type Part = readonly [CopyKind, string | null | undefined, (string | null | undefined)?];

/** What the worker needs about a text the pages show: how to translate it, and the article it belongs to (for its original title). */
export interface Wanted {
  kind: CopyKind;
  item: string | null;
}

export interface Copy {
  readonly reader?: boolean;
  original(id: string): EnglishOriginal | null;
  story(publicId: string): EnglishStoryEvidence | null;
  /** Link names only in the finished copy shown to readers. Gathering translation inputs needs no links. */
  mentions: typeof mentionsIn;
  /** One object's texts: all in English, or all as they are while any of them has no English yet. `item`: their article. */
  all<const T extends readonly Part[]>(parts: T, item?: string | null): { -readonly [K in keyof T]: T[K][1] };
  /** A text on its own, such as a linked title; a name without English stays as written. */
  one<S extends string | null | undefined>(kind: CopyKind, text: S, item?: string | null): S;
}


export const copyKey = (zh: string) => sha256(zh);

class Gather implements Copy {
  async mentions() { return []; }
  readonly wanted = new Map<string, Wanted>();
  readonly articles = new Set<string>();
  readonly stories = new Set<string>();
  readonly reader: boolean;
  private readonly originals?: ReadonlyMap<string, EnglishOriginal>;
  constructor(reader = false, originals?: ReadonlyMap<string, EnglishOriginal>) {
    this.reader = reader;
    this.originals = originals;
  }
  original(id: string): EnglishOriginal | null {
    this.articles.add(id);
    return this.originals ? this.originals.get(id) ?? null : { title: null };
  }
  story(publicId: string): EnglishStoryEvidence {
    this.stories.add(publicId);
    return { publicId, itemId: "", title: "", originalTitle: null };
  }
  private add(kind: CopyKind, text: string | null | undefined, item?: string | null) {
    if (!needsEnglish(text)) return;
    const known = this.wanted.get(text);
    if (!known) this.wanted.set(text, { kind, item: item ?? null });
    // The same words met again with their article: its original title lends them names (editorial/english.ts).
    else if (!known.item && item) known.item = item;
  }
  all<const T extends readonly Part[]>(parts: T, item?: string | null) {
    for (const [kind, text, own] of parts) this.add(kind, text, own ?? item);
    return parts.map((p) => p[1]) as { -readonly [K in keyof T]: T[K][1] };
  }
  one<S extends string | null | undefined>(kind: CopyKind, text: S, item?: string | null): S {
    this.add(kind, text, item);
    return text;
  }
}

class Apply implements Copy {
  mentions = mentionsIn;
  private readonly en: ReadonlyMap<string, string>;
  private readonly originals?: ReadonlyMap<string, EnglishOriginal>;
  private readonly stories?: ReadonlyMap<string, EnglishStoryEvidence>;
  constructor(en: ReadonlyMap<string, string>, originals?: ReadonlyMap<string, EnglishOriginal>, stories?: ReadonlyMap<string, EnglishStoryEvidence>) {
    this.en = en;
    this.originals = originals;
    this.stories = stories;
  }
  get reader() { return this.originals !== undefined; }
  original(id: string): EnglishOriginal | null {
    return this.originals?.get(id) ?? null;
  }
  story(publicId: string): EnglishStoryEvidence | null {
    return this.stories?.get(publicId) ?? null;
  }
  all<const T extends readonly Part[]>(parts: T) {
    const ready = parts.every(([, text]) => !needsEnglish(text) || this.en.has(text));
    return parts.map(([, text]) => (ready && needsEnglish(text) ? this.en.get(text) : text)) as { -readonly [K in keyof T]: T[K][1] };
  }
  one<S extends string | null | undefined>(kind: CopyKind, text: S): S {
    if (needsEnglish(text)) return (this.en.get(text) ?? text) as S;
    return (kind === "name" && text ? englishMarks(text) : text) as S;
  }
}

/** A name with nothing to translate, in English punctuation: "Example：News（RSS）" reads "Example: News (RSS)". */
const englishMarks = (name: string) =>
  name.replace(/\s*：\s*/g, ": ").replace(/\s*[，、]\s*/g, ", ").replace(/\s*（\s*/g, " (").replace(/\s*）/g, ")").trim();

export type Overlay<T> = (value: T, copy: Copy) => T | Promise<T>;

/** The Chinese texts an answer shows, with what the worker needs to translate them. */
export async function wantedIn<T>(value: T, overlay: Overlay<T>): Promise<Map<string, Wanted>> {
  const gather = new Gather();
  await overlay(value, gather);
  return gather.wanted;
}

/** A text an answer shows in Chinese, as the worker takes it. */
export interface WantedText extends Wanted {
  zh: string;
}

/** The same, as a list: what a module gives the worker (modules.ts `english`). */
export async function textsIn<T>(value: T, overlay: Overlay<T>): Promise<WantedText[]> {
  return [...(await wantedIn(value, overlay))].map(([zh, w]) => ({ zh, ...w }));
}

/**
 * The overlay of a module's answer that has none of its own: each object's strings with Han characters go together; a
 * string under a `names` key is a name; nothing under a `keep` key changes (data matched as written, like search aliases).
 * A short line without sentence punctuation reads as a headline (labels, titles), anything longer as running text.
 */
export function everyText<T>(opts: { keep?: readonly string[]; names?: readonly string[] } = {}): (value: T, c: Copy) => T {
  const keep = new Set(opts.keep ?? []);
  const names = new Set(opts.names ?? []);
  const kindOf = (key: string, text: string): CopyKind => (names.has(key) ? "name" : text.length <= 40 && !/[。！？；]/.test(text) ? "headline" : "text");
  const walk = (value: unknown, c: Copy, key: string): unknown => {
    if (typeof value === "string") return c.one(kindOf(key, value), value);
    if (Array.isArray(value)) return value.map((v) => walk(v, c, key));
    if (!value || typeof value !== "object") return value;
    const entries = Object.entries(value);
    const own = entries.filter((e): e is [string, string] => !keep.has(e[0]) && needsEnglish(typeof e[1] === "string" ? e[1] : null));
    const shown = c.all(own.map(([k, v]) => [kindOf(k, v), v] as const));
    const english = new Map(own.map(([k], i) => [k, shown[i]]));
    return Object.fromEntries(entries.map(([k, v]) => [k, keep.has(k) ? v : english.has(k) ? english.get(k) : walk(v, c, k)]));
  };
  return (value, c) => walk(value, c, "") as T;
}

/** The entry kind is a filter value. The optional illustrated feature carries the site's own text. */
const featureCopy = everyText<unknown>();
export const changelog: Overlay<ChangelogResponse> = (data, c) => ({
  ...data,
  releases: data.releases.map(r => ({
    ...r,
    title: c.one("headline", r.title),
    body: r.body.map(line => line.startsWith("- ") ? "- " + c.one("text", line.slice(2)) : c.one("text", line)),
    ...(r.feature ? { feature: featureCopy(r.feature, c) } : {}),
  })).filter((r) => !c.reader || ![r.title, ...r.body, JSON.stringify(r.feature)].some(needsEnglish)),
});

/** Whether the publication `alias` may still show its original: not withdrawn, its original not withheld. */
export const originalShown = (alias: string) => sql`(${sql(alias)}.visibility <> 'withdrawn' AND NOT ${sql(alias)}.suppress_original)`;

/**
 * A row the worker wrote with an article's original title stands only while that original may be shown; the worker
 * sends an original title by the same rule (editorial/english.ts). Keep the lookup on its primary key:
 * a broad search otherwise hashes the whole publications table to check these few originals.
 */
export const usableCopy = sql`(c.original_of IS NULL OR EXISTS (SELECT 1 FROM publications w WHERE w.article_id = c.original_of AND ${originalShown("w")} OFFSET 0))`;

let translations = new Map<string, { at: number; en: string | null }>();
registerLocalCacheInvalidator(scope => {
  if (matchesCacheScope(scope, ["lists", "reports"])) translations = new Map();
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
  const rows = await sql<{ zh_hash: string; en: string }[]>`
    SELECT c.zh_hash, c.en FROM english_copy c WHERE c.zh_hash = ANY(${[...missing.keys()]}::text[]) AND c.en IS NOT NULL AND ${usableCopy}`;
  const found = new Map(rows.map(r => [r.zh_hash, r.en]));
  const canStore = store === translations && epoch === cacheNotifyEpoch() && isCacheNotifyConnected();
  for (const [hash, zh] of missing) {
    const en = found.get(hash) ?? null;
    if (en !== null) result.set(zh, en);
    if (store && canStore) {
      store.delete(hash);
      store.set(hash, { at: now, en });
      if (store.size > 20_000) store.delete(store.keys().next().value!);
    }
  }
  return result;
}

/** The answer in English. Only for sites with an English edition: the routes exist only there. */
export async function inEnglish<T>(value: T, overlay: Overlay<T>): Promise<T> {
  const wanted = await wantedIn(value, overlay);
  return overlay(value, new Apply(await englishOf(wanted.keys())));
}

/** Render the public reader edition using stored copy and original-language eligibility. */
export async function inReaderEnglish<T>(value: T, overlay: Overlay<T>): Promise<T> {
  const gather = new Gather(true);
  await overlay(value, gather);
  const stories = await englishStoryEvidence(gather.stories);
  for (const story of stories.values()) gather.one("headline", story.title, story.itemId);
  const [copy, originals] = await Promise.all([englishOf(gather.wanted.keys()), englishOriginals(gather.articles)]);
  return overlay(value, new Apply(copy, originals, stories));
}

export function englishText(text: string | null | undefined): string | null {
  return text?.trim() && !needsEnglish(text) ? text : null;
}

export function articleCopy(
  c: Copy, id: string, title: string, summary: string | null | undefined, reason?: string | null,
) {
  const original = c.original(id);
  return {
    title: englishText(c.one("headline", title, id)) ?? englishText(original?.title) ?? "Article",
    summary: englishText(c.one("text", summary, id)),
    reason: englishText(c.one("text", reason, id)),
  };
}

function storyLink<S extends { publicId: string; title: string }>(s: S, c: Copy): S | null {
  const evidence = c.story(s.publicId);
  if (!evidence) return null;
  const title = englishText(c.one("headline", evidence.title, evidence.itemId)) ?? englishText(evidence.originalTitle) ?? "Story";
  return { ...s, title };
}

function englishStoryLinks<S extends { publicId: string; title: string }>(links: S[], c: Copy): S[] {
  return links.flatMap((s) => storyLink(s, c) ?? []);
}

export function sourceName(c: Copy, name: string): string {
  const translated = c.one("name", name);
  return c.reader ? englishText(translated) ?? "Source" : translated;
}

// Overlays, one per answer. Tags and topic slugs stay Chinese (they are the filters' values); the web shows them
// in English. A post, an original title and an author are shown as written.

const source = <S extends SourceRef>(s: S, c: Copy): S => ({ ...s, name: sourceName(c, s.name) });
const topicLink = <L extends TopicLink>(t: L): L => ({ ...t, name: topicName(t.slug, t.name, "en") });
const topicGroup = (g: TopicGroup): TopicGroup => ({ ...g, ...(TOPIC_GROUP_EN[g.key] ?? {}) });

export function feedItem(it: FeedItemSummary, c: Copy): FeedItemSummary {
  const [title, summary, reason] = c.all([["headline", it.title], ["text", it.summary], ["text", it.reason]], it.id);
  if (c.reader) {
    return {
      ...it, ...articleCopy(c, it.id, it.title, it.summary, it.reason),
      source: source(it.source, c),
      x: it.x && { ...it.x, authorName: englishText(it.x.authorName) ?? it.x.handle, quoted: null },
      sameEvent: it.sameEvent && c.original(it.sameEvent.id)
        ? { ...it.sameEvent, title: articleCopy(c, it.sameEvent.id, it.sameEvent.title, null).title }
        : undefined,
    };
  }
  return {
    ...it, title, summary, reason,
    source: source(it.source, c),
    // A quoted post is shown as written; its Chinese translation is for Chinese readers.
    x: it.x && { ...it.x, quoted: it.x.quoted && { ...it.x.quoted, translation: null } },
    ...(it.sameEvent ? { sameEvent: { ...it.sameEvent, title: c.one("headline", it.sameEvent.title, it.sameEvent.id) } } : {}),
  };
}

function hotCard<H extends HotCard>(h: H, c: Copy): H {
  const title = c.one("headline", h.story.title);
  const original = c.reader && !englishText(title) ? c.story(h.story.publicId)?.originalTitle : null;
  return {
    ...h, story: { ...h.story, title: englishText(original) ?? title },
    participants: h.participants.map((p) => {
      const name = sourceName(c, p.name);
      return { ...p, name, ...(c.reader && p.avatarInitial ? { avatarInitial: sourceInitial(name) } : {}) };
    }),
  };
}

export const timeline: Overlay<TimelineResponse> = (r, c) => ({
  ...r,
  cards: r.cards.filter((card) => !c.reader || c.original(card.item.id)).map((card) => ({ ...card, item: feedItem(card.item, c) })),
  hot: r.hot?.map((h) => hotCard(h, c)).filter((h) => !c.reader || englishText(h.story.title)) ?? null,
});

export const pool: Overlay<PoolResponse> = (r, c) => ({ ...r, items: r.items.filter((it) => !c.reader || c.original(it.id)).map((it) => feedItem(it, c)) });

/**
 * An article page in English. Its body is the original (the route asks for it); the Chinese translation is not
 * offered, and a body written in Chinese is not sent: the page reads as its summary does. The Markdown export is
 * the Chinese page's.
 */
export const itemDetail: Overlay<SiteItemDetail | null> = async (d, c) => {
  if (!d) return null;
  if (c.reader && !c.original(d.id)) return null;
  const [title, summary, reason] = c.all([["headline", d.title], ["text", d.summary], ["text", d.reason]], d.id);
  const rendered = c.reader ? articleCopy(c, d.id, d.title, d.summary, d.reason) : { title, summary, reason };
  const chinese = d.bodyLanguage === "zh" || (c.reader && needsEnglish(stripTags(d.body?.original ?? "")));
  return {
    ...d, ...rendered,
    ...(c.reader ? {
      englishCopyPending: (needsEnglish(d.summary) && !rendered.summary) || (needsEnglish(d.reason) && !rendered.reason),
      originalTitle: englishText(d.originalTitle) === rendered.title ? null : englishText(d.originalTitle),
      author: englishText(d.author),
    } : {}),
    source: source(d.source, c),
    story: d.story && (c.reader ? storyLink(d.story, c) : { ...d.story, title: c.one("headline", d.story.title) }),
    relatedStories: c.reader ? englishStoryLinks(d.relatedStories, c) : d.relatedStories.map((s) => ({ ...s, title: c.one("headline", s.title) })),
    ...(d.sameEvent ? {
      sameEvent: c.reader
        ? c.original(d.sameEvent.id) ? { ...d.sameEvent, title: articleCopy(c, d.sameEvent.id, d.sameEvent.title, null).title } : undefined
        : { ...d.sameEvent, title: c.one("headline", d.sameEvent.title, d.sameEvent.id) },
    } : {}),
    topics: d.topics.map(topicLink),
    x: d.x && (c.reader
      ? { ...d.x, authorName: englishText(d.x.authorName) ?? d.x.handle, quoted: null }
      : { ...d.x, quoted: d.x.quoted && { ...d.x.quoted, translationHtml: null } }),
    body: chinese ? null : d.body && { ...d.body, zh: null, zhKind: null },
    outline: chinese ? [] : d.outline,
    hasTranslation: false,
    bodyLanguage: "original",
    markdownAvailable: false,
    mentions: c.reader ? [] : await c.mentions([rendered.summary]),
  };
};

export const groupReports: Overlay<GroupReportsResponse> = (r, c) => ({
  ...r,
  reports: r.reports.filter((x) => !c.reader || c.original(x.id)).map((x) => ({
    ...x, title: c.reader ? articleCopy(c, x.id, x.title, null).title : c.one("headline", x.title, x.id), source: source(x.source, c),
  })),
});

export const followups: Overlay<StoryFollowupsResponse> = (r, c) => ({
  ...r,
  items: r.items.filter((f) => !c.reader || c.original(f.representative.id)).map((f) => {
    const x = f.representative;
    return {
      ...f, representative: { ...x, title: c.reader ? articleCopy(c, x.id, x.title, null).title : c.one("headline", x.title, x.id), source: source(x.source, c) },
    };
  }),
});

/** Publish the available English fields independently, including an exact report title where permitted. */
export function hotEntry(e: HotEntryView, c: Copy): HotEntryView {
  const summary = c.one("text", e.summary);
  const reportId = e.latestReport?.id;
  const latest = c.one("headline", e.latest, reportId);
  // When the saved translation is pending, the title of this exact report can already supply English.
  const original = c.reader && reportId && needsEnglish(latest) ? c.original(reportId)?.title : null;
  return {
    ...hotCard(e, c),
    summary: c.reader ? cardText(englishText(summary), 1200) : cardText(summary, needsEnglish(summary) ? 480 : 1200),
    latest: englishText(original) ?? (c.reader ? englishText(latest) : latest),
    sourceNames: e.sourceNames.map((n) => sourceName(c, n)),
  };
}

/** Over the hot ranking with its texts whole (loadHot without clipping): the clip comes after, in the shown language. */
export const hot: Overlay<HotResponse> = (r, c) => ({
  ...r,
  entries: r.entries.map((e) => hotEntry(e, c)).filter((e) => !c.reader || englishText(e.story.title)),
});

const storyReport = (r: StoryReportView, c: Copy): StoryReportView => {
  const [title, summary] = c.all([["headline", r.title], ["text", r.summary]], r.id);
  const text = c.reader ? articleCopy(c, r.id, r.title, r.summary) : { title, summary };
  return { ...r, title: text.title, summary: text.summary, source: source(r.source, c) };
};

/** The reader can show a translated digest or summary while its headline is still pending. */
export function storyHeading<S extends Pick<StoryDetail, "title" | "digest" | "summary" | "excerpt" | "latest" | "latestReport">>(s: S, c: Copy): S {
  const item = s.excerpt?.itemId;
  const [title, digest, summary, excerptText] = c.reader
    ? [c.one("headline", s.title, item), c.one("text", s.digest, item), c.one("text", s.summary, item), c.one("text", s.excerpt?.text, item)] as const
    : c.all([["headline", s.title], ["text", s.digest], ["text", s.summary], ["text", s.excerpt?.text]], item);
  const excerpt = s.excerpt && { ...s.excerpt, text: excerptText!, sourceName: c.one("name", s.excerpt.sourceName) };
  return {
    ...s, title, digest, summary, excerpt,
    latest: c.one("headline", s.latest, s.latestReport?.id),
  };
}

export const story: Overlay<StoryDetail | null> = async (s, c) => {
  if (!s) return null;
  if (c.reader) {
    const link = storyLink(s, c);
    if (!link) return null;
    const timeline = s.timeline.filter((r) => c.original(r.id)).map((r) => storyReport(r, c));
    const whole = s.reportCount === timeline.length;
    const latest = timeline[0];
    const head = whole ? storyHeading(s, c) : null;
    const excerpt = head?.excerpt ?? null;
    return {
      ...s,
      title: englishText(head?.title) ?? link.title,
      digest: englishText(head?.digest),
      digestUpdatedAt: englishText(head?.digest) ? s.digestUpdatedAt : null,
      summary: englishText(head?.summary),
      excerpt: excerpt && englishText(excerpt.text) ? { ...excerpt, sourceName: englishText(excerpt.sourceName) ?? "Source" } : null,
      latest: latest?.title ?? null,
      latestReport: latest ? { id: latest.id } : null,
      latestAt: latest?.publishedAt ?? null,
      firstReportAt: timeline.at(-1)?.publishedAt ?? null,
      reportCount: timeline.length,
      sourceCount: new Set(timeline.map((r) => r.source.id ?? r.source.name)).size,
      timeline,
      officialReports: s.officialReports.filter((r) => c.original(r.id)).map((r) => storyReport(r, c)),
      developments: s.developments.filter((f) => c.original(f.representative.id)).map((f) => {
        const representative = storyReport(f.representative, c);
        return { ...f, representative, title: (whole && englishText(c.one("headline", f.title))) || representative.title };
      }),
      related: englishStoryLinks(s.related, c),
      topics: s.topics.map(topicLink),
      mentions: [],
    };
  }
  const head = storyHeading(s, c);
  const { digest, summary, excerpt } = head;
  return {
    ...head,
    developments: s.developments.map((f) => {
      const [factTitle, reportTitle, reportSummary] = c.all([["headline", f.title], ["headline", f.representative.title], ["text", f.representative.summary]], f.representative.id);
      return { ...f, title: factTitle, representative: { ...f.representative, title: reportTitle, summary: reportSummary, source: source(f.representative.source, c) } };
    }),
    officialReports: s.officialReports.map((r) => storyReport(r, c)),
    timeline: s.timeline.map((r) => storyReport(r, c)),
    related: s.related.map((r) => ({ ...r, title: c.one("headline", r.title) })),
    topics: s.topics.map(topicLink),
    mentions: await c.mentions([digest ?? summary ?? excerpt?.text]),
  };
};

const citation = (x: ReportCitation, c: Copy): ReportCitation => {
  const [title, summary] = c.all([["headline", x.title], ["text", x.summary]], x.itemId);
  return {
    ...x, title, summary, sourceName: c.one("name", x.sourceName),
    ...(x.related ? { related: x.related.map((r) => citation(r, c)) } : {}),
  };
};

/** The issue's own name: a daily's, or the composer's for a weekly or monthly without a headline of its own. */
function issueTitle(r: ReportDetail, c: Copy): string {
  if (r.kind === "daily") return `${withSubject(REPORT_NAMES_EN.daily)} · ${r.key}`;
  const composed = `${SITE.name} ${r.kind === "weekly" ? "周报" : "月报"} · ${r.key}`;
  return r.title === composed ? `${SITE.name} ${REPORT_NAMES_EN[r.kind]} · ${r.key}` : c.one("headline", r.title);
}

/**
 * An issue's front: its lead and overview, in one language. A weekly's or monthly's lead paragraph is its overview,
 * which, once a report it named is withdrawn, is composed by rule (reports.ts COMPOSED_OVERVIEW) and said here in
 * English from the titles it names.
 */
function front(r: ReportDetail, c: Copy, includeOverview = true): Pick<ReportDetail, "lead" | "overview"> {
  if (r.kind === "daily") {
    if (c.reader) return {
      lead: r.lead && {
        title: c.one("headline", r.lead.title, r.leadItemId),
        leadParagraph: c.one("text", r.lead.leadParagraph, r.leadItemId),
      },
      overview: includeOverview ? c.one("text", r.overview) : null,
    };
    const [title, leadParagraph] = c.all([["headline", r.lead?.title], ["text", r.lead?.leadParagraph]], r.leadItemId);
    return { lead: r.lead && { title: title!, leadParagraph: leadParagraph! }, overview: c.one("text", r.overview) };
  }
  const composed = (r as ReportDetail & { [COMPOSED_OVERVIEW]?: ComposedOverview })[COMPOSED_OVERVIEW];
  if (!composed) {
    const [title, overview] = c.reader
      ? [c.one("headline", r.lead?.title, r.leadItemId), c.one("text", r.overview)]
      : c.all([["headline", r.lead?.title], ["text", r.overview]], r.leadItemId);
    return { lead: r.lead && { title: title!, leadParagraph: overview ?? "" }, overview };
  }
  const [title, ...titles] = c.all([["headline", r.lead?.title, r.leadItemId], ...composed.named.map((n) => ["headline", n.title, n.itemId] as const)]);
  if (titles.some(needsEnglish)) return { lead: r.lead, overview: r.overview };
  const overview = composedOverview(r.kind, composed.count, titles as string[]);
  return { lead: r.lead && { title: title!, leadParagraph: overview }, overview };
}

/** Only the issue title and lead appear on its share image. */
export const reportHeading: Overlay<ReportDetail> = (r, c) =>
  c.reader ? report(r, c) : { ...r, ...front(r, c), title: issueTitle(r, c) };

/** A composed overview in English, from the titles it names (already in English). */
function composedOverview(kind: ReportKind, count: number, titles: string[]): string {
  const units = ENGLISH?.reports.entry ?? { one: "story", many: "stories" };
  return `${kind === "weekly" ? "This week" : "This month"}: ${count} ${count === 1 ? units.one : units.many}. The most watched: ${titles.join("; ")}.`;
}

/**
 * A report feed's issues (feeds.ts), said as the issue pages say them: each headline goes with its lead paragraph (a
 * composed overview in English from the titles it names), then the sections' labels and the entries' titles.
 */
export const feedIssues = (kind: ReportKind): Overlay<FeedIssue[]> => (issues, c) => issues.map((r) => {
  const composed = (r as FeedIssue & { [COMPOSED_OVERVIEW]?: ComposedOverview })[COMPOSED_OVERVIEW];
  let headline = r.headline;
  let leadParagraph = r.leadParagraph;
  if (composed) {
    const [title, ...titles] = c.all([["headline", r.headline, r.leadItemId], ...composed.named.map((n) => ["headline", n.title, n.itemId] as const)]);
    if (!titles.some(needsEnglish)) [headline, leadParagraph] = [title ?? null, composedOverview(kind, composed.count, titles as string[])];
  } else {
    [headline, leadParagraph] = c.all([["headline", r.headline], ["text", r.leadParagraph]], r.leadItemId);
  }
  if (c.reader) {
    const references = r.sections.flatMap((s) => s.items.map((i) => i.id));
    if (r.leadItemId) references.push(r.leadItemId);
    const originalIds = new Set(references.filter((id) => c.original(id)));
    const whole = references.length > 0 && references.every((id) => originalIds.has(id));
    return {
      ...r,
      headline: whole ? englishText(headline) : null,
      leadParagraph: whole ? englishText(leadParagraph) : null,
      sections: r.sections.map((s) => ({
        ...s,
        label: englishText(kind === "daily" ? sectionLabelIn(s.label, "en", s.key) : c.one("headline", s.label)) ?? "Stories",
        items: s.items.filter((i) => originalIds.has(i.id)).map((i) => ({ ...i, title: articleCopy(c, i.id, i.title, null).title })),
      })).filter((s) => s.items.length > 0),
    };
  }
  return {
    ...r,
    headline: headline ?? null,
    leadParagraph: leadParagraph ?? null,
    sections: r.sections.map((s) => ({
      ...(s.key ? { key: s.key } : {}),
      label: kind === "daily" ? sectionLabelIn(s.label, "en", s.key) : c.one("headline", s.label),
      items: s.items.map((i) => ({ ...i, title: c.one("headline", i.title, i.id) })),
    })),
  };
});

function readerCitation(x: ReportCitation, c: Copy): ReportCitation[] {
  if (!x.available || !x.itemId || !c.original(x.itemId)) return [];
  const { title, summary } = articleCopy(c, x.itemId, x.title, x.summary);
  const linkedStory = x.storyId && c.story(x.storyId);
  return [{
    ...x, title, summary, sourceName: sourceName(c, x.sourceName),
    storyId: linkedStory ? x.storyId : undefined,
    related: x.related?.flatMap((r) => readerCitation(r, c)),
    otherSources: undefined,
  }];
}

function citationEligible(x: ReportCitation, c: Copy): boolean {
  return !!(x.available && x.itemId && c.original(x.itemId));
}

/** In the bounded worker pass, gather only the issue copy the English reader overlay can actually show. */
export async function wantedInReaderReport(r: ReportDetail): Promise<Map<string, Wanted>> {
  const ids = new Set<string>();
  const cite = (x: ReportCitation) => {
    if (x.itemId && x.available) ids.add(x.itemId);
    x.related?.forEach(cite);
  };
  if (r.leadItemId) ids.add(r.leadItemId);
  [...r.highlights, ...r.flashes, ...r.sections.flatMap((s) => s.items)].forEach(cite);
  const c = new Gather(true, await englishOriginals(ids));
  readerReport(r, c);
  return c.wanted;
}

function readerReport(r: ReportDetail, c: Copy): ReportDetail {
  const all = [...r.highlights, ...r.flashes, ...r.sections.flatMap((s) => s.items)];
  const eligible = all.filter((x) => citationEligible(x, c));
  const leadItemId = r.leadItemId && c.original(r.leadItemId) ? r.leadItemId : null;
  const whole = all.length === eligible.length && (!r.leadItemId || !!leadItemId);
  const composed = (r as ReportDetail & { [COMPOSED_OVERVIEW]?: ComposedOverview })[COMPOSED_OVERVIEW];
  const canCompose = composed && composed.named.length > 0
    && composed.named.every((item) => item.itemId && c.original(item.itemId))
    && eligible.length >= composed.count;
  const top = whole || canCompose || (r.kind === "daily" && leadItemId) ? front(r, c, !!(whole || canCompose)) : null;
  const name = r.kind === "daily" ? withSubject(REPORT_NAMES_EN.daily) : `${SITE.name} ${REPORT_NAMES_EN[r.kind]}`;
  const title = (whole && englishText(issueTitle(r, c))) || `${name} · ${r.key}`;
  const leadParagraph = englishText(top?.lead?.leadParagraph);
  const leadTitle = englishText(top?.lead?.title);
  const overview = whole || canCompose ? englishText(top?.overview) : null;
  const sections = r.sections.map((s) => ({
    ...s,
    label: englishText(r.kind === "daily" ? sectionLabelIn(s.label, "en", s.key) : c.one("headline", s.label)) ?? "Stories",
    summary: s.items.length > 0 && s.items.every((x) => citationEligible(x, c)) ? englishText(c.one("text", s.summary)) : null,
    items: s.items.flatMap((x) => readerCitation(x, c)),
  })).filter((s) => s.items.length > 0);
  return {
    ...r, title, overview, leadItemId,
    lead: leadTitle || leadParagraph ? { title: leadTitle ?? (leadItemId ? englishText(c.original(leadItemId)?.title) : null) ?? title, leadParagraph: leadParagraph ?? "" } : null,
    sections,
    highlights: r.highlights.flatMap((x) => readerCitation(x, c)),
    flashes: r.flashes.flatMap((x) => readerCitation(x, c)),
    cover: whole && r.cover ? { ...r.cover, caption: englishText(c.one("headline", r.cover.caption)) } : null,
    metrics: whole ? r.metrics : {},
    mentions: [],
  };
}

export const report: Overlay<ReportDetail> = async (r, c) => {
  if (c.reader) return readerReport(r, c);
  const { lead, overview } = front(r, c);
  const sections = r.sections.map((s) => ({
    ...s,
    label: r.kind === "daily" ? sectionLabelIn(s.label, "en", s.key) : c.one("headline", s.label),
    summary: c.one("text", s.summary),
    items: s.items.map((x) => citation(x, c)),
  }));
  return {
    ...r,
    title: issueTitle(r, c),
    lead,
    overview,
    highlights: r.highlights.map((x) => citation(x, c)),
    sections,
    flashes: r.flashes.map((x) => citation(x, c)),
    cover: r.cover && { ...r.cover, caption: c.one("headline", r.cover.caption) },
    mentions: await c.mentions([lead?.leadParagraph, overview, ...sections.flatMap((s) => [s.summary, ...s.items.map((i) => i.summary)])]),
  };
};

export const reportIndex: Overlay<ReportIndexResponse> = (r, c) => ({ ...r, items: r.items.map((e) => ({ ...e, title: c.reader ? null : c.one("headline", e.title) })) });

export const reportNavigation: Overlay<ReportNavigationResponse> = (r, c) => ({ ...r, items: r.items.map((e) => ({ ...e, title: c.reader ? null : c.one("headline", e.title) })) });

export const reportLatest: Overlay<ReportLatestPage> = async (r, c) => ({
  index: r.index.map((e) => ({ ...e, title: c.reader ? null : c.one("headline", e.title) })),
  report: r.report && await report(r.report, c),
});

const topicSummary = <S extends TopicSummary>(t: S, c: Copy): S => ({
  ...topicLink(t),
  definition: topicDefinition(t.slug, t.definition, "en"),
  brand: t.brand && !t.brand.src ? { ...t.brand, monogram: monogramOf(topicName(t.slug, t.name, "en")) } : t.brand,
  latest: t.latest && (c.reader
    ? t.latest.id && c.original(t.latest.id) ? { ...t.latest, title: articleCopy(c, t.latest.id, t.latest.title, null).title } : null
    : { ...t.latest, title: c.one("headline", t.latest.title, t.latest.id) }),
});

export const topics: Overlay<TopicsResponse> = (r, c) => ({ groups: r.groups.map(topicGroup), topics: r.topics.map((t) => topicSummary(t, c)) });

export const topicPage: Overlay<TopicPage> = (r, c) => ({
  ...r,
  topic: { ...topicSummary(r.topic, c), groupName: TOPIC_GROUP_EN[r.topic.group]?.name ?? r.topic.groupName },
  items: r.items.filter((it) => !c.reader || c.original(it.id)).map((it) => feedItem(it, c)),
  modules: c.reader ? {} : r.modules,
});

export const suggestions: Overlay<SearchSuggestions> = (r, c) => ({
  topics: r.topics.map(topicLink),
  hot: c.reader ? r.hot.flatMap((h) => {
    const s = storyLink({ publicId: h.to.split("/").at(-1)!, title: h.title }, c);
    return s ? [{ ...h, title: s.title }] : [];
  }) : r.hot.map((h) => ({ ...h, title: c.one("headline", h.title) })),
});

/** The about page's figures: its river of source names and the latest picks. */
export const stats: Overlay<SiteStats> = (r, c) => ({
  ...r,
  sampleSources: r.sampleSources.map((s) => ({ ...s, name: sourceName(c, s.name) })),
  latest: r.latest.filter((l) => !c.reader || c.original(l.id)).map((l) => ({
    ...l, title: c.reader ? articleCopy(c, l.id, l.title, null).title : c.one("headline", l.title, l.id), source: sourceName(c, l.source),
  })),
});

/** Starred items: each one's title and summary today, and its source's name. */
export const availability: Overlay<Record<string, ItemAvailability>> = (r, c) => Object.fromEntries(Object.entries(r).map(([id, a]) => {
  if (c.reader) {
    if (!c.original(id) || a.title === undefined) return [id, { status: "unavailable" } satisfies ItemAvailability];
    const { title, summary } = articleCopy(c, id, a.title, a.summary);
    return [id, { ...a, title, summary, sourceName: a.sourceName && sourceName(c, a.sourceName) }];
  }
  const [title, summary] = c.all([["headline", a.title], ["text", a.summary]], id);
  return [id, {
    ...a,
    ...(a.title !== undefined ? { title, summary } : {}),
    ...(a.sourceName !== undefined ? { sourceName: c.one("name", a.sourceName) } : {}),
  }];
}));

// v1 answers in English: lang=en on /api/v1 and /api/v1/agent, and the MCP tools' lang "en". Each text as the pages
// say it, field by field (v1 shows a few texts in places the pages do not, and a missing one must not hold back the
// rest). Programs read the JSON ("json"): a source keeps the name it is stored under, which they filter and fingerprint
// by. Agents read text ("text"): a source reads by its public name in English, as on the pages.

/** Who reads a v1 answer: a program (JSON) or an agent (the Markdown and the MCP tools' text). */
export type V1Reader = "json" | "text";

const v1Source = <S extends { name: string }>(s: S, c: Copy, by: V1Reader): S => (by === "text" ? { ...s, name: sourceName(c, publicSourceName(s.name)) } : s);
const v1Name = (name: string, c: Copy, by: V1Reader) => (by === "text" ? sourceName(c, publicSourceName(name)) : name);
type MachineItem = { id: string | null; title: string; summary?: string | null; source: { name: string } };

function v1Entry<E extends MachineItem>(e: E, c: Copy, by: V1Reader): E {
  const title = c.reader && e.id ? articleCopy(c, e.id, e.title, null).title : c.one("headline", e.title);
  const translated = c.one("text", e.summary, e.id);
  const summary = c.reader && typeof translated === "string" ? englishText(translated) ?? "" : translated;
  return { ...e, title, ...(e.summary !== undefined ? { summary } : {}), source: v1Source(e.source, c, by) };
}

function v1Entries<E extends MachineItem>(items: E[], c: Copy, by: V1Reader): E[] {
  return items.filter((e) => !c.reader || (e.id && c.original(e.id))).map((e) => v1Entry(e, c, by));
}

/** v1 items and search results. */
export const v1Items = (by: V1Reader) => <R extends { items: V1ItemPayload[] }>(r: R, c: Copy): R => ({
  ...r, items: v1Entries(r.items, c, by).map((i) => ({
    ...i,
    reason: c.reader ? englishText(c.one("text", i.reason, i.id)) : c.one("text", i.reason),
    originalTitle: c.reader ? englishText(i.originalTitle) : i.originalTitle,
  })),
});

type V1Hot = Awaited<ReturnType<typeof v1HotTopics>>;
export const v1Hot = (by: V1Reader): Overlay<V1Hot> => (r, c) => {
  const items = r.items.filter((t) => !c.reader || c.original(t.id)).flatMap((t) => {
    const story = c.reader ? storyLink({ publicId: t.storyPublicId, title: t.title }, c) : { title: c.one("headline", t.title) };
    return story ? [{
      ...t, title: story.title, source: v1Source(t.source, c, by),
      sourceNames: c.reader ? [] : t.sourceNames.map((n) => v1Name(n, c, by)),
    }] : [];
  });
  return { ...r, items, count: items.length };
};

type V1Story = NonNullable<Awaited<ReturnType<typeof v1Story>>>;
export const v1StoryAnswer = (by: V1Reader): Overlay<V1Story> => (r, c) => {
  const s = r.story;
  if (c.reader) {
    const evidence = storyLink(s, c);
    const reports = evidence ? v1Entries(s.reports, c, by) : [];
    const whole = reports.length > 0 && reports.length === s.reportCount;
    return {
      ...r,
      story: {
        ...s,
        title: (whole && englishText(c.one("headline", s.title))) || evidence?.title || "Story",
        digest: whole ? englishText(c.one("text", s.digest)) : null,
        digestUpdatedAt: whole ? s.digestUpdatedAt : null,
        latest: reports[0]?.title ?? "",
        latestAt: reports[0]?.publishedAt ?? s.latestAt,
        firstReportAt: reports.at(-1)?.publishedAt ?? s.firstReportAt,
        reportCount: reports.length,
        sourceCount: new Set(reports.map((report) => report.source.id)).size,
        reports,
        storyline: englishStoryLinks(s.storyline, c),
        related: englishStoryLinks(s.related, c),
      },
    };
  }
  const neighbour = <N extends { title: string }>(n: N): N => ({ ...n, title: c.one("headline", n.title) });
  return {
    ...r,
    story: {
      ...s, title: c.one("headline", s.title), latest: c.one("headline", s.latest), digest: c.one("text", s.digest),
      reports: s.reports.map((x) => v1Entry(x, c, by)), storyline: s.storyline.map(neighbour), related: s.related.map(neighbour),
    },
  };
};

export const v1DailyAnswer = (by: V1Reader): Overlay<V1DailyResponse> => (r, c) => {
  const d = r.report;
  const items = d.sections.flatMap((s) => s.items).concat(d.highlights);
  const whole = !c.reader || (items.length > 0 && [...items, ...d.flashes].every((i) => i.id && c.original(i.id)));
  const lead = d.lead && { title: c.one("headline", d.lead.title), leadParagraph: c.one("text", d.lead.leadParagraph) };
  return {
    ...r,
    report: {
      ...d,
      lead: c.reader
        ? whole && lead && englishText(lead.title) ? { ...lead, leadParagraph: englishText(lead.leadParagraph) ?? "" } : null
        : lead,
      sections: d.sections.map((s) => {
        const label = sectionLabelIn(s.label, "en", s[SECTION_KEY]);
        const next = { ...s, label: c.reader ? englishText(label) ?? "Stories" : label, items: v1Entries(s.items, c, by) };
        if (s[SECTION_KEY]) next[SECTION_KEY] = s[SECTION_KEY];
        return next;
      }).filter((s) => !c.reader || s.items.length > 0),
      flashes: v1Entries(d.flashes, c, by),
      highlights: v1Entries(d.highlights, c, by),
    },
  };
};

/** The Agent daily reads its body and the notes about related developments from the same translations. */
type DailyWithNotes = NonNullable<Awaited<ReturnType<typeof dailyWithNotes>>>;
export const v1DailyWithNotes = (by: V1Reader): Overlay<DailyWithNotes> => async (daily, c) => ({
  ...daily,
  body: await v1DailyAnswer(by)(daily.body, c),
  leadItemId: c.reader && daily.leadItemId && !c.original(daily.leadItemId) ? null : daily.leadItemId,
  notes: c.reader ? new Map() : by === "json" ? daily.notes : new Map([...daily.notes].map(([key, n]) => [
    key, { ...n, related: n.related.map((x) => ({ ...x, title: c.one("headline", x.title) })) },
  ])),
});

/** A weekly or monthly; an overview composed by rule is said in English from the titles it names, as on its page. */
export const v1PeriodAnswer = (kind: "weekly" | "monthly", by: V1Reader): Overlay<V1PeriodResponse> => (r, c) => {
  const p = r.report;
  const composed = p[COMPOSED_OVERVIEW];
  const items = p.sections.flatMap((s) => s.items);
  const whole = !c.reader || (items.length > 0 && items.every((i) => i.id && c.original(i.id)));
  let overview = c.one("text", p.overview);
  if (composed) {
    const titles = composed.named.map((n) => c.one("headline", n.title));
    if (!titles.some(needsEnglish)) overview = composedOverview(kind, composed.count, titles);
  }
  return {
    ...r,
    report: {
      ...p,
      headline: c.reader ? (whole ? englishText(c.one("headline", p.headline)) : null) : c.one("headline", p.headline),
      overview: c.reader ? (whole ? englishText(overview) : null) : overview,
      sections: p.sections.map((s) => ({
        ...s,
        label: c.reader ? englishText(c.one("headline", s.label)) ?? "Stories" : c.one("headline", s.label),
        summary: c.reader ? (whole ? englishText(c.one("text", s.summary)) : null) : c.one("text", s.summary),
        items: v1Entries(s.items, c, by),
      })).filter((s) => !c.reader || s.items.length > 0),
    },
  };
};

export const v1DailyIndex: Overlay<Awaited<ReturnType<typeof v1Dailies>>> = (r, c) => ({
  ...r, items: r.items.map((e) => ({ ...e, leadTitle: c.reader ? null : c.one("headline", e.leadTitle), leadParagraph: c.reader ? null : c.one("text", e.leadParagraph) })),
});

export const v1PeriodIndex: Overlay<Awaited<ReturnType<typeof v1Periods>>> = (r, c) => ({
  ...r, items: r.items.map((e) => ({ ...e, headline: c.reader ? null : c.one("headline", e.headline) })),
});

const LINK_KEYS = new Set(["aihot", "story", "api", "url", "link"]);

/**
 * An English answer's links: the pages it links to at their English addresses, and its v1 addresses asked in English
 * too, so every next step an answer offers stays in English.
 */
export function englishLinks<T>(value: T): T {
  const api = siteUrl("/api/v1/");
  const walk = (v: unknown, key: string): unknown => {
    if (typeof v === "string") {
      if (!LINK_KEYS.has(key)) return v;
      if (v.startsWith(api)) return `${v}${v.includes("?") ? "&" : "?"}lang=en`;
      const base = siteUrl("");
      return v.startsWith(base + "/") ? base + localizePath(v.slice(base.length), "en") : v;
    }
    if (Array.isArray(v)) return v.map((x) => walk(x, key));
    if (v instanceof Map) return new Map([...v].map(([k, x]) => [k, walk(x, key)]));
    if (v && typeof v === "object") return Object.assign(Object.fromEntries(Object.entries(v).map(([k, x]) => [k, walk(x, k)])), symbolsOf(v));
    return v;
  };
  return walk(value, "") as T;
}

/** An object's symbol-keyed marks (COMPOSED_OVERVIEW), kept across englishLinks. */
const symbolsOf = (v: object) => Object.fromEntries(Object.getOwnPropertySymbols(v).map((k) => [k, (v as Record<symbol, unknown>)[k]]));

/** A v1 answer in English: its texts, then its links. */
export async function v1InEnglish<T>(value: T, overlay: Overlay<T>): Promise<T> {
  return englishLinks(await inReaderEnglish(value, overlay));
}
