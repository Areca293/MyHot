// Pulling down while already at the very top of a page reloads its data, with the ring mark turning
// as it is pulled and spinning while it loads. Works for both touch drag and desktop trackpad/wheel
// overscroll at top, while yielding to upward feed loading when newer items exist above a jumped date.
import { useEffect, useRef, useState } from "react";
import { useRevalidator } from "react-router";

const TRIGGER = 64; // pulled this far (after resistance), letting go reloads
const MAX = 120; // the mark never comes further than this, however far the gesture goes
const GIVE = 0.7; // touch rubber-band resistance
const WHEEL_GIVE = 0.45; // desktop wheel/trackpad rubber-band resistance
const TOP_SETTLE_MS = 400; // pause at top after scrolling up so inertia never triggers a refresh
const WHEEL_END_MS = 180; // wheel gesture end debounce
const MIN_SPIN_MS = 360; // keep the ring spinning long enough to read on fast reloads
const COOLDOWN_MS = 800; // brief pause after refresh completes

function hasBlockedAncestor(target: EventTarget | null): boolean {
  for (let el = target instanceof Element ? target : null; el && el !== document.documentElement; el = el.parentElement) {
    if (el.getAttribute("role") === "dialog") return true;
    if (el.scrollTop > 0) return true;
  }
  return false;
}

function canPullAtTop(target: EventTarget | null): boolean {
  if (window.scrollY > 0) return false;
  if (document.documentElement.style.overflow === "hidden") return false;
  if (document.querySelector("[data-feed-has-newer]")) return false;
  return !hasBlockedAncestor(target);
}

