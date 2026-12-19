import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useLocation, useNavigation } from "react-router";
import { RingMark } from "@aihot/site/brand/Logo.tsx";
import { isCrawlerUserAgent, isHydrated } from "../../lib/hydration";
import { useT } from "../../lib/i18n";
import { scrollBehavior } from "../../lib/motion";
import { isReload, readSnapshot, restoreAnchor, saveSnapshot, useSaveOnLeave } from "../../lib/restore";

interface FeedState<T> {
  address: string;
  list: T;
  collapsed: string[];
}

/** A new feed address remounts the list. Back restores the snapshot for that history entry. */
export function useFeedState<T>(initial: T) {
  const { key, pathname, search } = useLocation();
  const navigation = useNavigation();
  const address = pathname + search;
  const fresh = (): FeedState<T> => ({ address, list: initial, collapsed: [] });
  const [snapshot] = useState(() => {
    if (typeof window === "undefined" || (!isHydrated() && isReload())) return null;
    const saved = readSnapshot<FeedState<T>>(key);
    return saved?.data.address === address ? saved : null;
  });
  const [state, setState] = useState(() => isHydrated() && snapshot ? snapshot.data : fresh());
  const current = useRef(state);
  current.current = state;
  useLayoutEffect(() => {
    if (!snapshot) return;
    if (!isHydrated()) setState(snapshot.data);
    restoreAnchor(snapshot.anchor, snapshot.scrollY);
  }, [snapshot]);
  // Explicit revalidation (e.g. tapping the active tab) replaces the loaded pages.
  const head = useRef(initial);
  useLayoutEffect(() => {
    if (head.current === initial) return;
    head.current = initial;
    setState(fresh());
  }, [initial]);

  useEffect(() => {
    if (navigation.state === "loading" && navigation.location.key !== key) saveSnapshot(key, current.current);
  }, [navigation.state, navigation.location, key]);
  useSaveOnLeave(key, () => current.current);
  const toggleDay = (key: string) => setState(prev => ({
    ...prev, collapsed: prev.collapsed.includes(key) ? prev.collapsed.filter(d => d !== key) : [...prev.collapsed, key],
  }));
  return { state, setState, toggleDay };
}

export function newEntries<T>(existing: T[], incoming: T[], key: (entry: T) => string) {
  const seen = new Set(existing.map(key));
  return incoming.filter(entry => {
    const id = key(entry);
    if (seen.has(id)) return false;
    seen.add(id);
    return true;
  });
}

export interface PrependAnchor {
  key: string | null;
  top: number;
  scrollHeight: number;
  source: "scroll" | "click";
}

/** Captures the top visible card before prepending newer entries so the viewport stays anchored. */
export function capturePrependAnchor(container: HTMLElement | null, source: "scroll" | "click"): PrependAnchor {
  const cards = container?.querySelectorAll<HTMLElement>("[data-card-key]:not(.fx-collapse.fx-exit *)");
  if (cards?.length) {
    let chosen = cards[0]!;
    for (const el of cards) {
      if (el.getBoundingClientRect().bottom > 0) { chosen = el; break; }
    }
    return { key: chosen.dataset.cardKey!, top: chosen.getBoundingClientRect().top, scrollHeight: document.documentElement.scrollHeight, source };
  }
  return { key: null, top: 0, scrollHeight: document.documentElement.scrollHeight, source };
}

/** Restores the visual anchor synchronously before paint after prepending newer items above the viewport. */
export function useRestorePrependAnchor(anchorRef: React.MutableRefObject<PrependAnchor | null>, dep: unknown) {
  useLayoutEffect(() => {
    const anchor = anchorRef.current;
    if (!anchor) return;
    anchorRef.current = null;
    let delta = 0;
    if (anchor.key) {
      const el = document.querySelector<HTMLElement>(`[data-card-key="${CSS.escape(anchor.key)}"]`);
      if (el) delta = el.getBoundingClientRect().top - anchor.top;
    } else {
      delta = document.documentElement.scrollHeight - anchor.scrollHeight;
    }
    if (Math.abs(delta) > 0.5) {
      window.scrollBy({ top: delta, behavior: "instant" as ScrollBehavior });
    }
    if (anchor.source === "click" && delta > 0) {
      window.scrollBy({ top: -Math.min(delta, 180), behavior: scrollBehavior() });
    }
  }, [dep]);
}

