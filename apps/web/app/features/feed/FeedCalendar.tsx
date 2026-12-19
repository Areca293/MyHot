import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { useLocation, useSearchParams } from "react-router";
import { addDays, longDateEn, monthRange } from "@aihot/contracts/time";
import { IconChevronLeft, IconChevronRight } from "../../components/icons";
import { isPhone } from "../../components/shell/screens";
import { pagePath, useLocale, useT } from "../../lib/i18n";
import { useNavigate } from "../../lib/link";
import { feedListPath } from "../../lib/seo";
import { dayOffset, useFeedCounts } from "./feed-counts";

const SHORT_MONTHS_EN = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

export function FeedDate({ day, today, label }: { day: string; today: string | null; label: string }) {
  const t = useT();
  const base = pagePath(useLocation().pathname);
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  const title = t("选择日期", "Choose date");
  const anchor = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const id = useId();
  useEffect(() => {
    if (!open) return;
    function outside(e: Event) {
      if (!anchor.current?.contains(e.target as Node)) setOpen(false);
    }
    document.addEventListener("pointerdown", outside);
    document.addEventListener("focusin", outside);
    return () => {
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("focusin", outside);
    };
  }, [open]);
  function choose(date: string) {
    setOpen(false);
    const tabReset = base === "/all" ? { tab: null } : {};
    if (today && date === today) {
      navigate(feedListPath(base, params, { day: null, offset: null, page: null, ...tabReset }));
      return;
    }
    navigate(feedListPath(base, params, { day: date, offset: dayOffset(date), page: null, ...tabReset }));
  }
  return (
    <div ref={anchor} className="relative" onKeyDown={e => {
      if (open && e.key === "Escape") {
        e.preventDefault();
        setOpen(false);
        trigger.current?.focus({ preventScroll: true });
      }
    }}>
      <h2>
        <button ref={trigger} type="button" aria-haspopup="dialog" aria-expanded={open} aria-controls={open ? id : undefined}
          title={title} onClick={() => setOpen(!open)}
          className="h-11 whitespace-nowrap text-ui-body-sm font-bold text-ink hover:text-accent aria-expanded:text-accent lg:text-ui-heading-sm lg:font-semibold">
          {label}
        </button>
      </h2>
      {open && today && <Calendar id={id} day={day} today={today} title={title} choose={choose} close={() => setOpen(false)} />}
    </div>
  );
}

