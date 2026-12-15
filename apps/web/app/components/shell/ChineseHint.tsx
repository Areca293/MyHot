// Offer the Chinese edition after hydration, leaving the shared home response independent of browser language.
import { useEffect, useState } from "react";
import { useLocation } from "react-router";
import { ENGLISH } from "@aihot/contracts/english";
import { IconArrowRight, IconClose } from "../icons";
import { Presence } from "../ui/Presence";
import { KEYS } from "../../lib/local-state";
import { readRaw, writeRaw } from "../../lib/browser-storage";
import { isCrawlerUserAgent } from "../../lib/hydration";
import { counterpart, zh } from "../../lib/i18n";

/** Whether any of the browser's languages is Chinese, in any script or region. */
const readsChinese = () => (navigator.languages?.length ? navigator.languages : [navigator.language]).some((l) => /^zh(?:-|$)/i.test(l));

const DISMISSED = "aihot:chinese-hint-dismissed";

/** This browser has said no to the hint (it closes at once if it is showing). */
export function dismissChineseHint() {
  writeRaw(KEYS.chineseHint, "1");
  window.dispatchEvent(new Event(DISMISSED));
}

export function ChineseHint() {
  const { pathname, search, hash } = useLocation();
  const chinese = ENGLISH && pathname === "/" ? counterpart(pathname, "zh") : null;
  const [open, setOpen] = useState(false);
  useEffect(() => setOpen(!!chinese && !isCrawlerUserAgent() && readsChinese() && readRaw(KEYS.chineseHint) !== "1"), [chinese]);
  useEffect(() => {
    const close = () => setOpen(false);
    window.addEventListener(DISMISSED, close);
    return () => window.removeEventListener(DISMISSED, close);
  }, []);
  // While the bar shows, the root says so, and app.css gives --chinese-hint-cover its height (pages keep clear of it).
  const shown = open && !!chinese;
  useEffect(() => {
    if (!shown) return;
    const root = document.documentElement;
    root.dataset.chineseHint = "";
    return () => {
      delete root.dataset.chineseHint;
    };
  }, [shown]);
  if (!chinese) return null;
  const close = () => {
    dismissChineseHint();
    setOpen(false);
  };
  return (
    // Above the phone's tab bar; at the foot of the window on a desktop (app.css). Only the bar itself takes clicks.
    <div lang="zh-CN" className="pointer-events-none fixed inset-x-0 bottom-[var(--chinese-hint-bottom)] z-30 flex justify-center px-4">
      <Presence show={open} motion="float">
      <div role="region" aria-label={zh("中文版")} className="pointer-events-auto flex h-[var(--chinese-hint-h)] items-center rounded-full border border-line bg-raised pl-4 pr-1 text-ui-label text-ink-2 shadow-[var(--shadow-pop)]">
        <span>{zh("习惯阅读中文？")}</span>
        <a href={`${chinese}${search}${hash}`} hrefLang="zh-Hans" className="relative ml-1 flex h-9 items-center gap-1 rounded-full px-2.5 font-semibold text-accent-ink transition-colors before:absolute before:inset-x-0 before:-inset-y-1 before:content-[''] hover:bg-bg-sunk dark:text-accent">
          {zh("切换中文版")}
          <IconArrowRight size={14} />
        </a>
        <button type="button" aria-label={zh("关闭语言提示")} onClick={close} className="relative ml-1 flex size-9 items-center justify-center rounded-full text-ink-3 transition-colors before:absolute before:-inset-1 before:content-[''] hover:bg-bg-sunk hover:text-ink">
          <IconClose size={14} />
        </button>
      </div>
      </Presence>
    </div>
  );
}
