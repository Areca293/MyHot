import { archiveStoryStatus, effectiveStoryLatestAt, getStoriesArchiveIndex, STORIES_ARCHIVE_PAGE_SIZE, storyTopicsByStoryId, type StoryArchiveIndexRow } from "./stories.ts";
import { cached } from "../lib/cache.ts";
import { isCacheNotifyConnected, matchesCacheScope, registerLocalCacheInvalidator } from "../lib/cache-notify.ts";
import { storyOriginSummaries, storyTexts } from "./story-text.ts";
import type { Locale } from "@aihot/contracts/i18n";
import { localizePath } from "@aihot/contracts/reader-pages";
// Reader overlays gather legacy translations by their exact source text before applying them.
// Optional copy can wait independently. Reader-facing fields never fall back to Chinese.
import type {
  FeedItemSummary, GroupReportsResponse, HotEntryView, HotParticipant, HotResponse, HotStripEntry, ItemAvailability,
  PoolResponse, SearchSuggestions, SiteItemDetail, SiteStats, SourceRef, StoriesArchiveResponse, StoryArchiveEntry, StoryDetail, StoryFollowupsResponse, StoryReportView, TimelineResponse,
  TopicGroup, TopicLink, TopicPage, TopicSummary, TopicsResponse, TopicHistory, TopicActivity,
} from "@aihot/contracts/site";
import {
  reportIssueName, REPORT_NAMES_EN, type ReportCitation, type ReportDetail, type ReportIndexResponse, type ReportKind, type ReportLatestPage, type ReportNavigationResponse,
} from "@aihot/contracts/reports";
import { ENGLISH, HAN, needsEnglish } from "@aihot/contracts/english";

export { HAN, needsEnglish };
import { sectionLabelIn, topicDefinition, topicName } from "@aihot/contracts/taxonomy";
import { TOPIC_GROUP_EN } from "@aihot/industry/english";
import { SITE, withSubject } from "@aihot/site";
import { sql } from "../db.ts";
import { mentionsIn } from "./mentions.ts";
import type { V1ItemPayload } from "./items.ts";
import { englishOf } from "./reader-copy.ts";
export { copyKey, englishOf, originalShown, usableCopy } from "./reader-copy.ts";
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
  /** Link names only in the finished copy shown to readers. Gathering translation inputs needs no links. */
  mentions: typeof mentionsIn;
  /** The current version has these fields in English. */
  ready(parts: readonly Part[], item?: string | null): boolean;
  /** Optional fields are empty while translations are pending. */
  all<const T extends readonly Part[]>(parts: T, item?: string | null): { -readonly [K in keyof T]: T[K][1] };
  /** A text on its own, such as a linked title; a name without English stays as written. */
  one<S extends string | null | undefined>(kind: CopyKind, text: S, item?: string | null): S;
}


