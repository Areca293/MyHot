// The 精选 home's day-grouped feed: a time rail with cards on desktop, rows under grey day bars on phones.
// Keeps its place across back navigation and loads further pages. There is no "new items" prompt:
// readers refresh for the latest head — on phones also by tapping the tab again. The paged lists
// (DayList) share its day header and slot.
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useLocation, useNavigation } from "react-router";
import { Collapse } from "../../components/ui/Presence";
import { ToggleChip } from "../../components/ui/Controls";
import type { TimelineCard, TimelineFilters, TimelineResponse } from "@aihot/contracts/site";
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

/**
 * Sticky day header under the phone bar: a quiet row on desktop, a grey full-width bar on phones. `aside`
 * ends the row; on phones it sits beside the count unless `asideOnPhone` is false (a control: there the
 * whole bar is the fold button).
 */
export function DayHeader({ day, today, count, collapsed, onToggle, aside, asideOnPhone = true }: { day: string; today: string | null; count: number | null; collapsed?: boolean; onToggle?: () => void; aside?: React.ReactNode; asideOnPhone?: boolean }) {
  const t = useT();
  const locale = useLocale();
  const date = readerDayLabel(day, today, locale);
  const weekday = weekdayLong(day, locale);
  const short = weekdayShort(day, locale);
  const items = (n: number) => t(<><span className="num">{n}</span> 条</>, <><span className="num">{formatCount(n, "en")}</span> {n === 1 ? "item" : "items"}</>);
  const fold = collapsed ? t(`展开${date}`, `Expand ${date}`) : t(`收起${date}`, `Collapse ${date}`);
  const phoneRow = (
    <>
      <span className="text-ui-body-sm font-bold text-ink">{date}</span>
      <span className="text-ui-caption-lg text-ink-4">{short}</span>
      <span className="ml-auto flex items-center gap-1 text-ui-caption-lg text-ink-4">
        {asideOnPhone && aside}
        {count !== null && <span>{items(count)}</span>}
        {onToggle && <IconChevronDown size={15} className={`turn ${collapsed ? "-rotate-90" : ""}`} />}
      </span>
    </>
  );
  return (
    <div className="bleed sticky top-[var(--bar-h)] z-20 bg-daybar lg:mx-0 lg:bg-bg lg:px-0">
      {/* Phones: a full-width day bar; on the timeline the whole bar folds the day. */}
      {onToggle ? (
        <button type="button" onClick={onToggle} aria-expanded={!collapsed} aria-label={fold} className="flex h-11 w-full items-center gap-2 text-left lg:hidden">
          {phoneRow}
        </button>
      ) : (
        <div className="flex h-9 items-center gap-2 lg:hidden">{phoneRow}</div>
      )}
      {/* Desktop: date text shares the page's left edge, regardless of how many digits it has. */}
      <div className="hidden h-11 items-center gap-3 lg:flex">
        <h2>
          {onToggle ? (
            <button type="button" onClick={onToggle} aria-expanded={!collapsed} className="whitespace-nowrap text-left text-ui-heading-sm font-semibold leading-6 text-ink">
              {date}
            </button>
          ) : (
            <time dateTime={day} className="whitespace-nowrap text-ui-heading-sm font-semibold leading-6 text-ink">{date}</time>
          )}
        </h2>
        {onToggle ? (
          <button
            type="button"
            onClick={onToggle}
            aria-expanded={!collapsed}
            aria-label={fold}
            className="grid size-6 place-items-center justify-self-center rounded-full text-ink-4 transition-colors hover:bg-bg-sunk hover:text-ink touch:size-11"
          >
            <IconChevronDown size={14} className={`turn ${collapsed ? "-rotate-90" : ""}`} />
          </button>
        ) : null}
        <span className="text-ui-label text-ink-4">
          {weekday}
          {count !== null && (
            <>
              {" · "}
              {items(count)}
            </>
          )}
        </span>
        {aside && <span className="ml-auto text-ui-caption text-ink-4">{aside}</span>}
      </div>
    </div>
  );
}

/**
 * One dated slot: the time, the rail (desktop) and the item. As on the original timeline, the rail is a
 * 1px line from this node's centre to the next one's, so the day reads as one continuous thread.
 */
