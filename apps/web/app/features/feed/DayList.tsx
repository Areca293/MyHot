// A page of reports grouped by local day with the same rail and rows as the home timeline
// (全部动态, topics, search results).
import { Collapse } from "../../components/ui/Presence";
import { IntentLink } from "../../components/ui/IntentLink";
import { useMemo } from "react";
import type { FeedItemSummary, TopicPageRow } from "@aihot/contracts/site";
import { IconChevronRight } from "../../components/icons";
import { byDay, useLocalClock, useReaderToday } from "../../lib/format";
import { markRead, useReadSet } from "../../lib/local-state";
import { DayHeader, TimelineSlot } from "./Timeline";
import { FeedItem } from "./FeedItem";
import { useT } from "../../lib/i18n";

export function DayList({ items, rows, folding, todayCount: fixedTodayCount = null, todayCountAnchors, headerAside, tagTopics, currentTopicSlug }: {
  items: FeedItemSummary[];
  folding?: { collapsed: string[]; toggleDay: (key: string) => void };
  /** Each item's row, as home folds it (topic pages): placed by the row's time, with its counts and developments. */
  rows?: TopicPageRow[];
  todayCount?: number | null;
  todayCountAnchors?: number[];
  headerAside?: React.ReactNode;
  tagTopics?: Record<string, string>;
  currentTopicSlug?: string;
}) {
  const readSet = useReadSet();
  const clock = useLocalClock();
  const today = useReaderToday();
  const days = useMemo(() => byDay(items.map((it, i) => {
    const row = rows?.[i];
    return { it, row, at: row?.anchorAt ?? it.timelineAt };
  }), (entry) => entry.at, clock.date), [items, rows, clock]);
  const todayCount = useMemo(() => today && todayCountAnchors
    ? todayCountAnchors.filter((anchor) => clock.date(anchor) === today).length : fixedTodayCount, [today, clock, todayCountAnchors, fixedTodayCount]);
  return (
    <div>
      {days.map(({ day, entries: list }, i) => {
        // Relevance can split a day into several runs. Each run folds independently.
        const key = `${day}:${i}`;
        const collapsed = folding?.collapsed.includes(key);
        const cards = (
          <ol className="lg:pt-1">
            {list.map(({ it, row, at }, index) => (
              <TimelineSlot key={it.id} dataKey={it.id} at={at} sameTime={index > 0 && clock.time(at) === clock.time(list[index - 1]!.at)}>
                <FeedItem item={it} group={row?.group} developments={row?.developments} read={readSet.has(it.id)} onOpen={markRead} showTags tagTopics={tagTopics} currentTopicSlug={currentTopicSlug} at={at} />
              </TimelineSlot>
            ))}
          </ol>
        );
        return (
          <section key={key} aria-label={day}>
            <DayHeader day={day} today={today} count={day === today ? todayCount : null} aside={i === 0 ? headerAside : undefined}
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
export function Pagination({ page, pageCount, href }: { page: number; pageCount: number; href: (p: number) => string }) {
  const t = useT();
  if (pageCount <= 1) return null;
  const pages = [...new Set([1, pageCount, page - 2, page - 1, page, page + 1, page + 2].filter((p) => p >= 1 && p <= pageCount))].sort((a, b) => a - b);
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