class Gather implements Copy {
  async mentions() { return []; }
  readonly wanted = new Map<string, Wanted>();
  readonly ids = new Set<string>();
  ready() { return true; }
  private add(kind: CopyKind, text: string | null | undefined, item?: string | null) {
    if (item) this.ids.add(item);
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
  private readonly blocked: ReadonlySet<string>;
  constructor(en: ReadonlyMap<string, string>, blocked: ReadonlySet<string>) {
    this.en = en;
    this.blocked = blocked;
  }
  ready(parts: readonly Part[], item?: string | null) {
    return !(item && this.blocked.has(item)) && parts.every(([, text, own]) =>
      !(own && this.blocked.has(own)) && (!needsEnglish(text) || this.en.has(text)));
  }
  all<const T extends readonly Part[]>(parts: T, item?: string | null) {
    return parts.map(([kind, text, own]) => this.one(kind, text, own ?? item)) as { -readonly [K in keyof T]: T[K][1] };
  }
  one<S extends string | null | undefined>(kind: CopyKind, text: S, item?: string | null): S {
    if (item && this.blocked.has(item) && text) return "" as S;
    if (needsEnglish(text)) {
      const known = (kind === "name" ? ENGLISH?.glossary[text] : undefined) ?? this.en.get(text);
      return (known || (kind === "name" ? "Source" : "")) as S;
    }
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

export function applyEnglish<T>(value: T, overlay: Overlay<T>, translations: Map<string, string>, pending = new Set<string>()): T | Promise<T> {
  return overlay(value, new Apply(translations, pending));
}

/** The answer in English. Only for sites with an English edition: the routes exist only there. */
export async function inEnglish<T>(value: T, overlay: Overlay<T>): Promise<T> {
  const gather = new Gather();
  await overlay(value, gather);
  const [translations, pending] = await Promise.all([
    englishOf(gather.wanted.keys()),
    gather.ids.size ? sql<{ id: string }[]>`
      SELECT p.article_id AS id FROM publications p WHERE p.article_id = ANY(${[...gather.ids]}::text[])
        AND (p.visibility = 'withdrawn' OR p.reader_copy ? 'pending')` : [],
  ]);
  return applyEnglish(value, overlay, translations, new Set(pending.map(({ id }) => id)));
}

// Overlays, one per answer. Tags and topic slugs stay Chinese (they are the filters' values); the web shows them
// in English. A post, an original title and an author are shown as written.

const source = <S extends SourceRef>(s: S, c: Copy): S => ({ ...s, name: c.one("name", s.name) });
const participant = (p: HotParticipant, c: Copy): HotParticipant => ({ ...p, name: c.one("name", p.name) });
const topicLink = <L extends TopicLink>(t: L): L => ({ ...t, name: topicName(t.slug, t.name, "en") });
// A profile can have a shorter English name than its parent topic (OpenAI vs OpenAI / ChatGPT).
// Resolve Chinese names from the glossary before gathering translations, even on a cold page.
const historyName = (slug: string, name: string) => needsEnglish(name) ? topicName(slug, name, "en") : name;
const historyLink = (t: TopicLink) => ({ ...t, name: historyName(t.slug, t.name) });
const topicGroup = (g: TopicGroup): TopicGroup => ({ ...g, ...(TOPIC_GROUP_EN[g.key] ?? {}) });

export function feedItem(it: FeedItemSummary, c: Copy): FeedItemSummary {
  const [title, summary, reason] = c.all([["headline", it.title], ["text", it.summary], ["text", it.reason]], it.id);
  return {
    ...it, title, summary, reason,
    source: source(it.source, c),
    // A quoted post is shown as written; its Chinese translation is for Chinese readers.
    x: it.x && { ...it.x, authorName: c.one("name", it.x.authorName), quoted: it.x.quoted && { ...it.x.quoted, authorName: c.one("name", it.x.quoted.authorName), translation: null } },
    ...(it.sameEvent ? { sameEvent: { ...it.sameEvent, title: c.one("headline", it.sameEvent.title, it.sameEvent.id) } } : {}),
  };
}

const hotStrip = (h: HotStripEntry, c: Copy): HotStripEntry => ({
  ...h, title: c.one("headline", h.title, h.itemId), participants: h.participants.map((p) => participant(p, c)),
});

function groupReport<T extends { id: string; title: string; source: SourceRef }>(report: T, c: Copy): T {
  return { ...report, title: c.one("headline", report.title, report.id), source: source(report.source, c) };
}

export const timeline: Overlay<TimelineResponse> = (r, c) => ({
  ...r,
  cards: r.cards.map((card) => ({
    ...card, item: feedItem(card.item, c),
    ...(card.developments ? { developments: card.developments.map((d) => groupReport(d, c)).filter(d => d.title) } : {}),
  })),
  hot: r.hot && r.hot.map((h) => hotStrip(h, c)),
});

export const pool: Overlay<PoolResponse> = (r, c) => ({
  ...r,
  ...(r.historyTopic ? { historyTopic: historyLink(r.historyTopic) } : {}),
  items: r.items.map((it) => feedItem(it, c)).filter((it) => it.title),
});

/**
 * The English detail uses the body edition already chosen by the licensed detail read.
 */
export const itemDetail: Overlay<SiteItemDetail> = async (d, c) => {
  const [title, summary, reason] = c.all([["headline", d.title], ["text", d.summary], ["text", d.reason]], d.id);
  return {
    ...d, title, summary, reason,
    ...(d.developments ? { developments: d.developments.map((r) => groupReport(r, c)).filter((r) => r.title) } : {}),
    author: d.author && (c.one("name", d.author) === "Source" ? "Author" : c.one("name", d.author)),
    source: source(d.source, c),
    story: d.story && { ...d.story, title: c.one("headline", d.story.title) },
    ...(d.followups ? { followups: await followups(d.followups, c) } : {}),
    relatedStories: d.relatedStories.map((s) => ({ ...s, title: c.one("headline", s.title) })),
    ...(d.sameEvent ? { sameEvent: { ...d.sameEvent, title: c.one("headline", d.sameEvent.title, d.sameEvent.id) } } : {}),
    topics: d.topics.map(topicLink),
    x: d.x && { ...d.x, authorName: c.one("name", d.x.authorName), quoted: d.x.quoted && { ...d.x.quoted, authorName: c.one("name", d.x.quoted.authorName) } },
    body: d.body && { ...d.body, zh: null, zhKind: null },
    hasTranslation: d.body?.en !== undefined && d.hasTranslation,
    bodyLanguage: d.bodyLanguage === "zh" ? "original" : d.bodyLanguage,
    mentions: await c.mentions([summary]),
  };
};

export const groupReports: Overlay<GroupReportsResponse> = (r, c) => ({
  ...r, reports: r.reports.map((x) => groupReport(x, c)).filter((x) => x.title),
});

export const followups: Overlay<StoryFollowupsResponse> = (r, c) => ({
  ...r,
  items: r.items.map((f) => ({
    ...f, representative: { ...f.representative, title: c.one("headline", f.representative.title, f.representative.id), source: source(f.representative.source, c) },
  })).filter((f) => f.representative.title),
});

/** A hot card: the event's title and digest and its latest turn go together; English is clipped longer, as it runs longer. */
const hotEntry = (e: HotEntryView, c: Copy): HotEntryView => {
  const [title, summary, latest] = c.all([["headline", e.story.title], ["text", e.summary], ["headline", e.latest]]);
  return {
    ...e, story: { ...e.story, title }, summary: cardText(summary, needsEnglish(summary) ? 480 : 1200), latest,
    sourceNames: e.sourceNames.map((n) => c.one("name", n)),
    participants: e.participants.map((p) => participant(p, c)),
  };
};

/** Over the hot ranking with its texts whole (loadHot without clipping): the clip comes after, in the shown language. */
export const hot: Overlay<HotResponse> = (r, c) => ({ ...r, entries: r.entries.map((e) => hotEntry(e, c)).filter((e) => e.story.title) });

export const storyReport = (r: StoryReportView, c: Copy): StoryReportView => {
  const [title, summary] = c.all([["headline", r.title], ["text", r.summary]], r.id);
  return { ...r, title: r.summary && !summary ? "" : title, summary: summary || null, source: source(r.source, c) };
};

/** The story headline and its opening copy switch language together on the page and its share image. */
export function storyHeading<S extends Pick<StoryDetail, "title" | "digest" | "summary" | "excerpt" | "latest" | "latestReport">>(s: S, c: Copy): S {
  const [title, digest, summary, excerptText] = c.all([["headline", s.title], ["text", s.digest], ["text", s.summary], ["text", s.excerpt?.text]], s.excerpt?.itemId);
  const excerpt = s.excerpt && { ...s.excerpt, text: excerptText!, sourceName: c.one("name", s.excerpt.sourceName) };
  return {
    ...s, title: title || c.one("headline", s.latest, s.latestReport?.id) || "Story briefing pending", digest: digest || null, summary: summary || null, excerpt: excerpt?.text ? excerpt : null,
    latest: c.one("headline", s.latest, s.latestReport?.id),
  };
}

export const story: Overlay<StoryDetail> = async (s, c) => {
  const head = storyHeading(s, c);
  const { digest, excerpt } = head;
  const latest = s.timeline[0];
  const summary = head.summary ?? (!digest && !excerpt && latest ? c.one("text", latest.summary, latest.id) || null : null);
  return {
    ...head, summary,
    developments: s.developments.map((f) => {
      const [factTitle, reportTitle, reportSummary] = c.all([["headline", f.title], ["headline", f.representative.title], ["text", f.representative.summary]], f.representative.id);
      return { ...f, title: factTitle, representative: { ...f.representative, title: reportTitle, summary: reportSummary, source: source(f.representative.source, c) } };
    }).filter((f) => f.representative.title),
    officialReports: s.officialReports.map((r) => storyReport(r, c)).filter((r) => r.title),
    timeline: s.timeline.map((r) => storyReport(r, c)).filter((r) => r.title),
    related: s.related.map((r) => ({ ...r, title: c.one("headline", r.title) })).filter((r) => r.title),
    topics: s.topics.map(topicLink),
    mentions: await c.mentions([digest ?? summary ?? excerpt?.text]),
  };
};

const citation = (x: ReportCitation, c: Copy): ReportCitation => {
  const [title, summary] = c.all([["headline", x.title], ["text", x.summary]], x.available ? x.itemId : null);
  return {
    ...x, title, summary, sourceName: c.one("name", x.sourceName),
    ...(x.related ? { related: x.related.map((r) => citation(r, c)).filter((r) => r.title) } : {}),
  };
};

/** The issue's own name: a daily's, or the composer's for a weekly or monthly without a headline of its own. */
function issueTitle(r: ReportDetail, c: Copy): string {
  if (r.kind === "daily") return `${withSubject(REPORT_NAMES_EN.daily)} · ${r.key}`;
  const composed = reportIssueName(SITE.name, r.kind, r.key);
  return r.title === composed ? `${SITE.name} ${REPORT_NAMES_EN[r.kind]} · ${r.key}` : c.one("headline", r.title);
}

/**
 * An issue's front: its lead and overview, in one language. A weekly's or monthly's lead paragraph is its overview,
 * which, once a report it named is withdrawn, is composed by rule (reports.ts COMPOSED_OVERVIEW) and said here in
 * English from the titles it names.
 */
function front(r: ReportDetail, c: Copy): Pick<ReportDetail, "lead" | "overview"> {
  if (r.kind === "daily") {
    const [title, leadParagraph] = c.all([["headline", r.lead?.title], ["text", r.lead?.leadParagraph]], r.leadItemId);
    return { lead: r.lead && title && leadParagraph ? { title, leadParagraph } : null, overview: c.one("text", r.overview) };
  }
  const composed = (r as ReportDetail & { [COMPOSED_OVERVIEW]?: ComposedOverview })[COMPOSED_OVERVIEW];
  if (!composed) {
    const [title, overview] = c.all([["headline", r.lead?.title], ["text", r.overview]], r.leadItemId);
    return { lead: r.lead && title ? { title, leadParagraph: overview ?? "" } : null, overview };
  }
  const [title, ...titles] = c.all([["headline", r.lead?.title, r.leadItemId], ...composed.named.map((n) => ["headline", n.title, n.itemId] as const)]);
  if (titles.some((text) => !text || needsEnglish(text))) return { lead: null, overview: null };
  const overview = composedOverview(r.kind, composed.count, titles as string[]);
  return { lead: r.lead && title ? { title, leadParagraph: overview } : null, overview };
}

/** Only the issue title and lead appear on its share image. */
export const reportHeading: Overlay<ReportDetail> = (r, c) => ({ ...r, ...front(r, c), title: issueTitle(r, c) });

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
  let headline: string | null = null;
  let leadParagraph: string | null = null;
  if (composed) {
    const [title, ...titles] = c.all([["headline", r.headline, r.leadItemId], ...composed.named.map((n) => ["headline", n.title, n.itemId] as const)]);
    if (titles.every((text) => text && !needsEnglish(text))) [headline, leadParagraph] = [title ?? null, composedOverview(kind, composed.count, titles as string[])];
  } else {
    [headline, leadParagraph] = c.all([["headline", r.headline], ["text", r.leadParagraph]], r.leadItemId);
  }
  return {
    ...r,
    headline: headline ?? null,
    leadParagraph: leadParagraph ?? null,
    sections: r.sections.map((s) => ({
      ...(s.key ? { key: s.key } : {}),
      label: kind === "daily" ? c.one("headline", sectionLabelIn(s.label, "en", s.key)) || "News" : c.one("headline", s.label),
      items: s.items.map((i) => ({ ...i, title: c.one("headline", i.title, i.id) })).filter((i) => i.title),
    })),
  };
});

export const report: Overlay<ReportDetail> = async (r, c) => {
  const { lead, overview } = front(r, c);
  const sections = r.sections.map((s) => ({
    ...s,
    label: r.kind === "daily" ? c.one("headline", sectionLabelIn(s.label, "en", s.key)) || "News" : c.one("headline", s.label),
    summary: c.one("text", s.summary),
    items: s.items.map((x) => citation(x, c)).filter((x) => x.title),
  }));
  return {
    ...r,
    title: issueTitle(r, c),
    lead,
    overview,
    highlights: r.highlights.map((x) => citation(x, c)).filter((x) => x.title),
    sections,
    flashes: r.flashes.map((x) => citation(x, c)).filter((x) => x.title),
    cover: r.cover && { ...r.cover, caption: c.one("headline", r.cover.caption) },
    mentions: await c.mentions([lead?.leadParagraph, overview, ...sections.flatMap((s) => [s.summary, ...s.items.map((i) => i.summary)])]),
  };
};

export const reportIndex: Overlay<ReportIndexResponse> = (r, c) => ({ ...r, items: r.items.map((e) => ({ ...e, title: c.one("headline", e.title) })) });

export const reportNavigation: Overlay<ReportNavigationResponse> = (r, c) => ({ ...r, items: r.items.map((e) => ({ ...e, title: c.one("headline", e.title) })) });

export const reportLatest: Overlay<ReportLatestPage> = async (r, c) => ({
  index: r.index.map((e) => ({ ...e, title: c.one("headline", e.title) })),
  report: r.report && await report(r.report, c),
});

const historyCard = everyText<NonNullable<TopicSummary["history"]>>({ keep: ["aliases", "type"], names: ["name"] });
const historyCopy = everyText<TopicHistory>({ keep: ["url", "slug", "id"], names: ["name", "source"] });
export const topicHistory = (h: TopicHistory, c: Copy) => historyCopy({ ...h, related: h.related.map(historyLink) }, c);
export const topicActivity = everyText<TopicActivity>({ keep: ["kind", "id"], names: ["source"] });

const topicSummary = <S extends TopicSummary>(t: S, c: Copy): S => ({
  ...topicLink(t),
  ...(t.history ? { history: historyCard({ ...t.history, name: historyName(t.slug, t.history.name) }, c) } : {}),
  definition: topicDefinition(t.slug, t.definition, "en"),
  brand: t.brand ? { ...t.brand, monogram: monogramOf(topicName(t.slug, t.name, "en")) } : t.brand,
  latest: t.latest && { ...t.latest, title: c.one("headline", t.latest.title, t.latest.id) },
});

export const topics: Overlay<TopicsResponse> = (r, c) => ({ groups: r.groups.map(topicGroup), topics: r.topics.map((t) => topicSummary(t, c)) });

export const topicPage: Overlay<TopicPage> = (r, c) => {
  const localized = r.items.flatMap((item, index) => {
    const translated = feedItem(item, c);
    return translated.title ? [{ item: translated, row: r.rows?.[index] }] : [];
  });
  return {
    ...r,
    ...(r.history ? { history: topicHistory(r.history, c) } : {}),
    topic: { ...topicSummary(r.topic, c), groupName: TOPIC_GROUP_EN[r.topic.group]?.name ?? r.topic.groupName },
    items: localized.map(({ item }) => item),
    ...(r.rows && {
      rows: localized.map(({ item, row }) => ({
        anchorAt: row?.anchorAt ?? item.timelineAt, group: row?.group ?? null,
        ...(row?.developments ? { developments: row.developments.map((entry) => groupReport(entry, c)).filter((entry) => entry.title) } : {}),
      })),
    }),
  };
};

export const suggestions: Overlay<SearchSuggestions> = (r, c) => ({
  topics: r.topics.map(topicLink),
  hot: r.hot.map((h) => ({ ...h, title: c.one("headline", h.title) })),
});

/** The about page's figures: its river of source names and the latest picks. */
export const stats: Overlay<SiteStats> = (r, c) => ({
  ...r,
  sampleSources: r.sampleSources.map((s) => ({ ...s, name: c.one("name", s.name) })),
  latest: r.latest.map((l) => ({ ...l, title: c.one("headline", l.title, l.id), source: c.one("name", l.source) })),
});

/** Starred items: each one's title and summary today, and its source's name. */
export const availability: Overlay<Record<string, ItemAvailability>> = (r, c) => Object.fromEntries(Object.entries(r).map(([id, a]) => {
  const [title, summary] = c.all([["headline", a.title], ["text", a.summary]], id);
  return [id, {
    ...a,
    ...(a.title !== undefined ? { title, summary } : {}),
    ...(a.sourceName !== undefined ? { sourceName: c.one("name", a.sourceName) } : {}),
  }];
}));

// Reader APIs and MCP share the same localized editorial copy. Source IDs remain stable.
/** Who reads a v1 answer: a program (JSON) or an agent (the Markdown and the MCP tools' text). */
export type V1Reader = "json" | "text";

const v1Source = <S extends { name: string }>(s: S, c: Copy, by: V1Reader): S => ({ ...s, name: v1Name(s.name, c, by) });
const v1Name = (name: string, c: Copy, by: V1Reader) => c.one("name", by === "text" ? publicSourceName(name) : name);
const v1Entry = <E extends { id?: string | null; title: string; summary?: string | null; source: { name: string } }>(e: E, c: Copy, by: V1Reader): E => ({
  ...e, title: c.one("headline", e.title, e.id), ...(e.summary !== undefined ? { summary: c.one("text", e.summary, e.id) } : {}), source: v1Source(e.source, c, by),
});

/** v1 items and search results. */
export const v1Items = (by: V1Reader) => <R extends { items: V1ItemPayload[] }>(r: R, c: Copy): R => ({
  ...r, items: r.items.map((i) => ({ ...v1Entry(i, c, by), reason: c.one("text", i.reason, i.id) })).filter((i) => i.title),
});

type V1Hot = Awaited<ReturnType<typeof v1HotTopics>>;
export const v1Hot = (by: V1Reader): Overlay<V1Hot> => (r, c) => {
  const items = r.items.map((t) => ({ ...t, title: c.one("headline", t.title, t.id), source: v1Source(t.source, c, by), sourceNames: t.sourceNames.map((n) => v1Name(n, c, by)) })).filter((t) => t.title);
  return { ...r, items, count: items.length };
};

type V1Story = NonNullable<Awaited<ReturnType<typeof v1Story>>>;
export const v1StoryAnswer = (by: V1Reader): Overlay<V1Story> => (r, c) => {
  const s = r.story;
  const neighbour = <N extends { title: string }>(n: N): N => ({ ...n, title: c.one("headline", n.title) });
  return {
    ...r,
    story: {
      ...s, title: c.one("headline", s.title) || c.one("headline", s.latest) || "Story briefing pending", latest: c.one("headline", s.latest), digest: c.one("text", s.digest),
      reports: s.reports.map((x) => v1Entry(x, c, by)).filter((x) => x.title), storyline: s.storyline.map(neighbour).filter((n) => n.title), related: s.related.map(neighbour).filter((n) => n.title),
    },
  };
};

export const v1DailyAnswer = (by: V1Reader): Overlay<V1DailyResponse> => (r, c) => {
  const d = r.report;
  return {
    ...r,
    report: {
      ...d,
      lead: d.lead && c.ready([["headline", d.lead.title], ["text", d.lead.leadParagraph]])
        ? { title: c.one("headline", d.lead.title), leadParagraph: c.one("text", d.lead.leadParagraph) } : null,
      sections: d.sections.map((s) => {
        const next = { ...s, label: c.one("headline", sectionLabelIn(s.label, "en", s[SECTION_KEY])) || "News", items: s.items.map((i) => v1Entry(i, c, by)).filter((i) => i.title && (!("summary" in i) || i.summary)) };
        if (s[SECTION_KEY]) next[SECTION_KEY] = s[SECTION_KEY];
        return next;
      }),
      flashes: d.flashes.map((i) => v1Entry(i, c, by)).filter((i) => i.title),
      highlights: d.highlights.map((i) => v1Entry(i, c, by)).filter((i) => i.title && i.summary),
    },
  };
};

/** The Agent daily reads its body and the notes about related developments from the same translations. */
type DailyWithNotes = NonNullable<Awaited<ReturnType<typeof dailyWithNotes>>>;
export const v1DailyWithNotes = (by: V1Reader): Overlay<DailyWithNotes> => async (daily, c) => ({
  ...daily,
  body: await v1DailyAnswer(by)(daily.body, c),
  notes: by === "json" ? daily.notes : new Map([...daily.notes].map(([key, n]) => [
    key, { ...n, related: n.related.map((x) => ({ ...x, title: c.one("headline", x.title) })) },
  ])),
});

/** A weekly or monthly; an overview composed by rule is said in English from the titles it names, as on its page. */
export const v1PeriodAnswer = (kind: "weekly" | "monthly", by: V1Reader): Overlay<V1PeriodResponse> => (r, c) => {
  const p = r.report;
  const composed = p[COMPOSED_OVERVIEW];
  let overview = c.one("text", p.overview);
  if (composed) {
    const titles = composed.named.map((n) => c.one("headline", n.title));
    if (titles.every((text) => text && !needsEnglish(text))) overview = composedOverview(kind, composed.count, titles);
  }
  return {
    ...r,
    report: {
      ...p, headline: c.one("headline", p.headline), overview,
      sections: p.sections.map((s) => ({ ...s, label: c.one("headline", s.label), summary: c.one("text", s.summary), items: s.items.map((i) => v1Entry(i, c, by)).filter((i) => i.title && (!("summary" in i) || i.summary)) })),
    },
  };
};

export const v1DailyIndex: Overlay<Awaited<ReturnType<typeof v1Dailies>>> = (r, c) => ({
  ...r, items: r.items.map((e) => ({ ...e, leadTitle: c.one("headline", e.leadTitle), leadParagraph: c.one("text", e.leadParagraph) })),
});

export const v1PeriodIndex: Overlay<Awaited<ReturnType<typeof v1Periods>>> = (r, c) => ({
  ...r, items: r.items.map((e) => ({ ...e, headline: c.one("headline", e.headline) })),
});

const LINK_KEYS = new Set(["aihot", "story", "api", "url", "link"]);

/**
 * Localize internal article, report and API links in a reader answer.
 */
export function editionLinks<T>(value: T, lang: Locale): T {
  const api = siteUrl("/api/v1/");
  const walk = (v: unknown, key: string): unknown => {
    if (typeof v === "string") {
      if (!LINK_KEYS.has(key)) return v;
      if (v.startsWith(api)) {
        const url = new URL(v);
        if (lang === "zh") url.searchParams.set("lang", lang);
        return url.href;
      }
      const base = siteUrl("");
      return v.startsWith(base + "/") ? base + localizePath(v.slice(base.length), lang) : v;
    }
    if (Array.isArray(v)) return v.map((x) => walk(x, key));
    if (v instanceof Map) return new Map([...v].map(([k, x]) => [k, walk(x, key)]));
    if (v && typeof v === "object") return Object.assign(Object.fromEntries(Object.entries(v).map(([k, x]) => [k, walk(x, k)])), symbolsOf(v));
    return v;
  };
  return walk(value, "") as T;
}

/** An object's symbol-keyed marks (COMPOSED_OVERVIEW), kept across editionLinks. */
const symbolsOf = (v: object) => Object.fromEntries(Object.getOwnPropertySymbols(v).map((k) => [k, (v as Record<symbol, unknown>)[k]]));

/** A v1 answer in English: its texts, then its links. */
export async function v1InEnglish<T>(value: T, overlay: Overlay<T>): Promise<T> {
  return editionLinks(await inEnglish(value, overlay), "en");
}

export function areTextsReady(texts: Iterable<string | null | undefined>, en: ReadonlyMap<string, string>): boolean {
  for (const text of texts) {
    if (needsEnglish(text) && !en.has(text)) return false;
  }
  return true;
}

/** Checks atomic English readiness against `english_copy` for a set of texts rendered via `c.all(...)`. */
export async function allEnglishReady(texts: Iterable<string | null | undefined>): Promise<boolean> {
  if (!ENGLISH) return false;
  const needed: string[] = [];
  for (const text of texts) if (needsEnglish(text)) needed.push(text);
  if (needed.length === 0) return true;
  return areTextsReady(needed, await englishOf(needed));
}

/** Atomic English copy fields for an item page (matching `itemDetail`). */
export function itemAtomicTexts(item: { title: string; summary: string | null; reason: string | null }): Array<string | null> {
  return [item.title, item.summary, item.reason];
}

/** Atomic English copy fields for a story page (matching `storyHeading`). */
export function storyAtomicTexts(s: { title: string; digest: string | null; summary: string | null; excerpt?: { text: string } | null }): Array<string | null | undefined> {
  return [s.title, s.digest, s.summary, s.excerpt?.text];
}

interface EnStoryArchiveItem {
  row: StoryArchiveIndexRow;
  title: string;
  summary: string | null;
  latestAt: Date | null;
}

/**
 * Filters indexable multi-source stories to those passing atomic English readiness (matching sitemap.ts
 * and /story/:publicId enIndexable) so /stories never shows untranslated Chinese titles or copy.
 */
async function readEnStoriesArchiveIndex(now: Date): Promise<EnStoryArchiveItem[]> {
  if (!ENGLISH) return [];
  const rows = await getStoriesArchiveIndex(now);
  if (rows.length === 0) return [];
  const ids = rows.map((r) => r.id);
  const texts = await storyTexts(ids, now);
  const needOrigin = ids.filter((id) => {
    const t = texts.get(id);
    return !t?.digest && !t?.summary;
  });
  const origins = needOrigin.length ? await storyOriginSummaries(needOrigin, now) : new Map<number, string>();
  const needed = new Set<string>();
  for (const r of rows) {
    const t = texts.get(r.id);
    const excerptText = origins.get(r.id) ?? null;
    for (const copy of storyAtomicTexts({ title: r.title, digest: t?.digest ?? null, summary: t?.summary ?? null, excerpt: excerptText ? { text: excerptText } : null })) {
      if (needsEnglish(copy)) needed.add(copy);
    }
  }
  const enMap = needed.size ? await englishOf(needed) : new Map<string, string>();
  const ready: EnStoryArchiveItem[] = [];
  for (const r of rows) {
    const t = texts.get(r.id);
    const excerptText = origins.get(r.id) ?? null;
    const atomic = storyAtomicTexts({ title: r.title, digest: t?.digest ?? null, summary: t?.summary ?? null, excerpt: excerptText ? { text: excerptText } : null });
    if (!areTextsReady(atomic, enMap)) continue;
    const enTitle = enMap.get(r.title) ?? r.title;
    if (needsEnglish(enTitle)) continue;
    const rawSummary = t?.digest ?? t?.summary ?? excerptText ?? null;
    const enSummary = rawSummary ? (enMap.get(rawSummary) ?? rawSummary) : null;
    if (enSummary && needsEnglish(enSummary)) continue;
    ready.push({
      row: r,
      title: enTitle,
      summary: cardText(enSummary, 600),
      latestAt: effectiveStoryLatestAt(r, t),
    });
  }
  return ready;
}

const enStoriesArchiveIndex = cached(() => readEnStoriesArchiveIndex(new Date()), {
  freshMs: 3 * 60_000, maxStaleMs: 5 * 60_000, listenHealthy: isCacheNotifyConnected,
});

/** Paginated archive of atomically EN-ready multi-source stories for /stories. */
export async function loadStoriesArchiveEn(page: number, now?: Date): Promise<StoriesArchiveResponse | null> {
  if (!Number.isInteger(page) || page < 1) return null;
  const ready = now ? await readEnStoriesArchiveIndex(now) : await enStoriesArchiveIndex.get();
  const pageCount = Math.max(1, Math.ceil(ready.length / STORIES_ARCHIVE_PAGE_SIZE));
  if (page > pageCount) return null;
  const at = now ?? new Date();
  const slice = ready.slice((page - 1) * STORIES_ARCHIVE_PAGE_SIZE, page * STORIES_ARCHIVE_PAGE_SIZE);
  const topicsMap = await storyTopicsByStoryId(slice.map((s) => s.row.id), at);
  const entries: StoryArchiveEntry[] = slice.map((item) => ({
    publicId: item.row.publicId,
    title: item.title,
    summary: item.summary,
    status: archiveStoryStatus(item.latestAt, at.getTime()),
    sourceCount: item.row.sourceCount,
    reportCount: item.row.reportCount,
    firstReportAt: item.row.firstReportAt?.toISOString() ?? null,
    latestAt: item.latestAt?.toISOString() ?? null,
    topics: (topicsMap.get(item.row.id) ?? []).map(topicLink),
  }));
  return {
    entries,
    page,
    pageCount,
    pageSize: STORIES_ARCHIVE_PAGE_SIZE,
    total: ready.length,
    latestAt: entries[0]?.latestAt ?? ready[0]?.latestAt?.toISOString() ?? null,
  };
}

/** Last page of the English multi-source stories archive (always >= 1). */
export async function storiesArchiveLastPageEn(now?: Date): Promise<number> {
  const ready = now ? await readEnStoriesArchiveIndex(now) : await enStoriesArchiveIndex.get();
  return Math.max(1, Math.ceil(ready.length / STORIES_ARCHIVE_PAGE_SIZE));
}

/** Atomic English copy fields for a report page (matching `front`, `issueTitle` and `reportTitle`). */
export function reportAtomicTexts(r: ReportDetail): Array<string | null | undefined> {
  const texts: Array<string | null | undefined> = [];
  if (r.kind !== "daily") {
    const defaultTitle = reportIssueName(SITE.name, r.kind, r.key);
    if (r.title !== defaultTitle) texts.push(r.title);
  }
  if (r.kind === "daily") {
    texts.push(r.lead?.title, r.lead?.leadParagraph);
    if (!r.lead?.title?.trim()) {
      const entries = new Set(r.sections.flatMap((s) => s.items.map((i) => i.itemId)));
      const fallback = r.highlights.find((item) => item.available && entries.has(item.itemId));
      if (fallback) texts.push(fallback.title, fallback.summary);
    }
  } else {
    const composed = (r as ReportDetail & { [COMPOSED_OVERVIEW]?: ComposedOverview })[COMPOSED_OVERVIEW];
    if (composed) {
      texts.push(r.lead?.title, ...composed.named.map((n) => n.title));
    } else {
      texts.push(r.lead?.title, r.overview);
    }
  }
  return texts;
}

registerLocalCacheInvalidator((scope) => {
  if (matchesCacheScope(scope, ["lists"])) enStoriesArchiveIndex.clear();
});
