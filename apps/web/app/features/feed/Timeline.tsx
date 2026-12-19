// The 精选 home's day-grouped feed: a time rail with cards on desktop, rows under grey day bars on phones.
// Keeps its place across back navigation and loads further pages. There is no "new items" prompt:
// readers refresh for the latest head — on phones also by tapping the tab again. The paged lists
// (DayList) share its day header and rows.
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useLocation, useNavigation } from "react-router";
import { Collapse } from "../../components/ui/Presence";
import { ToggleChip } from "../../components/ui/Controls";
import type { TimelineCard, TimelineFilters, TimelineResponse } from "@aihot/contracts/site";
import { FeedDate } from "./FeedCalendar";
import { FeedItem } from "./FeedItem";
import { IconChevronDown } from "../../components/icons";
import { SITE } from "@aihot/site";
import { EmptyState } from "../../components/ui/Page";
import { byDay, formatCount, readerDayLabel, weekdayLong, weekdayShort, useLocalClock, useReaderToday } from "../../lib/format";
import { apiIn, useLocale, useT } from "../../lib/i18n";
import { FeedEnd, newEntries, useFeedState } from "./FeedPaging";
import { MOTION } from "../../lib/motion";
import { getReadIds, markRead, setUnreadOnly, useReadSet, useUnreadOnly } from "../../lib/local-state";
import { filterParams, listPath } from "../../lib/seo";

// A loaded page's cards rise in one after another, this far apart, the later ones together.
const STAGGER_MS = 30;
const STAGGER_MAX = 8;

/** What this browser has read, now. */
const readNow = () => new Set(getReadIds());

/** Sticky below the phone bar. Only the two feeds offer date navigation and folding. */
export function DayHeader({ day, today, count, collapsed, onToggle, aside, asideOnPhone = true, calendar = false }: {
  day: string; today: string | null; count: number | null; collapsed?: boolean; onToggle?: () => void;
  aside?: React.ReactNode; asideOnPhone?: boolean; calendar?: boolean;
}) {
  const t = useT();
  const locale = useLocale();
  const date = readerDayLabel(day, today, locale);
  const items = count === null ? null : t(<><span className="num">{count}</span> 条</>, <><span className="num">{formatCount(count, "en")}</span> {count === 1 ? "item" : "items"}</>);
  const bar = useRef<HTMLDivElement>(null);
  function toggle() {
    // When folded from deep inside a section, keep the header where the reader pressed it.
    const header = bar.current;
    const section = header?.closest("section");
    if (!collapsed && header && section) {
      const delta = section.getBoundingClientRect().top - header.getBoundingClientRect().top;
      if (delta < -1) window.scrollBy({ top: delta, behavior: "instant" });
    }
    onToggle?.();
  }
  return (
    <div ref={bar} className={`bleed sticky top-[var(--bar-h)] z-20 has-[[role=dialog]]:z-[35] flex items-center gap-2 max-[375px]:gap-1 bg-daybar text-ui-caption-lg text-ink-4 lg:mx-0 lg:h-11 lg:gap-3 lg:bg-bg lg:px-0 lg:text-ui-label ${calendar ? "h-11" : "h-9"}`}>
      {calendar ? <FeedDate day={day} today={today} label={date} /> : (
        <h2 className="whitespace-nowrap text-ui-body-sm font-bold text-ink lg:text-ui-heading-sm lg:font-semibold"><time dateTime={day}>{date}</time></h2>
      )}
      <span className="lg:hidden max-[375px]:[a+&]:hidden">{weekdayShort(day, locale)}</span>
      <span className="ml-auto flex items-center gap-1 lg:hidden">
        {asideOnPhone && aside}
        {items !== null && <span>{items}</span>}
      </span>
      {onToggle && (
        <button type="button" onClick={toggle} aria-expanded={!collapsed}
          aria-label={collapsed ? t(`展开${date}`, `Expand ${date}`) : t(`收起${date}`, `Collapse ${date}`)}
          className="grid size-11 shrink-0 place-items-center rounded-full hover:bg-bg-sunk hover:text-ink lg:size-7 touch:size-11">
          <IconChevronDown size={16} className={`turn ${collapsed ? "-rotate-90" : ""}`} />
        </button>
      )}
      <span className="hidden lg:inline">{weekdayLong(day, locale)}{items !== null && <> · {items}</>}</span>
      {aside && <span className="ml-auto hidden text-ui-caption lg:inline">{aside}</span>}
    </div>
  );
}

interface TimelineRow {
  key: string;
  at: string;
  delay?: number;
  content: React.ReactNode;
}

/** One sticky marker per consecutive minute. Its containing block extends through the
 * last card of the run, including cards appended on the next page. */
