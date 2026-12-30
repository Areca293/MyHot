import type { SearchSuggestions } from "@aihot/contracts/site";
import { topicName } from "@aihot/contracts/taxonomy";
import { normalizeTopic } from "../topics/identity";
import { topicsInNav } from "../../components/shell/nav";
import { Collapse } from "../../components/ui/Presence";
import { Link } from "../../lib/link";
import { addRecentSearch, clearRecentSearches, useRecentSearches } from "../../lib/local-state";
import { listPath } from "../../lib/seo";
import { useLocale, useT } from "../../lib/i18n";

const RANK_COLOR = ["text-rank-1", "text-rank-2", "text-rank-3"];

export default function SearchLists({ more, keep, searchText = "" }: { more: SearchSuggestions | null; keep: Record<string, string | null>; searchText?: string }) {
  const locale = useLocale();
  const t = useT();
  const recent = useRecentSearches();
  const query = normalizeTopic(searchText);
  const subject = query && more?.topics.find(topic =>
    [topic.slug, ...topic.name.split("/"), topicName(topic.slug, topic.name, locale), ...topic.aliases ?? []]
      .some(n => normalizeTopic(n) === query));
  const companies = (more?.topics ?? []).filter((topic) => topic.group === "company").slice(0, 6);
  const chip = "inline-flex h-11 max-w-full items-center rounded-full px-3.5 text-ui-body-sm transition-colors";
  return (
    <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 pb-[max(24px,env(safe-area-inset-bottom))]">
      {subject && <Link to={`/topics/${subject.slug}`} className="mt-3 block rounded-tile bg-accent-soft p-3 text-ui-body-sm font-medium text-accent">
        {t("查看主题", "Explore topic")} · {topicName(subject.slug, subject.name, locale)} →
      </Link>}
      {/* Cleared, the searches fold away and what is below rises to meet the field. */}
      <Collapse open={recent.length > 0}>
        <section className="pt-3">
          <div className="flex items-center justify-between">
            <h2 className="text-ui-label font-semibold text-ink-3">{t("最近搜索", "Recent searches")}</h2>
            <button type="button" onClick={clearRecentSearches} className="press -mr-2 h-11 px-2 text-ui-label text-ink-4 active:text-ink-2">
              {t("清除", "Clear")}
            </button>
          </div>
          <div className="mt-1.5 flex flex-wrap gap-2">
            {recent.map((q) => (
              <Link key={q} to={listPath("/all", { q, ...keep })} onClick={() => addRecentSearch(q)} className={`${chip} bg-surface text-ink-2 ring-1 ring-inset ring-line active:bg-bg-sunk`}>
                <span className="truncate">{q}</span>
              </Link>
            ))}
          </div>
        </section>
      </Collapse>

      {companies.length > 0 && (
        <section className="anim-fade-in pt-6">
          <h2 className="text-ui-label font-semibold text-ink-3">{t("按主题找", "Browse by topic")}</h2>
          <div className="mt-2.5 flex flex-wrap gap-2">
            {companies.map((topic) => (
              <Link viewTransition key={topic.slug} to={`/topics/${topic.slug}`} className={`${chip} bg-well text-ink-2 ring-1 ring-inset ring-line-soft active:bg-bg-muted`}>
                <span className="truncate">{topicName(topic.slug, topic.name, locale)}</span>
              </Link>
            ))}
            {topicsInNav && (
              <Link viewTransition to="/topics" className={`${chip} gap-0.5 font-medium text-accent`}>
                {t("全部主题", "All topics")}
              </Link>
            )}
          </div>
        </section>
      )}

      {(more?.hot.length ?? 0) > 0 && (
        <section className="anim-fade-in pt-6">
          <h2 className="text-ui-label font-semibold text-ink-3">{t("当前热点", "Trending now")}</h2>
          <ol className="mt-1 divide-y divide-line-soft">
            {more!.hot.map((h, i) => (
              <li key={h.to}>
                <Link viewTransition to={h.to} className="grid h-12 grid-cols-[18px_minmax(0,1fr)] items-center gap-x-3 active:opacity-60">
                  <span className={`num text-center text-ui-body font-black ${RANK_COLOR[i] ?? "text-rank-rest"}`}>{h.rank}</span>
                  <span className="truncate text-ui-body text-ink">{h.title}</span>
                </Link>
              </li>
            ))}
          </ol>
        </section>
      )}
    </div>
  );
}