function isInsideDialog(target: EventTarget | null): boolean {
  return target instanceof Element && !!target.closest('[role="dialog"]');
}

function isEditable(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  return target.isContentEditable || target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.tagName === "SELECT";
}

/** Loads newer items above a jumped feed position when the reader scrolls, pulls, or presses up near the top. */
export function FeedStart<T>({ url, initial, onPage, resetUrl }: {
  url: string | null;
  initial: object;
  onPage: (page: T, reset: boolean, source: "scroll" | "click") => void;
  resetUrl?: string;
}) {
  const t = useT();
  const request = useRef<AbortController | null>(null);
  const [status, setStatus] = useState<"idle" | "loading" | "error">("idle");
  useLayoutEffect(() => {
    setStatus("idle");
    return () => {
      request.current?.abort();
      request.current = null;
    };
  }, [url, initial]);

  async function load(source: "scroll" | "click") {
    if (!url || request.current) return;
    const controller = new AbortController();
    request.current = controller;
    setStatus("loading");
    try {
      const options = { signal: controller.signal };
      let response = await fetch(url, options);
      const reset = response.status === 400 && !!resetUrl;
      if (reset) response = await fetch(resetUrl, options);
      if (!response.ok) throw new Error(String(response.status));
      const page = await response.json() as T;
      if (!controller.signal.aborted) onPage(page, reset, source);
    } catch {
      if (controller.signal.aborted) return;
      request.current = null;
      setStatus("error");
    }
  }

  useEffect(() => {
    if (!url || status !== "idle" || isCrawlerUserAgent()) return;
    let lastY = window.scrollY;
    let touchStartY: number | null = null;
    const onScroll = () => {
      const y = window.scrollY;
      const up = y < lastY;
      lastY = y;
      if (up && y <= 320) void load("scroll");
    };
    const onWheel = (e: WheelEvent) => {
      if (e.deltaY < 0 && window.scrollY <= 80 && !isInsideDialog(e.target)) void load("scroll");
    };
    const onTouchStart = (e: TouchEvent) => {
      touchStartY = e.touches.length === 1 && window.scrollY <= 80 && !isInsideDialog(e.target) ? e.touches[0]!.clientY : null;
    };
    const onTouchMove = (e: TouchEvent) => {
      if (touchStartY === null || e.touches.length !== 1) return;
      if (window.scrollY <= 80 && e.touches[0]!.clientY - touchStartY > 24) {
        touchStartY = null;
        void load("scroll");
      }
    };
    const onTouchEnd = () => { touchStartY = null; };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== "ArrowUp" && e.key !== "PageUp" && e.key !== "Home") return;
      if (window.scrollY > 80 || isInsideDialog(e.target) || isEditable(e.target)) return;
      void load("scroll");
    };
    window.addEventListener("scroll", onScroll, { passive: true });
    window.addEventListener("wheel", onWheel, { passive: true });
    window.addEventListener("touchstart", onTouchStart, { passive: true });
    window.addEventListener("touchmove", onTouchMove, { passive: true });
    window.addEventListener("touchend", onTouchEnd, { passive: true });
    window.addEventListener("touchcancel", onTouchEnd, { passive: true });
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("scroll", onScroll);
      window.removeEventListener("wheel", onWheel);
      window.removeEventListener("touchstart", onTouchStart);
      window.removeEventListener("touchmove", onTouchMove);
      window.removeEventListener("touchend", onTouchEnd);
      window.removeEventListener("touchcancel", onTouchEnd);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [url, status, initial]);

  if (!url) return null;
  return (
    <div role="status" data-feed-has-newer="" style={{ overflowAnchor: "none" }} className="mb-2 flex min-h-[52px] items-center justify-center">
      {status === "loading" ? (
        <span className="anim-fade-in inline-flex items-center gap-2 text-ui-caption-lg text-ink-4">
          <RingMark className="size-4 text-accent" spinning /> {t("加载更新内容…", "Loading newer…")}
        </span>
      ) : status === "error" ? (
        <button type="button" onClick={() => load("click")} className="press h-11 rounded-full border border-hot/30 px-4 text-ui-label text-hot hover:bg-hot-soft lg:h-9 touch:h-11">
          {t("加载失败，重试", "Couldn't load. Retry")}
        </button>
      ) : (
        <button type="button" onClick={() => load("click")} className="press h-11 rounded-full border border-line-strong bg-surface px-5 text-ui-label font-medium text-ink-2 hover:border-ink-4 hover:text-ink lg:h-9 touch:h-11">
          {t("加载更新内容", "Load newer")}
        </button>
      )}
    </div>
  );
}