export function TimelineRows({ rows }: { rows: TimelineRow[] }) {
  const clock = useLocalClock();
  // Scrolling can move a card under a stationary mouse. Light a secondary dot
  // only on actual pointer movement, and release it as soon as the list moves.
  const hovered = useRef<HTMLLIElement | null>(null);
  const clearHover = useCallback(() => {
    if (hovered.current) delete hovered.current.dataset.highlight;
    hovered.current = null;
    window.removeEventListener("scroll", clearHover);
  }, []);
  useEffect(() => clearHover, [clearHover]);
  function highlight(event: React.PointerEvent<HTMLLIElement>) {
    if (event.pointerType !== "mouse") return;
    const row = event.currentTarget;
    if (!(event.target instanceof Element && event.target.closest("article"))) return clearHover();
    if (hovered.current === row) return;
    clearHover();
    hovered.current = row;
    row.dataset.highlight = "";
    window.addEventListener("scroll", clearHover, { passive: true, once: true });
  }
  const runs: { minute: string; entries: TimelineRow[] }[] = [];
  for (const row of rows) {
    const minute = clock.time(row.at);
    const last = runs.at(-1);
    if (last?.minute === minute) last.entries.push(row);
    else runs.push({ minute, entries: [row] });
  }
  return (
    <div className="lg:pt-1">
      {runs.map(({ minute, entries }, run) => (
        <div key={entries[0]!.key} className="relative">
          <div className={`pointer-events-none absolute left-0 top-0 z-[1] hidden w-[86px] lg:block ${run === runs.length - 1 ? "bottom-0" : "bottom-3"}`}>
            <div className="sticky top-[calc(var(--bar-h)+2.75rem)] h-[41px] pt-[17px]">
              <time dateTime={entries[0]!.at} className="mono block text-ui-caption-lg font-semibold leading-6 text-ink-3">{minute}</time>
              {/* Redraw just the rail above the pinned dot so passing dots merge into it. */}
              {entries.length > 1 && <span aria-hidden="true" className="absolute left-[68.5px] top-0 h-[29px] w-[13px] bg-bg before:mx-auto before:block before:h-full before:w-px before:bg-line-strong" />}
              <span aria-hidden="true" className="absolute left-[71.5px] top-[25.5px] size-[7px] rounded-full bg-accent shadow-[0_0_0_4px_var(--bg)]" />
            </div>
          </div>
          <ol>
            {entries.map(({ key, at, delay, content }, index) => {
              const last = key === rows.at(-1)!.key;
              return (
                <li key={key} data-card-key={key}
                  onPointerMove={index > 0 ? highlight : undefined} onPointerLeave={index > 0 ? clearHover : undefined}
                  className={`group/row bleed touch:has-[a:active]:bg-bg-sunk/70 lg:mx-0 lg:px-0 lg:touch:has-[a:active]:bg-transparent ${delay !== undefined ? "animate-fade-up" : ""}`}
                  style={delay !== undefined ? { animationDelay: `${delay}ms` } : undefined}>
                  <div className={`relative grid grid-cols-[minmax(0,1fr)] py-3.5 lg:py-0 lg:pl-[86px] ${last ? "" : "border-b border-line-soft lg:border-b-0 lg:pb-3"}`}>
                    {!last && <span aria-hidden="true" className="absolute -bottom-[29px] left-[74.5px] top-[29px] hidden w-px bg-line-strong lg:block" />}
                    {index > 0 && (
                      <span className="absolute left-[72.5px] top-[26.5px] hidden size-[5px] rounded-full bg-line-strong shadow-[0_0_0_4px_var(--bg)] transition-[scale,background-color] group-data-highlight/row:scale-[1.4] group-data-highlight/row:bg-accent lg:block">
                        <time className="sr-only" dateTime={at}>{minute}</time>
                      </span>
                    )}
                    {content}
                  </div>
                </li>
              );
            })}
          </ol>
        </div>
      ))}
    </div>
  );
}

