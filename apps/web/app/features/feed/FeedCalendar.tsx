import { useState } from "react";
import { useLocation, useSearchParams } from "react-router";
import { addDays, longDateEn, monthRange } from "@aihot/contracts/time";
import { IconChevronLeft, IconChevronRight } from "../../components/icons";
import { Sheet } from "../../components/ui/Sheet";
import { pagePath, useT } from "../../lib/i18n";
import { Link, useNavigate } from "../../lib/link";
import { feedListPath } from "../../lib/seo";

// Use each local midnight independently. On a clock change, the day need not last 24 hours.
function dayOffset(day: string) {
  const offset = (date: string) => (Date.parse(date + "T00:00:00Z") - Date.parse(date + "T00:00:00")) / 60_000;
  const start = offset(day);
  const end = offset(addDays(day, 1));
  return start === end ? String(start) : `${start},${end}`;
}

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
  const [month, setMonth] = useState(day.slice(0, 7));
  const { start, end } = monthRange(month)!;
  const first = new Date(start + "T00:00:00Z").getUTCDay();
  const weekdays = t(["日", "一", "二", "三", "四", "五", "六"], ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"]);
  const arrow = "grid size-11 place-items-center rounded-full text-ink-2 hover:bg-bg-sunk disabled:opacity-30";
  const shortcut = "h-11 flex-1 rounded-full bg-accent-soft text-ui-label font-medium text-accent hover:underline";
  return (
    <Sheet open centered title={title} onClose={close}>
      <div className="px-4">
        <div className="mb-2 flex gap-2">
          <button type="button" className={shortcut} onClick={() => choose(today)}>{t("今天", "Today")}</button>
          <button type="button" className={shortcut} onClick={() => choose(addDays(today, -1))}>{t("昨天", "Yesterday")}</button>
        </div>
        <div className="flex items-center justify-between">
          <button type="button" aria-label={t("上个月", "Previous month")} className={arrow} onClick={() => setMonth(addDays(start, -1).slice(0, 7))}>
            <IconChevronLeft size={18} />
          </button>
          <span aria-live="polite" className="text-ui-body font-semibold text-ink">
            {t(`${month.slice(0, 4)}年${Number(month.slice(5))}月`, longDateEn(month))}
          </span>
          <button type="button" aria-label={t("下个月", "Next month")} className={arrow} disabled={month >= today.slice(0, 7)}
            onClick={() => setMonth(addDays(end, 1).slice(0, 7))}>
            <IconChevronRight size={18} />
          </button>
        </div>
        <div className="grid grid-cols-7 text-center">
          {weekdays.map(name => <span key={name} className="py-2 text-ui-caption text-ink-4">{name}</span>)}
          {Array.from({ length: Number(end.slice(-2)) }, (_, i) => {
            const date = addDays(start, i);
            return (
              <button type="button" key={date} style={i === 0 ? { gridColumnStart: first + 1 } : undefined}
                aria-label={date} aria-pressed={date === day} aria-current={date === today ? "date" : undefined}
                disabled={date > today} onClick={() => choose(date)}
                className={`num mx-auto h-11 w-full max-w-11 rounded-full text-ui-body-sm disabled:text-ink-4 disabled:opacity-50 ${date === day ? "bg-ink font-semibold text-bg" : "text-ink enabled:hover:bg-bg-sunk aria-[current=date]:font-bold aria-[current=date]:text-accent"}`}>
                {i + 1}
              </button>
            );
          })}
        </div>
      </div>
    </Sheet>
  );
}