/** One request per next address. Hold the successful request until the new page commits,
 * even when a short page leaves the footer inside the observer margin. */
export function FeedEnd<T>({ url, initial, onPage, resetUrl, empty }: {
  url: string | null;
  initial: object;
  onPage: (page: T, reset: boolean) => void;
  resetUrl?: string;
  empty: boolean;
}) {
  const t = useT();
  const foot = useRef<HTMLDivElement>(null);
  const request = useRef<AbortController | null>(null);
  const [status, setStatus] = useState<"idle" | "loading" | "error">("idle");
  useLayoutEffect(() => {
    setStatus("idle");
    return () => {
      request.current?.abort();
      request.current = null;
    };
  }, [url, initial]);

  async function load() {
    if (!url || request.current) return;
    const controller = new AbortController();
    request.current = controller;
    setStatus("loading");
    try {
      const options = { signal: controller.signal };
      let response = await fetch(url, options);
      // A stale timeline cursor must be replaced with a fresh head.
      const reset = response.status === 400 && !!resetUrl;
      if (reset) response = await fetch(resetUrl, options);
      if (!response.ok) throw new Error(String(response.status));
      const page = await response.json() as T;
      if (!controller.signal.aborted) onPage(page, reset);
    } catch {
      if (controller.signal.aborted) return;
      request.current = null;
      setStatus("error");
    }
  }

  useLayoutEffect(() => {
    if (!url || status !== "idle" || isCrawlerUserAgent()) return;
    let active = true;
    const observer = new IntersectionObserver(entries => {
      if (active && entries.some(e => e.isIntersecting)) void load();
    }, { rootMargin: "0px 0px 800px" });
    observer.observe(foot.current!);
    return () => { active = false; observer.disconnect(); };
  }, [url, status, initial]);

  return (
    <div ref={foot} role="status" className="flex min-h-[84px] items-center justify-center">
      {status === "loading" ? (
        <span className="anim-fade-in inline-flex items-center gap-2 text-ui-caption-lg text-ink-4">
          <RingMark className="size-4 text-accent" spinning /> {t("加载中…", "Loading…")}
        </span>
      ) : status === "error" ? (
        <button type="button" onClick={load} className="press h-11 rounded-full border border-hot/30 px-4 text-ui-label text-hot hover:bg-hot-soft lg:h-9 touch:h-11">
          {t("加载失败，重试", "Couldn't load. Retry")}
        </button>
      ) : url ? (
        <button type="button" onClick={load} className="press h-11 rounded-full border border-line-strong bg-surface px-5 text-ui-label font-medium text-ink-2 hover:border-ink-4 hover:text-ink lg:h-9 touch:h-11">
          {t("加载更多", "Load more")}
        </button>
      ) : (
        !empty && <span className="text-ui-caption text-ink-4">{t("已经到底了", "That's everything")}</span>
      )}
    </div>
  );
}
