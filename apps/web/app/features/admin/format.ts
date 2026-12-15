// Admin display helpers: local timestamps, relative ages, compact numbers.
import { useAdminLocale, useAdminT } from "./locale";
import { useLocalClock } from "../../lib/format";

export function useAdminTime() {
  const clock = useLocalClock();
  return (iso: string | Date | null | undefined, withYear = false): string => {
    if (!iso || Number.isNaN(new Date(iso).getTime())) return "—";
    const stamp = clock.fullDateTime(iso);
    return withYear ? stamp : stamp.slice(5);
  };
}

export function useAdminFormats() {
  const locale = useAdminLocale() === "zh" ? "zh-CN" : "en-US";
  const t = useAdminT();
  const relative = new Intl.RelativeTimeFormat(locale);
  const ago = (iso: string | Date | null | undefined, now = Date.now()) => {
    if (!iso) return t("从未", "Never");
    const seconds = (new Date(iso).getTime() - now) / 1000;
    if (!Number.isFinite(seconds)) return "—";
    const a = Math.abs(seconds);
    if (a < 60) return relative.format(Math.round(seconds), "second");
    if (a < 3600) return relative.format(Math.round(seconds / 60), "minute");
    if (a < 86_400) return relative.format(Math.round(seconds / 3600), "hour");
    return relative.format(Math.round(seconds / 86_400), "day");
  };
  const num = (n: number | string | null | undefined, digits = 0) => {
    if (n === null || n === undefined || n === "" || !Number.isFinite(Number(n))) return "—";
    return Number(n).toLocaleString(locale, { maximumFractionDigits: digits, minimumFractionDigits: digits });
  };
  const money = (n: number | string | null | undefined, currency = "CNY") => {
    if (n === null || n === undefined || !Number.isFinite(Number(n))) return "—";
    return Number(n).toLocaleString(locale, {
      style: "currency", currency, minimumFractionDigits: 2, maximumFractionDigits: Math.abs(Number(n)) < 10 ? 3 : 2,
    });
  };
  return { ago, num, money };
}

export function duration(from: string | null, to: string | null): string {
  if (!from || !to) return "—";
  const ms = new Date(to).getTime() - new Date(from).getTime();
  if (ms < 1000) return `${ms}ms`;
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)}s`;
  return `${Math.round(ms / 60_000)}m`;
}

export function pct(v: number | null | undefined, digits = 1): string {
  return v === undefined || v === null || !Number.isFinite(v) ? "—" : `${(v * 100).toFixed(digits)}%`;
}
