import { useState } from "react";
import { useLocation, useSearchParams } from "react-router";
import { addDays, longDateEn, monthRange } from "@aihot/contracts/time";
import { IconChevronDown, IconChevronLeft, IconChevronRight } from "../../components/icons";
import { Sheet } from "../../components/ui/Sheet";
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
  function choose(date: string) {
    setOpen(false);
    navigate(feedListPath(base, params, { day: date, offset: dayOffset(date) }));
  }
  return (
    <>
      <h2>
        <button type="button" aria-haspopup="dialog" aria-expanded={open} title={title} onClick={() => setOpen(true)}
          className="h-11 whitespace-nowrap text-ui-body-sm font-bold text-ink hover:text-accent lg:text-ui-heading-sm lg:font-semibold">
          {label}
        </button>
      </h2>
      {params.has("day") && (
        <Link to={feedListPath(base, params, { day: null, offset: null })} rel="nofollow"
          className="inline-flex h-11 items-center whitespace-nowrap text-ui-caption-lg text-accent hover:underline">
          {t("全部日期", "All dates")}
        </Link>
      )}
      {open && today && <Calendar day={day} today={today} title={title} choose={choose} close={() => setOpen(false)} />}
    </>
  );
}

function Calendar({ day, today, title, choose, close }: {
  day: string; today: string; title: string; choose: (date: string) => void; close: () => void;
}) {
  const t = useT();
  const locale = useLocale();
  const [month, setMonth] = useState(day.slice(0, 7));
  const [view, setView] = useState<"days" | "months" | "years">("days");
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

  function move(direction: 1 | -1) {
    if (view === "years") setLastYear(lastYear + direction * 12);
    else if (view === "months") selectYear(year + direction);
    else setMonth(addDays(direction > 0 ? end : start, direction).slice(0, 7));
  }
  function selectYear(value: number) {
    const next = String(value).padStart(4, "0") + month.slice(4);
    setMonth(next > latest ? latest : next);
  }
  const arrow = "grid size-11 place-items-center rounded-full text-ink-2 hover:bg-bg-sunk disabled:opacity-30";
  const heading = "inline-flex h-11 items-center gap-1 rounded-full px-2 text-ui-body font-semibold text-ink hover:bg-bg-sunk";
  const option = "num h-11 rounded-full text-ui-body-sm text-ink hover:bg-bg-sunk aria-pressed:bg-ink aria-pressed:text-bg disabled:text-ink-4 disabled:opacity-50";
  const yearButton = (
    <button type="button" className={heading} onClick={() => {
      setLastYear(thisYear - Math.floor((thisYear - year) / 12) * 12);
      setView("years");
    }}>
      {yearName(year)} <IconChevronDown size={14} />
    </button>
  );
  return (
    <Sheet open centered title={title} onClose={close}>
      <div className="px-4">
        <div className="flex items-center justify-between">
          <button type="button" className={arrow} onClick={() => move(-1)}
            disabled={view === "years" ? lastYear <= 12 : view === "months" ? year <= 1 : month <= "0001-01"}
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
            disabled={view === "years" ? lastYear >= thisYear : view === "months" ? year >= thisYear : month >= latest}
            aria-label={view === "years" ? t("后十二年", "Next 12 years") : view === "months" ? t("下一年", "Next year") : t("下个月", "Next month")}>
            <IconChevronRight size={18} />
          </button>
        </div>
        {view === "years" ? (
          <div className="mt-2 grid grid-cols-3 gap-1">
            {Array.from({ length: 12 }, (_, i) => lastYear - 11 + i).map(value => (
              <button type="button" key={value} className={option} disabled={value < 1} aria-pressed={year === value}
                onClick={() => { selectYear(value); setView("days"); }}>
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
              const empty = counts[date] === 0;
              const color = empty ? "text-ink-4 hover:bg-bg-sunk aria-pressed:bg-bg-sunk aria-pressed:ring-1 aria-pressed:ring-line-strong"
                : date === day ? "bg-ink font-semibold text-bg" : "text-ink enabled:hover:bg-bg-sunk aria-[current=date]:font-bold aria-[current=date]:text-accent";
              return (
                <button type="button" key={date} style={i === 0 ? { gridColumnStart: first + 1 } : undefined}
                  aria-label={date} aria-pressed={date === day} aria-current={date === today ? "date" : undefined}
                  title={empty ? emptyLabel : undefined} disabled={date > today} onClick={() => choose(date)}
                  className={`num mx-auto h-11 w-full max-w-11 rounded-full text-ui-body-sm disabled:text-ink-4 disabled:opacity-50 ${color}`}>
                  {i + 1}
                </button>
              );
            })}
          </div>
        )}
      </div>
    </Sheet>
  );
}
