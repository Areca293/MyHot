import { useEffect, useState } from "react";
import { useLocation, useSearchParams } from "react-router";
import { FEED_COUNT_BATCH } from "@aihot/contracts/site";
import { addDays } from "@aihot/contracts/time";
import { apiIn, pagePath, useLocale } from "../../lib/i18n";
import { filterParams, listPath, readFilters } from "../../lib/seo";

// Use each local midnight independently. On a clock change, the day need not last 24 hours.
export function dayOffset(day: string) {
  const offset = (date: string) => (Date.parse(date + "T00:00:00Z") - Date.parse(date + "T00:00:00")) / 60_000;
  const start = offset(day);
  const end = offset(addDays(day, 1));
  return start === end ? String(start) : `${start},${end}`;
}

// Each feed remounts on a filter change. Request only newly encountered local days,
// including when a restored list spans more than one batch.
export function useFeedCounts(dates: string[]) {
  const [counts, setCounts] = useState<Record<string, number>>({});
  const all = pagePath(useLocation().pathname) === "/all";
  const [params] = useSearchParams();
  const api = apiIn("/feed-counts", useLocale());
  const missing = [...new Set(dates)].filter(date => counts[date] === undefined).slice(0, FEED_COUNT_BATCH);
  const url = missing.length ? listPath(api, {
    ...filterParams({ ...readFilters(params), day: undefined }),
    mode: all ? "all" : "selected",
    q: all ? params.get("q")?.trim().slice(0, 200) : null,
    tab: all && params.get("tab") === "relevance" ? "relevance" : null,
    days: missing.map(date => date + ":" + dayOffset(date)).join(";"),
  }) : null;

  useEffect(() => {
    if (!url) return;
    const controller = new AbortController();
    async function load() {
      const response = await fetch(url!, { signal: controller.signal });
      if (!response.ok) return;
      const batch = await response.json() as Record<string, number>;
      if (!controller.signal.aborted) setCounts(prev => ({ ...prev, ...batch }));
    }
    // A missing count is unknown. Never show a failed lookup as an empty day.
    void load().catch(() => {});
    return () => controller.abort();
  }, [url]);
  return counts;
}
