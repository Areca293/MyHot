// The reader's language comes from the address: /zh is Chinese and the root edition is English, so the CDN
// keeps one copy per edition and a
// shared link opens in the language it was shared in. No cookie, no Accept-Language, no redirect by browser language.
// The words themselves (t, L, zh, Phrase, Text) are the engine's, in @aihot/contracts/i18n.
import { useLocation } from "react-router";
import { hasEnglish, hasRegisteredPage } from "@aihot/contracts/reader-pages";
export { hasEnglish, localizePath } from "@aihot/contracts/reader-pages";
export { readingApi as apiIn } from "@aihot/contracts/english";
import { inLanguage, localeOf, pagePath, translator, type Locale, type Translate } from "@aihot/contracts/i18n";

export { isPhrase, L, localeOf, pagePath, shownIn, translator, zh } from "@aihot/contracts/i18n";
export type { Locale, Phrase, Text, Translate } from "@aihot/contracts/i18n";

export function useLocale(): Locale {
  return localeOf(useLocation().pathname);
}

/** t(…) for the page being rendered; the same function for every render in one language. */
export function useT(): Translate {
  return translator(useLocale());
}

/** A feed's address in the reader's edition. */
export function feedPath(path: string, locale: Locale): string {
  return inLanguage(path, locale);
}

/** A share image's address in the reader's edition. */
export function ogPath(path: string, locale: Locale): string {
  return locale === "zh" && path.startsWith("/og/") && !path.startsWith("/og/zh/") ? `/og/zh/${path.slice(4)}` : path;
}

/** A page's path in the other language: what the language switch links to; null when there is no such page. */
export function counterpart(pathname: string, to: Locale): string | null {
  const page = pagePath(pathname);
  if (to === "zh") return hasRegisteredPage(page) ? inLanguage(page, "zh") : null;
  return hasEnglish(page) ? page : null;
}
