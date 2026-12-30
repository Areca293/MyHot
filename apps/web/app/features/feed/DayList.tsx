// A page of reports grouped by local day with the same rail and rows as the home timeline
// (全部动态, topics, search results).
import { Collapse } from "../../components/ui/Presence";
import { IntentLink } from "../../components/ui/IntentLink";
import { useMemo } from "react";
import type { FeedItemSummary, TopicPageRow } from "@aihot/contracts/site";
import { IconChevronRight } from "../../components/icons";
import { byDay, useLocalClock, useReaderToday } from "../../lib/format";
import { markRead, useReadSet } from "../../lib/local-state";
import { DayHeader, TimelineRows } from "./Timeline";
import { useFeedCounts } from "./feed-counts";
import { FeedItem } from "./FeedItem";
import { useT } from "../../lib/i18n";

export function DayList({ items, rows, folding, headerAside, phoneShare, tagTopics, currentTopicSlug, fields }: {
  items: FeedItemSummary[];
  folding?: { collapsed: string[]; toggleDay: (key: string) => void };
  /** Each item's row, as home folds it (topic pages): placed by the row's time, with its counts and developments. */
  rows?: TopicPageRow[];
  headerAside?: React.ReactNode;
  phoneShare?: React.ReactNode;
  tagTopics?: Record<string, string>;
  currentTopicSlug?: string;
  fields?: string[];
}) {
  const readSet = useReadSet();
  const clock = useLocalClock();
  const today = useReaderToday();
  const days = useMemo(() => byDay(items.map((it, i) => {
    const row = rows?.[i];
    return { it, row, at: row?.anchorAt ?? it.timelineAt };
  }), (entry) => entry.at, clock.date), [items, rows, clock]);
  const counts = useFeedCounts(folding && today ? days.map(({ day }) => day) : []);
  const seen = new Map<string, number>();
  return (
    <div>
      {days.map(({ day, entries: list }, i) => {
        // Relevance can split a day into several runs; chronological prepends keep each day's key stable.
        const occ = seen.get(day) ?? 0;
        seen.set(day, occ + 1);
        const key = occ ? `${day}:${occ}` : day;
        const collapsed = folding?.collapsed.includes(key);
        const cards = (
          <TimelineRows rows={list.map(({ it, row, at }) => ({
            key: it.id,
            at,
            content: <FeedItem item={it} group={row?.group} developments={row?.developments} read={readSet.has(it.id)} onOpen={markRead} showTags tagTopics={tagTopics} currentTopicSlug={currentTopicSlug} fields={fields} at={at} />,
          }))} />
        );
        return (
          <section key={key} aria-label={day}>
            <DayHeader day={day} today={today} count={counts[day] ?? null} aside={i === 0 ? headerAside : undefined} phoneShare={i === 0 ? phoneShare : undefined}
              calendar={!!folding} collapsed={collapsed} onToggle={folding ? () => folding.toggleDay(key) : undefined} />
            {folding ? <Collapse open={!collapsed}>{cards}</Collapse> : cards}
          </section>
        );
      })}
    </div>
  );
}

/**
 * Numbered pages (the list stays crawlable), with previous / next at the ends. Phones show previous,
 * "2 / 50" and next as large buttons; the numbers stay in the page for crawlers.
 */
export function Pagination({ page, pageCount, href, archiveJumps }: { page: number; pageCount: number; href: (p: number) => string; archiveJumps?: boolean }) {
  const t = useT();
  if (pageCount <= 1) return null;
  // At either end of a long archive, use the three spare number slots to jump into its middle.
  const jumps = archiveJumps && pageCount > 12 && (page === 1 || page === pageCount)
    ? [1, 2, 3].map((quarter) => Math.round(pageCount * quarter / 4)) : [];
  const pages = [...new Set([1, pageCount, ...jumps, page - 2, page - 1, page, page + 1, page + 2].filter((p) => p >= 1 && p <= pageCount))].sort((a, b) => a - b);
  const btn = "inline-flex h-9 min-w-9 items-center justify-center rounded-full px-2.5 transition-colors touch:h-11 touch:min-w-11";
  return (
    <nav aria-label={t("分页", "Pages")} className="mt-6 flex flex-wrap items-center justify-center gap-3 lg:gap-1">
      {page > 1 && (
        <IntentLink to={href(page - 1)} className={`${btn} h-11 border border-line-strong bg-surface px-5 text-ui-body-sm text-ink-2 active:bg-bg-sunk lg:h-9 touch:h-11 lg:px-3 lg:text-ui-label lg:text-ink-3 lg:hover:border-ink-4 lg:hover:text-ink`}>
          {t("上一页", "Previous")}
        </IntentLink>
      )}
      <span className="num px-1 text-ui-label text-ink-4 lg:hidden">
        {page} / {pageCount}
      </span>
      {pages.map((p, i) => (
        <span key={p} className="hidden items-center gap-1 lg:flex">
          {i > 0 && p - pages[i - 1]! > 1 && <span className="px-0.5 text-ink-4">…</span>}
          <IntentLink
            to={href(p)}
            aria-current={p === page ? "page" : undefined}
            className={`num ${btn} text-ui-label ${p === page ? "bg-ink font-semibold text-bg" : "text-ink-3 hover:bg-bg-sunk hover:text-ink"}`}
          >
            {p}
          </IntentLink>
        </span>
      ))}
      {page < pageCount && (
        <IntentLink to={href(page + 1)} className={`${btn} h-11 gap-0.5 border border-line-strong bg-surface px-5 text-ui-body-sm text-ink-2 active:bg-bg-sunk lg:h-9 touch:h-11 lg:px-3 lg:text-ui-label lg:text-ink-3 lg:hover:border-ink-4 lg:hover:text-ink`}>
          {t("下一页", "Next")} <IconChevronRight size={14} />
        </IntentLink>
      )}
    </nav>
  );
}
