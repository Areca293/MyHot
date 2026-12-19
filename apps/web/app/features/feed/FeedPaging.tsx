import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useLocation, useNavigation } from "react-router";
import { RingMark } from "@aihot/site/brand/Logo.tsx";
import { isCrawlerUserAgent, isHydrated } from "../../lib/hydration";
import { useT } from "../../lib/i18n";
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
