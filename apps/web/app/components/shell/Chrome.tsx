import { useEffect, useState } from "react";
import { useLocation, useSearchParams } from "react-router";
import { IconArrowUp } from "../icons";
import { MOTION, scrollBehavior } from "../../lib/motion";
import { pagePath, useT } from "../../lib/i18n";
import { useNavigate } from "../../lib/link";
import { feedListPath } from "../../lib/seo";

/**
 * Set by the tab bar as the reader taps the tab they are on at the top: the refresh that follows shows the line at
 * once. A page refreshing itself (the reset tracker's new version) or pull-to-refresh (its own ring) does not.
 */
export const refreshAsked = { current: false };

/** A thin accent line while a navigation is in flight (shown only if it takes a moment). */
export function NavigationProgress({ active, immediate = false }: { active: boolean; immediate?: boolean }) {
  // idle: nothing; running: creeping towards the end while the page loads; done: it fills and fades. A new
  // navigation while the last one fades starts again from nothing, rather than shrinking back across.
  const [phase, setPhase] = useState<"idle" | "running" | "done">("idle");
  useEffect(() => {
    if (active) {
      // A refresh the reader asked for (the tab tapped again at the top) shows at once, however quick: the bar
      // filling and fading is the only sign the tap was taken. Page changes wait a moment, so quick ones don't flash.
      if (immediate) {
        setPhase("running");
        return;
      }
      setPhase("idle");
      const timer = setTimeout(() => setPhase("running"), 150);
      return () => clearTimeout(timer);
    }
    setPhase((p) => (p === "running" ? "done" : "idle"));
    refreshAsked.current = false;
  }, [active, immediate]);
  useEffect(() => {
    if (phase !== "done") return;
    const timer = setTimeout(() => setPhase("idle"), MOTION.move + MOTION.feedback);
    return () => clearTimeout(timer);
  }, [phase]);
  const style = {
    idle: { transform: "scaleX(0)", opacity: 0, transition: "none" },
    running: { transform: "scaleX(0.85)", opacity: 1, transition: "transform var(--dur-creep) var(--ease-out-quart), opacity var(--dur-feedback) var(--ease-out-quart)" },
    done: { transform: "scaleX(1)", opacity: 0, transition: "transform var(--dur-feedback) var(--ease-out-quart), opacity var(--dur-move) var(--ease-out-quart) var(--dur-feedback)" },
  }[phase];
  return (
    <div className="pointer-events-none fixed inset-x-0 top-0 z-[60] h-[2px] overflow-hidden" aria-hidden="true">
      <div className="h-full origin-left bg-accent" style={style} />
    </div>
  );
}

/** Scroll the page and any page-owned scrollable rails (article rails, outline) back to the top together. */
function scrollPageToTop() {
  const behavior = scrollBehavior();
  window.scrollTo({ top: 0, behavior });
  for (const el of document.querySelectorAll<HTMLElement>("[data-scroll-top]")) {
    if (el.scrollTop > 0) el.scrollTo({ top: 0, behavior });
  }
}

/** Round "back to top" button centered at the bottom once scrolled or viewing an earlier feed date (desktop). */
export function BackToTop() {
  const t = useT();
  const location = useLocation();
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const base = pagePath(location.pathname);
  const feedReset = (base === "/" || base === "/all") && (params.has("day") || params.has("page"));
  const [scrolled, setScrolled] = useState(false);
  useEffect(() => {
    // Read once a frame at most: the scroll fires far more often than the button can change.
    let frame = 0;
    const update = () => {
      frame = 0;
      setScrolled(window.scrollY > window.innerHeight * 1.2);
    };
    const onScroll = () => {
      if (!frame) frame = requestAnimationFrame(update);
    };
    update();
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener("scroll", onScroll);
    };
  }, []);
  const shown = scrolled || feedReset;
  function goTop() {
    if (feedReset) navigate(feedListPath(base, params, { day: null, offset: null, page: null }));
    scrollPageToTop();
  }
  return (
    <div className="pointer-events-none fixed inset-x-0 bottom-[calc(max(24px,env(safe-area-inset-bottom))+var(--chinese-hint-cover,0px))] z-30 hidden justify-center lg:left-[calc(4rem+env(safe-area-inset-left))] lg:right-[env(safe-area-inset-right)] lg:flex wide:left-[calc(180px+env(safe-area-inset-left))]">
      <button
        type="button"
        aria-label={t("回到顶部", "Back to top")}
        onClick={goTop}
        className={`flex size-[46px] items-center justify-center rounded-full border border-line bg-surface text-ink-2 shadow-[var(--shadow-soft)] transition-[opacity,translate,scale,color] hover:text-ink active:scale-[0.97] ${
          shown ? "pointer-events-auto translate-y-0 opacity-100 duration-(--dur-move)" : "pointer-events-none translate-y-2 opacity-0 duration-(--dur-leave)"
        }`}
      >
        <IconArrowUp size={19} />
      </button>
    </div>
  );
}