export function TimelineSlot({ at, sameTime = false, children, fresh = false, delay = 0, dataKey }: { at: string; sameTime?: boolean; children: React.ReactNode; fresh?: boolean; delay?: number; dataKey?: string }) {
  const clock = useLocalClock();
  return (
    <li
      data-card-key={dataKey}
      className={`group/slot bleed touch:has-[a:active]:bg-bg-sunk/70 lg:mx-0 lg:px-0 lg:touch:has-[a:active]:bg-transparent ${fresh ? "animate-fade-up" : ""}`}
      style={fresh ? { animationDelay: `${delay}ms` } : undefined}
    >
      {/* Phones: the row without the rail (the item shows its time); a hairline between rows. */}
      <div className="grid grid-cols-[minmax(0,1fr)] border-b border-line-soft py-3.5 group-last/slot:border-b-0 lg:grid-cols-[64px_22px_minmax(0,1fr)] lg:border-b-0 lg:py-0 lg:pb-3 lg:group-last/slot:pb-0">
        {sameTime ? (
          <span className="hidden lg:block">
            <time dateTime={at} className="sr-only">{clock.time(at)}</time>
          </span>
        ) : (
          <time dateTime={at} className="mono hidden text-ink-3 lg:block lg:pt-[17px] lg:text-ui-caption-lg lg:font-semibold lg:leading-6">
            {clock.time(at)}
          </time>
        )}
        <span aria-hidden="true" className="relative hidden lg:block">
          <span className="absolute -bottom-[41px] left-[10.5px] top-[29px] w-px bg-line-strong group-last/slot:hidden" />
          <span
            className={sameTime
              ? "absolute left-[8.5px] top-[26.5px] size-[5px] rounded-full bg-line-strong shadow-[0_0_0_4px_var(--bg)] transition-[scale,background-color] group-hover/slot:scale-[1.2] group-hover/slot:bg-accent"
              : "absolute left-[7.5px] top-[25.5px] size-[7px] rounded-full bg-accent shadow-[0_0_0_4px_var(--bg)] transition-transform group-hover/slot:scale-[1.15]"}
          />
        </span>
        {children}
      </div>
    </li>
  );
}

export function Timeline({ initial, filters }: { initial: TimelineResponse; filters: TimelineFilters }) {
  const t = useT();
  const api = apiIn("/timeline", useLocale());
  const location = useLocation();
  const navigation = useNavigation();
  const readSet = useReadSet();
  const unreadOnly = useUnreadOnly();
  const [state, setState] = useFeedState(initial);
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

  const toggleDay = (day: string) => {
    // Folded from inside (its date bar stuck at the top), the day is first brought back to its start, so the bar
    // stays where the reader pressed it and the days after rise to meet it.
    if (!state.collapsed.includes(day)) {
      const section = document.querySelector<HTMLElement>(`section[aria-label="${day}"]`);
      const bar = section?.firstElementChild;
      if (section && bar instanceof HTMLElement) {
        const top = section.getBoundingClientRect().top;
        const stuck = bar.getBoundingClientRect().top;
        if (top < stuck - 1) window.scrollTo({ top: window.scrollY + top - stuck, behavior: "instant" });
      }
    }
    setState((s) => ({ ...s, collapsed: s.collapsed.includes(day) ? s.collapsed.filter((d) => d !== day) : [...s.collapsed, day] }));
  };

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

      {days.length === 0 && !list.nextCursor && (
        <div className="lg:card">
          {unreadOnly ? (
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
            <DayHeader day={day} today={today} count={count} collapsed={collapsed} onToggle={() => toggleDay(day)} aside={dayIndex === 0 ? unreadToggle : undefined} asideOnPhone={false} />
            <Collapse open={!collapsed}>
                <ol className="lg:pt-1">
                  {cards.map((c, index) => {
                    const fresh = freshKeys.has(c.key);
                    const delay = fresh ? Math.min(order++, STAGGER_MAX) * STAGGER_MS : 0;
                    const sameTime = index > 0 && clock.time(c.anchorAt) === clock.time(cards[index - 1]!.anchorAt);
                    return (
                      <TimelineSlot key={c.key} dataKey={c.key} at={c.anchorAt} sameTime={sameTime} fresh={fresh} delay={delay}>
                        <FeedItem item={c.item} group={c.group} developments={c.developments} filters={filters} read={readSet.has(c.item.id) && !(unreadOnly && unreadMember(c))} onOpen={markRead} at={c.anchorAt} />
                      </TimelineSlot>
                    );
                  })}
                </ol>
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
