import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { useLocation, useSearchParams } from "react-router";
import { addDays, longDateEn, monthRange } from "@aihot/contracts/time";
import { IconChevronDown, IconChevronLeft, IconChevronRight } from "../../components/icons";
import { isPhone } from "../../components/shell/screens";
import { pagePath, useLocale, useT } from "../../lib/i18n";
import { Link, useNavigate } from "../../lib/link";
import { feedListPath } from "../../lib/seo";
import { dayOffset, useFeedCounts } from "./feed-counts";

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
    navigate(feedListPath(base, params, { day: date, offset: dayOffset(date) }));
  }
  return (
    <>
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
      {params.has("day") && (
        <Link to={feedListPath(base, params, { day: null, offset: null })} rel="nofollow"
          className="inline-flex h-11 items-center whitespace-nowrap text-ui-caption-lg text-accent hover:underline">
          {t("全部日期", "All dates")}
        </Link>
      )}
    </>
  );
}

function Calendar({ id, day, today, title, choose, close }: {
  id: string; day: string; today: string; title: string; choose: (date: string) => void; close: () => void;
}) {
  const t = useT();
  const locale = useLocale();
  const [month, setMonth] = useState(day.slice(0, 7));
  const [view, setView] = useState<"days" | "months" | "years">("days");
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

  // When stepping from year to month to day, keep keyboard focus inside the new grid.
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
  const [lastYear, setLastYear] = useState(thisYear);
  const { start, end } = monthRange(month)!;
  const first = new Date(start + "T00:00:00Z").getUTCDay();
  const dates = Array.from({ length: Number(end.slice(-2)) }, (_, i) => addDays(start, i));
  const counts = useFeedCounts(view === "days" ? dates.filter(date => date <= today) : []);
  const weekdays = t(["日", "一", "二", "三", "四", "五", "六"], ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"]);
  const monthName = (value: string) => t(`${Number(value.slice(5))}月`, longDateEn(value).split(" ")[0]!);
  const yearName = (value: number) => t(`${value}年`, String(value));
  const emptyLabel = t("当天没有消息", "No news on this date");

  const atStart = view === "years" ? lastYear <= 12 : view === "months" ? year <= 1 : month <= "0001-01";
  const atEnd = view === "years" ? lastYear >= thisYear : view === "months" ? year >= thisYear : month >= latest;
  function move(direction: 1 | -1) {
    if (direction === 1 ? atEnd : atStart) return;
    if (view === "years") setLastYear(lastYear + direction * 12);
    else if (view === "months") selectYear(year + direction);
    else setMonth(addDays(direction > 0 ? end : start, direction).slice(0, 7));
  }
  function selectYear(value: number) {
    const next = String(value).padStart(4, "0") + month.slice(4);
    setMonth(next > latest ? latest : next);
  }
  function finishSwipe(event: React.TouchEvent) {
    const start = swipe.current;
    swipe.current = null;
    if (!start || event.touches.length) return;
    const touch = event.changedTouches[0]!;
    const dx = touch.clientX - start.x;
    if (Math.abs(dx) >= 48 && Math.abs(dx) > 2 * Math.abs(touch.clientY - start.y)) move(dx < 0 ? 1 : -1);
  }
  function moveFocus(e: React.KeyboardEvent<HTMLDivElement>) {
    const columns = view === "days" ? 7 : 3;
    const steps: Record<string, number> = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -columns, ArrowDown: columns };
    const step = steps[e.key];
    if (!step || !(e.target instanceof HTMLButtonElement) || !e.target.hasAttribute("aria-pressed")) return;
    e.preventDefault();
    const buttons = Array.from(e.currentTarget.querySelectorAll<HTMLButtonElement>("button[aria-pressed]"));
    buttons[buttons.indexOf(e.target) + step]?.focus();
  }
  const arrow = "grid size-11 place-items-center rounded-full text-ink-2 hover:bg-bg-sunk disabled:opacity-30";
  const heading = "inline-flex h-11 items-center gap-1 rounded-full px-2 text-ui-body font-semibold text-ink hover:bg-bg-sunk";
  const option = "num h-14 rounded-tile text-ui-body-sm text-ink hover:bg-bg-sunk aria-pressed:bg-accent-soft aria-pressed:font-semibold aria-pressed:text-accent disabled:text-ink-4 disabled:opacity-50";
  const yearButton = (
    <button type="button" className={heading} onClick={() => {
      setLastYear(thisYear - Math.floor((thisYear - year) / 12) * 12);
      setView("years");
    }}>
      {yearName(year)} <IconChevronDown size={14} />
    </button>
  );
  return (
    <div ref={panel} id={id} role="dialog" aria-label={title} onKeyDown={moveFocus}
      onTouchStart={e => {
        const touch = e.touches[0]!;
        swipe.current = e.touches.length === 1 ? { x: touch.clientX, y: touch.clientY } : null;
      }} onTouchEnd={finishSwipe} onTouchCancel={() => { swipe.current = null; }}
      className="absolute left-0 z-50 w-[328px] max-w-[calc(100vw-var(--gutter-l)-var(--gutter-r))] overflow-y-auto overscroll-contain rounded-tile border border-line bg-raised p-2 text-ink shadow-[var(--shadow-pop)]">
      <div className="flex items-center justify-between">
        <button type="button" className={arrow} onClick={() => move(-1)}
          disabled={atStart}
          aria-label={view === "years" ? t("前十二年", "Previous 12 years") : view === "months" ? t("上一年", "Previous year") : t("上个月", "Previous month")}>
          <IconChevronLeft size={18} />
        </button>
        <div aria-live="polite" className="flex items-center text-ui-body font-semibold text-ink">
          {view === "years" ? `${lastYear - 11} – ${lastYear}` : (
            <>
              {locale === "zh" && yearButton}
              {view === "days" && (
                <button type="button" className={heading} onClick={() => setView("months")}>
                  {monthName(month)} <IconChevronDown size={14} />
                </button>
              )}
              {locale === "en" && yearButton}
            </>
          )}
        </div>
        <button type="button" className={arrow} onClick={() => move(1)}
          disabled={atEnd}
          aria-label={view === "years" ? t("后十二年", "Next 12 years") : view === "months" ? t("下一年", "Next year") : t("下个月", "Next month")}>
          <IconChevronRight size={18} />
        </button>
      </div>
      {view === "years" ? (
        <div className="mt-2 grid grid-cols-3 gap-1">
          {Array.from({ length: 12 }, (_, i) => lastYear - 11 + i).map(value => (
            <button type="button" key={value} className={option} disabled={value < 1} aria-pressed={year === value}
              onClick={() => { selectYear(value); setView("months"); }}>
              {yearName(value)}
            </button>
          ))}
        </div>
      ) : view === "months" ? (
        <div className="mt-2 grid grid-cols-3 gap-1">
          {Array.from({ length: 12 }, (_, i) => month.slice(0, 5) + String(i + 1).padStart(2, "0")).map(value => (
            <button type="button" key={value} className={option} disabled={value > latest} aria-pressed={month === value}
              onClick={() => { setMonth(value); setView("days"); }}>
              {monthName(value)}
            </button>
          ))}
        </div>
      ) : (
        <div className="grid grid-cols-7 text-center">
          {weekdays.map(name => <span key={name} className="py-2 text-ui-caption text-ink-4">{name}</span>)}
          {dates.map((date, i) => {
            const count = counts[date];
            const empty = count === 0;
            const hint = count === undefined ? undefined : empty ? emptyLabel : t(`${count} 条`, `${count} ${count === 1 ? "item" : "items"}`);
            const color = empty ? "text-ink-4 hover:bg-bg-sunk aria-pressed:bg-bg-sunk aria-pressed:ring-1 aria-pressed:ring-line-strong"
              : date === day ? "bg-ink font-semibold text-bg" : "text-ink enabled:hover:bg-bg-sunk aria-[current=date]:font-bold aria-[current=date]:text-accent";
            return (
              <button type="button" key={date} style={i === 0 ? { gridColumnStart: first + 1 } : undefined}
                aria-label={date} aria-pressed={date === day} aria-current={date === today ? "date" : undefined}
                title={hint} disabled={date > today} onClick={() => choose(date)}
                className={`num mx-auto h-10 w-full max-w-10 rounded-full text-ui-body-sm disabled:text-ink-4 disabled:opacity-50 ${color}`}>
                {i + 1}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}