export function PullToRefresh() {
  const revalidator = useRevalidator();
  const revalidate = useRef(revalidator.revalidate);
  revalidate.current = revalidator.revalidate;
  const holder = useRef<HTMLDivElement>(null);
  const turner = useRef<HTMLSpanElement>(null);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    const el = holder.current;
    const mark = turner.current;
    if (!el || !mark) return;
    let start: { x: number; y: number } | null = null;
    let pulling = false;
    let distance = 0;
    let busy = false;
    let wheelPull = 0;
    let wheelTimer: ReturnType<typeof setTimeout> | undefined;
    let topReady = window.scrollY <= 0;
    let topReadyTimer: ReturnType<typeof setTimeout> | undefined;

    const armTopAfter = (delayMs: number) => {
      topReady = false;
      clearTimeout(topReadyTimer);
      topReadyTimer = setTimeout(() => {
        topReadyTimer = undefined;
        if (window.scrollY <= 0) topReady = true;
      }, delayMs);
    };

    // The mark follows the gesture directly (no transition, no re-render per move); let go, it eases home.
    const place = (pull: number, follow: boolean) => {
      el.style.transition = follow ? "none" : "";
      el.style.translate = `0 ${pull - 44}px`;
      el.style.opacity = pull === 0 && !busy ? "0" : "1";
      mark.style.transition = follow ? "none" : "";
      if (busy) return;
      const progress = Math.min(1, pull / TRIGGER);
      mark.style.rotate = `${progress * 300}deg`;
      mark.style.opacity = String(0.35 + progress * 0.65);
      mark.style.scale = progress >= 1 ? "1.08" : "";
    };

    const runRefresh = () => {
      clearTimeout(wheelTimer);
      wheelPull = 0;
      place(TRIGGER, false);
      mark.style.scale = "";
      busy = true;
      setLoading(true);
      void Promise.all([
        revalidate.current().catch(() => {}),
        new Promise<void>((resolve) => setTimeout(resolve, MIN_SPIN_MS)),
      ]).finally(() => {
        busy = false;
        setLoading(false);
        armTopAfter(COOLDOWN_MS);
        place(0, false);
      });
    };

    const resetWheel = () => {
      clearTimeout(wheelTimer);
      wheelTimer = undefined;
      if (!wheelPull) return;
      wheelPull = 0;
      distance = 0;
      if (!busy && !pulling) place(0, false);
    };

    const onScroll = () => {
      if (window.scrollY > 0) {
        topReady = false;
        clearTimeout(topReadyTimer);
        topReadyTimer = undefined;
        resetWheel();
      } else if (!topReady && !topReadyTimer) {
        armTopAfter(TOP_SETTLE_MS);
      }
    };

    const onCancel = () => {
      start = null;
      pulling = false;
      distance = 0;
      if (!busy) place(0, false);
    };

    const onStart = (e: TouchEvent) => {
      onCancel();
      if (busy || e.touches.length !== 1 || !canPullAtTop(e.target)) return;
      start = { x: e.touches[0]!.clientX, y: e.touches[0]!.clientY };
      pulling = false;
      distance = 0;
    };

    const onMove = (e: TouchEvent) => {
      if (e.touches.length !== 1) return onCancel();
      if (!start) return;
      const dy = e.touches[0]!.clientY - start.y;
      const dx = e.touches[0]!.clientX - start.x;
      if (!pulling) {
        if (dy < -4 || Math.abs(dx) > Math.max(10, dy)) start = null;
        if (!start || dy < 8 || !canPullAtTop(e.target)) return;
        pulling = true;
      }
      e.preventDefault(); // the page stays put while the mark comes down
      distance = MAX * (1 - Math.exp((-Math.max(0, dy - 8) * GIVE) / MAX));
      place(distance, true);
    };

    const onEnd = () => {
      if (!start) return;
      start = null;
      if (!pulling) return;
      pulling = false;
      if (distance < TRIGGER) return place(0, false);
      runRefresh();
    };

    const onWheel = (e: WheelEvent) => {
      if (busy || pulling) return;
      if (e.deltaY >= 0) {
        if (wheelPull > 0) resetWheel();
        return;
      }
      if (Math.abs(e.deltaX) > Math.abs(e.deltaY)) return;
      if (!topReady || !canPullAtTop(e.target)) return;
      const step = e.deltaMode === 1 ? -e.deltaY * 16 : e.deltaMode === 2 ? -e.deltaY * window.innerHeight : -e.deltaY;
      wheelPull += step;
      distance = MAX * (1 - Math.exp((-wheelPull * WHEEL_GIVE) / MAX));
      place(distance, true);
      clearTimeout(wheelTimer);
      wheelTimer = setTimeout(() => {
        wheelTimer = undefined;
        const reached = distance >= TRIGGER;
        wheelPull = 0;
        distance = 0;
        if (reached && !busy && canPullAtTop(null)) runRefresh();
        else if (!busy) place(0, false);
      }, WHEEL_END_MS);
    };

    window.addEventListener("scroll", onScroll, { passive: true });
    window.addEventListener("wheel", onWheel, { passive: true });
    document.addEventListener("touchstart", onStart, { passive: true });
    document.addEventListener("touchmove", onMove, { passive: false });
    document.addEventListener("touchend", onEnd);
    document.addEventListener("touchcancel", onCancel);
    return () => {
      clearTimeout(wheelTimer);
      clearTimeout(topReadyTimer);
      window.removeEventListener("scroll", onScroll);
      window.removeEventListener("wheel", onWheel);
      document.removeEventListener("touchstart", onStart);
      document.removeEventListener("touchmove", onMove);
      document.removeEventListener("touchend", onEnd);
      document.removeEventListener("touchcancel", onCancel);
    };
  }, []);

  return (
    <div
      ref={holder}
      aria-hidden="true"
      className="pointer-events-none fixed inset-x-0 top-[calc(var(--bar-h)+env(safe-area-inset-top))] z-30 flex -translate-y-11 justify-center opacity-0 transition-[opacity,translate] duration-(--dur-move) lg:left-[calc(4rem+env(safe-area-inset-left))] lg:right-[env(safe-area-inset-right)] wide:left-[calc(180px+env(safe-area-inset-left))]"
    >
      <span className="grid size-9 place-items-center rounded-full bg-surface text-accent shadow-[var(--shadow-soft)] ring-1 ring-line-soft">
        <span ref={turner} className="flex transition-[scale,rotate,opacity] duration-(--dur-move)">
          <svg viewBox="0 0 24 24" className={`size-5 ${loading ? "animate-spin" : ""}`} aria-hidden="true">
            <circle cx="12" cy="12" r="9" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" strokeDasharray="42 15" />
          </svg>
        </span>
      </span>
    </div>
  );
}
