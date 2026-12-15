import { SITE } from "../site.ts";
import logoMark from "./logo-mark.svg?no-inline";
import logoMarkDark from "./logo-mark-dark.svg?no-inline";
import wordmark from "./wordmark.svg?no-inline";
import wordmarkDark from "./wordmark-dark.svg?no-inline";

export function Wordmark({ size = 24, className = "", title = SITE.name }: { size?: number; className?: string; title?: string }) {
  const width = Math.round(size * 400 / 92);
  return (
    <span className={`inline-flex shrink-0 ${className}`} aria-label={title} role="img">
      <img src={wordmark} width={width} height={size} alt="" className="block dark:hidden" />
      <img src={wordmarkDark} width={width} height={size} alt="" className="hidden dark:block" />
    </span>
  );
}

export function LogoMark({ className }: { className?: string }) {
  return (
    <span className={`shrink-0 ${className ?? "inline-block size-7"}`} role="img" aria-label={SITE.name}>
      <img src={logoMark} width={28} height={28} className="size-full dark:hidden" alt="" />
      <img src={logoMarkDark} width={28} height={28} className="hidden size-full dark:block" alt="" />
    </span>
  );
}

/** A ring with a dot; spinning, it is the loader. */
export function RingMark({ className = "", spinning = false }: { className?: string; spinning?: boolean }) {
  return (
    <svg viewBox="0 0 24 24" className={className} aria-hidden="true">
      <g style={spinning ? { transformOrigin: "12px 12px", animation: "spin-slow 1.1s linear infinite" } : undefined}>
        <circle cx="12" cy="12" r="9" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" strokeDasharray="42 15" />
      </g>
      <circle cx="12" cy="12" r="2.6" fill="currentColor" />
    </svg>
  );
}