function Calendar({ id, day, today, title, choose, close }: {
  id: string; day: string; today: string; title: string; choose: (date: string) => void; close: () => void;
}) {
  const t = useT();
  const locale = useLocale();
  const [month, setMonth] = useState(day.slice(0, 7));
  const [view, setView] = useState<"days" | "months" | "years">("days");
  const [decade, setDecade] = useState(() => Math.floor(Number(day.slice(0, 4)) / 10) * 10);
  const panel = useRef<HTMLDivElement>(null);
  const swipe = useRef<{ x: number; y: number } | null>(null);
  // Stay attached to the sticky date bar. Prefer below, flipping only near the foot
  // of the viewport. A short screen scrolls the calendar independently.
  useLayoutEffect(() => {
    const box = panel.current!;
    const position = () => {
      const { top, bottom } = box.parentElement!.getBoundingClientRect();
      const bar = Number.parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--bar-h"));
      const foot = window.innerHeight - (isPhone() ? 62 : 0);
      if (bottom <= bar || top >= foot) return close();
      const above = top - bar - 12;
      const below = foot - bottom - 12;
      const flip = below < box.scrollHeight && above > below;
      box.style.top = flip ? "auto" : "calc(100% + 4px)";
      box.style.bottom = flip ? "calc(100% + 4px)" : "auto";
      box.style.maxHeight = Math.max(0, flip ? above : below) + "px";
    };
    position();
    window.addEventListener("resize", position);
    window.addEventListener("scroll", position, { passive: true });
    return () => {
      window.removeEventListener("resize", position);
      window.removeEventListener("scroll", position);
    };
  }, [close, month, view]);

  // When stepping between views, keep keyboard focus inside the new grid.
  useLayoutEffect(() => {
    const box = panel.current!;
    const choice = box.querySelector<HTMLButtonElement>('button[aria-pressed="true"]')
      ?? box.querySelector<HTMLButtonElement>("button[aria-pressed]:enabled");
    choice?.focus({ preventScroll: true });
    box.scrollTop = choice ? Math.max(0, choice.offsetTop + choice.offsetHeight - box.clientHeight) : 0;
  }, [view]);

  const year = Number(month.slice(0, 4));
  const latest = today.slice(0, 7);
  const thisYear = Number(today.slice(0, 4));
  const latestDecade = Math.floor(thisYear / 10) * 10;
  const { start, end } = monthRange(month)!;
  const firstDow = new Date(start + "T00:00:00Z").getUTCDay();
  const daysInMonth = Number(end.slice(-2));
  const totalCells = Math.ceil((firstDow + daysInMonth) / 7) * 7;
  const cells = Array.from({ length: totalCells }, (_, i) => addDays(start, i - firstDow));
  const counts = useFeedCounts(view === "days" ? cells.filter(date => date <= today) : []);
  const weekdays = t(["日", "一", "二", "三", "四", "五", "六"], ["SU", "MO", "TU", "WE", "TH", "FR", "SA"]);
  const monthFullName = (value: string) => t(`${Number(value.slice(5))}月`, longDateEn(value).split(" ")[0]!);
  const monthShortName = (value: string) => t(`${Number(value.slice(5))}月`, SHORT_MONTHS_EN[Number(value.slice(5)) - 1]!);
  const yearName = (value: number) => t(`${value}年`, String(value));
  const emptyLabel = t("当天没有消息", "No news on this date");

  const atStart = view === "years" ? decade <= 0 : view === "months" ? year <= 1 : month <= "0001-01";
  const atEnd = view === "years" ? decade >= latestDecade : view === "months" ? year >= thisYear : month >= latest;
  function move(direction: 1 | -1) {
    if (direction === 1 ? atEnd : atStart) return;
    if (view === "years") setDecade(decade + direction * 10);
    else if (view === "months") selectYear(year + direction);
    else setMonth(addDays(direction > 0 ? end : start, direction).slice(0, 7));
  }
  function selectYear(value: number) {
    const clamped = Math.max(1, Math.min(thisYear, value));
    const next = String(clamped).padStart(4, "0") + month.slice(4);
    setMonth(next > latest ? latest : next);
  }
  function drillUp() {
    if (view === "days") setView("months");
    else if (view === "months") {
      setDecade(Math.floor(year / 10) * 10);
      setView("years");
    }
  }
  function finishSwipe(event: React.TouchEvent) {
    const startPoint = swipe.current;
    swipe.current = null;
    if (!startPoint || event.touches.length) return;
    const touch = event.changedTouches[0]!;
    const dx = touch.clientX - startPoint.x;
    if (Math.abs(dx) >= 48 && Math.abs(dx) > 2 * Math.abs(touch.clientY - startPoint.y)) move(dx < 0 ? 1 : -1);
  }
  function moveFocus(e: React.KeyboardEvent<HTMLDivElement>) {
    const columns = view === "days" ? 7 : view === "months" ? 3 : 4;
    const steps: Record<string, number> = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -columns, ArrowDown: columns };
    const step = steps[e.key];
    if (!step || !(e.target instanceof HTMLButtonElement) || !e.target.hasAttribute("aria-pressed")) return;
    e.preventDefault();
    const buttons = Array.from(e.currentTarget.querySelectorAll<HTMLButtonElement>("button[aria-pressed]"));
    buttons[buttons.indexOf(e.target) + step]?.focus();
  }

  const arrow = "grid size-10 shrink-0 place-items-center rounded-control text-ink-2 hover:bg-bg-sunk";
  const option = "num h-12 rounded-control text-ui-body-sm transition-colors aria-pressed:bg-accent aria-pressed:font-semibold aria-pressed:text-accent-contrast disabled:cursor-default disabled:text-ink-4 disabled:opacity-40";
  const decadeRange = `${Math.max(1, decade)} - ${decade + 9}`;

  return (
    <div ref={panel} id={id} role="dialog" aria-label={title} onKeyDown={moveFocus}
      onTouchStart={e => {
        const touch = e.touches[0]!;
        swipe.current = e.touches.length === 1 ? { x: touch.clientX, y: touch.clientY } : null;
      }} onTouchEnd={finishSwipe} onTouchCancel={() => { swipe.current = null; }}
      className="absolute left-0 z-50 w-[320px] max-w-[calc(100vw-var(--gutter-l)-var(--gutter-r))] overflow-y-auto overscroll-contain rounded-tile border border-line bg-raised p-2.5 text-ink shadow-[var(--shadow-pop)]">
      <div className="mb-1 flex items-center justify-between border-b border-line-soft pb-1.5">
        {atStart ? <span className="size-10 shrink-0" aria-hidden="true" /> : (
          <button type="button" className={arrow} onClick={() => move(-1)}
            aria-label={view === "years" ? t("前十年", "Previous decade") : view === "months" ? t("上一年", "Previous year") : t("上个月", "Previous month")}>
            <IconChevronLeft size={18} />
          </button>
        )}
        <div aria-live="polite" className="flex items-center justify-center">
          {view === "years" ? (
            <span className="num inline-flex h-10 items-center px-3 text-ui-body font-semibold text-ink">{decadeRange}</span>
          ) : (
            <button type="button" onClick={drillUp}
              className="inline-flex h-10 items-center gap-1 rounded-control px-3 text-ui-body hover:bg-bg-sunk">
              {view === "months" ? (
                <span className="num font-semibold text-ink">{yearName(year)}</span>
              ) : locale === "zh" ? (
                <>
                  <span className="num text-ink-3">{yearName(year)}</span>
                  <span className="font-semibold text-ink">{monthFullName(month)}</span>
                </>
              ) : (
                <>
                  <span className="font-semibold text-ink">{monthFullName(month)},</span>
                  <span className="num text-ink-3">{year}</span>
                </>
              )}
            </button>
          )}
        </div>
        {atEnd ? <span className="size-10 shrink-0" aria-hidden="true" /> : (
          <button type="button" className={arrow} onClick={() => move(1)}
            aria-label={view === "years" ? t("后十年", "Next decade") : view === "months" ? t("下一年", "Next year") : t("下个月", "Next month")}>
            <IconChevronRight size={18} />
          </button>
        )}
      </div>

      {view === "years" ? (
        <div className="mt-1.5 grid grid-cols-4 gap-1">
          {Array.from({ length: 12 }, (_, i) => decade - 1 + i).map(value => {
            const otherDecade = value < decade || value > decade + 9;
            const disabled = value < 1 || value > thisYear;
            const selected = year === value;
            const tone = selected ? "" : otherDecade ? "text-ink-4 enabled:hover:bg-bg-sunk" : "text-ink enabled:hover:bg-bg-sunk";
            return (
              <button type="button" key={value} className={`${option} ${tone}`} disabled={disabled} aria-pressed={selected}
                onClick={() => { selectYear(value); setView("months"); }}>
                {value > 0 ? yearName(value) : ""}
              </button>
            );
          })}
        </div>
      ) : view === "months" ? (
        <div className="mt-1.5 grid grid-cols-3 gap-1">
          {Array.from({ length: 12 }, (_, i) => month.slice(0, 5) + String(i + 1).padStart(2, "0")).map(value => (
            <button type="button" key={value} className={`${option} text-ink enabled:hover:bg-bg-sunk`} disabled={value > latest} aria-pressed={month === value}
              onClick={() => { setMonth(value); setView("days"); }}>
              {monthShortName(value)}
            </button>
          ))}
        </div>
      ) : (
        <div className="grid grid-cols-7 gap-0.5 text-center">
          {weekdays.map(name => <span key={name} className="py-1.5 text-ui-caption-sm font-medium text-ink-4">{name}</span>)}
          {cells.map(date => {
            const otherMonth = date.slice(0, 7) !== month;
            const future = date > today;
            const selected = date === day;
            const isToday = date === today;
            const count = counts[date];
            const empty = count === 0;
            const hint = future || count === undefined ? undefined : empty ? emptyLabel : t(`${count} 条`, `${count} ${count === 1 ? "item" : "items"}`);
            const color = future
              ? "text-ink-4 opacity-40 cursor-default"
              : selected
                ? "bg-accent font-semibold text-accent-contrast"
                : isToday
                  ? "font-semibold text-accent hover:bg-bg-sunk"
                  : otherMonth || empty
                    ? "text-ink-4 hover:bg-bg-sunk"
                    : "text-ink hover:bg-bg-sunk";
            return (
              <button type="button" key={date}
                aria-label={date} aria-pressed={selected} aria-current={isToday ? "date" : undefined}
                title={hint} disabled={future} onClick={() => choose(date)}
                className={`num mx-auto h-9 w-full rounded-control text-ui-body-sm transition-colors ${color}`}>
                {Number(date.slice(-2))}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}