export function Timeline({ initial, filters }: { initial: TimelineResponse; filters: TimelineFilters }) {
  const t = useT();
  const api = apiIn("/timeline", useLocale());
  const location = useLocation();
  const navigation = useNavigation();
  const readSet = useReadSet();
  const unreadOnly = useUnreadOnly();
  const { state, setState, toggleDay } = useFeedState(initial);
  const { list } = state;
  const [readBefore, setReadBefore] = useState<Set<string> | null>(null);
  const [freshKeys, setFreshKeys] = useState<Set<string>>(() => new Set());
  const freshTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(freshTimer.current), []);

  function append(page: TimelineResponse, reset: boolean) {
    if (page.nextCursor === list.nextCursor) throw new Error("Timeline cursor did not advance");
    if (reset) {
      setState(prev => ({ ...prev, list: page, collapsed: [] }));
      return;
    }
    const added = newEntries(list.cards, page.cards, card => card.key);
    setFreshKeys(new Set(added.map(card => card.key)));
    clearTimeout(freshTimer.current);
    freshTimer.current = setTimeout(() => setFreshKeys(new Set()), STAGGER_MS * STAGGER_MAX + MOTION.move + 100);
    setState(prev => ({
      ...prev,
      list: {
        ...page, cards: [...prev.list.cards, ...added],
        dayCountAnchors: { ...prev.list.dayCountAnchors, ...page.dayCountAnchors },
      },
    }));
  }

  const clock = useLocalClock();
  const today = useReaderToday();
  // 只看未读 hides cards read in this browser: an ordinary card by its own id, a reading group by any
  // of its selected reports, so a read representative does not hide the unread reports behind it.
  // A group kept that way is not drawn as read; its expansion marks which reports are unread.
  // What it hides is what had been read when the list opened (or was refreshed, or the filter turned on): a card
  // read on this visit stays where it is, drawn as read, so opening one (in this tab or a new one) does not pull
  // the list from under the reader. Coming back to the list is a new visit: the report just read is gone.
  useEffect(() => setReadBefore(readNow()), [initial]);
  const hidden = readBefore ?? readSet;
  const unreadVisible = useCallback(
    (card: TimelineCard) => !hidden.has(card.item.id) || (card.group?.memberIds?.some((id) => !hidden.has(id)) ?? false),
    [hidden],
  );
  const unreadMember = (card: TimelineCard) => card.group?.memberIds?.some((id) => !readSet.has(id)) ?? false;
  const days = useMemo(
    () => byDay(unreadOnly ? list.cards.filter(unreadVisible) : list.cards, (c) => c.anchorAt, clock.date),
    [list.cards, unreadOnly, unreadVisible, clock],
  );

  const dayCounts = useMemo(() => {
    const counts = new Map<string, number>();
    for (const anchors of Object.values(list.dayCountAnchors ?? {})) {
      for (const anchor of anchors) {
        const day = clock.date(anchor);
        counts.set(day, (counts.get(day) ?? 0) + 1);
      }
    }
    return counts;
  }, [list.dayCountAnchors, clock]);

  let order = 0;
  const unreadToggle = (
    <ToggleChip on={unreadOnly} onToggle={() => { if (!unreadOnly) setReadBefore(readNow()); setUnreadOnly(!unreadOnly); }}>
      {t("只看未读", "Unread only")}
    </ToggleChip>
  );
  // Another category or tag on the way: the list it replaces dims until the new one is in, if it takes a moment
  // (a switch that lands at once does not flash).
  const switching = navigation.state === "loading" && !!navigation.location && navigation.location.pathname === location.pathname && navigation.location.search !== location.search;
  return (
    <div className={`relative transition-opacity ${switching ? "opacity-55 delay-150" : ""}`}>
      {/* Desktop puts it on the first date row; phones, and a list the filter left empty, keep its own row. */}
      <div className={`mb-2 flex justify-end ${days.length ? "lg:hidden" : ""}`}>{unreadToggle}</div>

      {days.length === 0 && filters.day && <DayHeader calendar day={filters.day.date} today={today} count={0} />}
      {days.length === 0 && !list.nextCursor && (
        <div className="lg:card">
          {filters.day && !list.cards.length ? (
            <EmptyState title={t("当天没有符合筛选条件的精选", "No matching picks on this date")}>{t("请选择其他日期或更换筛选条件。", "Try another date or change your filters.")}</EmptyState>
          ) : unreadOnly ? (
            <EmptyState title={t("没有未读的精选内容", "No unread top picks")}>{t("关掉「只看未读」可以看到全部内容。", "Turn off “Unread only” to see everything.")}</EmptyState>
          ) : (
            <EmptyState title={t("这个筛选下还没有精选内容", "No top picks match this filter yet")}>{t("换个类别看看，或者去全部动态里找找。", `Try another category, or browse All ${SITE.subject} News.`)}</EmptyState>
          )}
        </div>
      )}

      {days.map(({ day, entries: cards }, dayIndex) => {
        const collapsed = state.collapsed.includes(day);
        // The server counts whole days; with the filter on, only the visible cards count.
        const count = unreadOnly ? cards.length : (dayCounts.get(day) ?? cards.length);
        return (
          <section key={day} aria-label={day} className="lg:mb-1">
            <DayHeader calendar day={day} today={today} count={count} collapsed={collapsed} onToggle={() => toggleDay(day)} aside={dayIndex === 0 ? unreadToggle : undefined} asideOnPhone={false} />
            <Collapse open={!collapsed}>
              <TimelineRows rows={cards.map(c => ({
                key: c.key,
                at: c.anchorAt,
                delay: freshKeys.has(c.key) ? Math.min(order++, STAGGER_MAX) * STAGGER_MS : undefined,
                content: <FeedItem item={c.item} group={c.group} developments={c.developments} filters={filters} read={readSet.has(c.item.id) && !(unreadOnly && unreadMember(c))} onOpen={markRead} at={c.anchorAt} />,
              }))} />
            </Collapse>
          </section>
        );
      })}

      <FeedEnd<TimelineResponse>
        url={list.nextCursor ? listPath(api, { ...filterParams(filters), cursor: list.nextCursor }) : null}
        resetUrl={listPath(api, filterParams(filters))}
        initial={initial} empty={!days.length} onPage={append}
      />
    </div>
  );
}
