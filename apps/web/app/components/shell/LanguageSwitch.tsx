import { useLocation } from "react-router";
import { SITE } from "@aihot/site";
import { ENGLISH } from "@aihot/contracts/english";
import { counterpart, L, useLocale, useT, type Locale, type Phrase } from "../../lib/i18n";
import { useHydrated } from "../../lib/hydration";
import { dismissEnglishHint } from "./EnglishHint";

const OPTIONS: Array<{ key: Locale; label: Phrase; lang: string }> = [
  { key: "zh", label: L("中文", "Chinese"), lang: SITE.locale },
  { key: "en", label: L("English", "English"), lang: "en" },
];

/**
 * The page in the other language (更多 menu, 我的), on a site with an English edition. The address decides the
 * language (lib/i18n.ts), so each option is a link to this page at the other address, its query and anchor kept; a
 * page with no English edition leads to the English home. Plain links: the whole page changes language at once.
 * Choosing 中文 also says no to the English hint (EnglishHint) in this browser.
 */
export function LanguageSwitch({ className = "", compact = false }: { className?: string; compact?: boolean }) {
  const t = useT();
  const locale = useLocale();
  const { pathname, search } = useLocation();
  const hydrated = useHydrated();
  // Fragments stay in the browser, including on the initial server-rendered page.
  const hash = hydrated ? window.location.hash : "";
  if (!ENGLISH) return null;
  const index = OPTIONS.findIndex((o) => o.key === locale);
  const href = (to: Locale, fragment = hash) => {
    const path = counterpart(pathname, to);
    const params = new URLSearchParams(search);
    for (const key of [...params.keys()]) if (key.startsWith("utm_")) params.delete(key);
    const query = params.toString();
    return path ? `${path}${query ? `?${query}` : ""}${fragment}` : "/en";
  };
  return (
    <nav aria-label={t("语言", "Language")} className={`relative grid ${compact ? "h-7" : "h-[34px]"} grid-cols-2 rounded-full border border-line bg-bg-sunk p-[3px] ${className}`}>
      <span
        aria-hidden="true"
        className="absolute inset-y-[3px] left-[3px] w-[calc((100%-6px)/2)] rounded-full border border-line bg-surface shadow-[var(--shadow-card)]"
        style={{ transform: `translateX(${index * 100}%)` }}
      />
      {OPTIONS.map((o) => (
        <a
          key={o.key}
          href={href(o.key)}
          lang={o.key === "en" || locale === "en" ? "en" : SITE.locale}
          hrefLang={o.lang}
          onClick={(e) => {
            // Choosing 中文 also says no to the English hint. The language already shown stays put: no reload.
            if (o.key === "zh") dismissEnglishHint();
            if (o.key === locale) e.preventDefault();
            else e.currentTarget.href = href(o.key, window.location.hash);
          }}
          aria-current={o.key === locale ? "page" : undefined}
          className={`relative z-10 flex items-center justify-center rounded-full ${compact ? "text-ui-caption" : "text-ui-label"} transition-colors touch:before:absolute touch:before:inset-x-0 touch:before:top-1/2 touch:before:h-11 touch:before:-translate-y-1/2 touch:before:content-[''] ${o.key === locale ? "text-ink" : "text-ink-4 hover:text-ink-2"}`}
        >
          {t(o.label)}
        </a>
      ))}
    </nav>
  );
}
