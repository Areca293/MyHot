/** Unified loading ring shared by pull-to-refresh, feed loading, and busy states. */
export function Spinner({ className = "size-5", spinning = true }: { className?: string; spinning?: boolean }) {
  return (
    <svg viewBox="0 0 24 24" className={`shrink-0 ${spinning ? "animate-spin" : ""} ${className}`} aria-hidden="true">
      <circle cx="12" cy="12" r="9" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" strokeDasharray="42 15" />
    </svg>
  );
}
