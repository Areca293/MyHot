import { needsEnglish } from "@aihot/contracts/english";
import { useLocale } from "../../lib/i18n";

/** Untranslated editorial copy stays readable with the correct language when the interface is English. */
export function HotCopy({ text }: { text: string }) {
  const pending = useLocale() === "en" && needsEnglish(text);
  return pending ? <span lang="zh" title="English translation pending">{text}</span> : text;
}

export function HotTranslationNotice({ texts, className = "" }: { texts: Array<string | null>; className?: string }) {
  const locale = useLocale();
  if (locale !== "en" || !texts.some(needsEnglish)) return null;
  return <p className={`text-ui-caption-lg text-ink-4 ${className}`}>Chinese copy is shown while translations are pending.</p>;
}
