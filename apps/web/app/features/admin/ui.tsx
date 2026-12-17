import { useAdminT } from "./locale";
// Shared admin building blocks: page frame, cards, stats, badges, tables, buttons, fields and a
// reason dialog (manual changes always carry a reason for the audit log).
import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { useSearchParams } from "react-router";
import { Presence } from "../../components/ui/Presence";
import { useAdminTime, useAdminFormats } from "./format";
import { Link } from "../../lib/link";
import { scrollBehavior } from "../../lib/motion";

export function AdminPage({ title, subtitle, actions, children }: { title: ReactNode; subtitle?: ReactNode; actions?: ReactNode; children: ReactNode }) {
  return (
    <div className="mx-auto w-full max-w-[1320px] px-4 pb-24 pt-6 sm:px-6 lg:px-8 lg:pt-8">
      <header className="mb-6 flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div className="min-w-0">
          <h1 className="text-ui-heading-lg-sm font-semibold tracking-tight text-ink sm:text-ui-heading-lg">{title}</h1>
          {subtitle && <p className="mt-1 text-ui-label-lg leading-relaxed text-ink-3">{subtitle}</p>}
        </div>
        {actions && <div className="flex shrink-0 flex-wrap items-center gap-2">{actions}</div>}
      </header>
      {children}
    </div>
  );
}

export function Card({ title, right, children, className = "", pad = true }: { title?: ReactNode; right?: ReactNode; children: ReactNode; className?: string; pad?: boolean }) {
  return (
    <section className={`min-w-0 scroll-mt-20 rounded-panel bg-surface ring-1 ring-line ${className}`}>
      {(title || right) && (
        <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2 border-b border-line px-4 py-3">
          <h2 className="min-w-0 text-ui-body-sm font-semibold text-ink break-words">{title}</h2>
          {right && <div className="flex min-w-0 flex-wrap items-center gap-2 text-ui-caption-lg text-ink-3">{right}</div>}
        </div>
      )}
      <div className={`min-w-0 ${pad ? "p-4" : ""}`}>
        {children}
      </div>
    </section>
  );
}

export function Stat({ label, value, hint, tone }: { label: ReactNode; value: ReactNode; hint?: ReactNode; tone?: "ok" | "warn" | "bad" }) {
  const color = tone === "bad" ? "text-hot" : tone === "warn" ? "text-amber" : tone === "ok" ? "text-ok" : "text-ink";
  return (
    <div className="min-w-0 rounded-panel bg-surface px-4 py-3.5 ring-1 ring-line">
      <div className="text-ui-caption-lg text-ink-3 break-words">{label}</div>
      <div className={`num mt-1 text-ui-heading-lg-sm font-semibold tracking-tight break-words ${color}`}>{value}</div>
      {hint && <div className="mt-0.5 text-ui-caption text-ink-4 break-words">{hint}</div>}
    </div>
  );
}

type Tone = "ok" | "warn" | "bad" | "muted" | "accent" | "info";
const TONES: Record<Tone, string> = {
  ok: "bg-ok/10 text-ok ring-ok/20",
  warn: "bg-amber/10 text-amber ring-amber/25",
  bad: "bg-hot-soft text-hot ring-hot/25",
  muted: "bg-bg-sunk text-ink-3 ring-line",
  accent: "bg-accent-soft text-accent ring-accent/20",
  info: "bg-surface-2 text-ink-2 ring-line-strong",
};

export function Badge({ tone = "muted", children, title }: { tone?: Tone; children: ReactNode; title?: string }) {
  return (
    <span title={title} className={`inline-flex max-w-full shrink-0 items-center gap-1 rounded-full px-2 py-0.5 text-ui-caption-md font-medium leading-tight ring-1 ${TONES[tone]}`}>
      {children}
    </span>
  );
}

export function Dot({ tone }: { tone: Tone }) {
  const c = tone === "ok" ? "bg-ok" : tone === "warn" ? "bg-amber" : tone === "bad" ? "bg-hot" : tone === "accent" ? "bg-accent" : "bg-ink-4";
  return (
    <span className={tone === "bad" ? "live-dot text-hot" : `inline-flex size-2 shrink-0 rounded-full ${c}`} />
  );
}

export function healthTone(h: string | null | undefined): Tone {
  return h === "ok" ? "ok" : h === "degraded" ? "warn" : h === "failing" ? "bad" : "muted";
}

export function Time({ at, title }: { at: string | null | undefined; title?: string }) {
  const { ago } = useAdminFormats();
  const stamp = useAdminTime();
  if (!at) return <span className="text-ink-4">—</span>;
  return (
    <time dateTime={String(at)} title={title ?? stamp(at, true)} className="num whitespace-nowrap" suppressHydrationWarning>
      {ago(at)}
    </time>
  );
}

export interface Column<T> {
  key: string;
  label: ReactNode;
  render: (row: T) => ReactNode;
  className?: string;
  align?: "right";
  /** Controls how the column is positioned when a narrow container switches to compact cards. */
  role?: "primary" | "status" | "meta" | "block" | "action";
}

function isEmptyCell(value: ReactNode): boolean {
  return value === null || value === undefined || value === false || value === "";
}

export function DataTable<T>({
  rows,
  columns,
  rowKey,
  empty,
  onRowClick,
  dense,
  initialLimit,
}: {
  rows: T[];
  columns: Column<T>[];
  rowKey: (r: T) => string | number;
  empty?: ReactNode;
  onRowClick?: (r: T) => void;
  dense?: boolean;
  initialLimit?: number;
}) {
  const tr = useAdminT();
  const [expanded, setExpanded] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  if (!rows.length) return <Empty>{empty ?? tr("暂无数据", "No data")}</Empty>;

  const canFold = !!initialLimit && rows.length > initialLimit;
  const visibleRows = canFold && !expanded ? rows.slice(0, initialLimit) : rows;
  const toggleExpanded = () => {
    if (expanded) {
      setExpanded(false);
      requestAnimationFrame(() => {
        const anchor = rootRef.current?.closest("section") ?? rootRef.current;
        if (!anchor) return;
        const rect = anchor.getBoundingClientRect();
        if (rect.top < 16 || rect.top > window.innerHeight * 0.7) {
          anchor.scrollIntoView({ behavior: scrollBehavior(), block: "start" });
        }
      });
    } else {
      setExpanded(true);
    }
  };

  // Switch between a clean horizontal table and compact structured cards based on container width.
  const cardsClass =
    columns.length >= 9 ? "@5xl:hidden"
      : columns.length >= 7 ? "@4xl:hidden"
        : columns.length >= 6 ? "@3xl:hidden"
          : columns.length >= 5 ? "@2xl:hidden"
            : "@xl:hidden";
  const tableClass =
    columns.length >= 9 ? "hidden @5xl:table"
      : columns.length >= 7 ? "hidden @4xl:table"
        : columns.length >= 6 ? "hidden @3xl:table"
          : columns.length >= 5 ? "hidden @2xl:table"
            : "hidden @xl:table";

  const pickCol = columns[0]?.key === "pick" ? columns[0] : null;
  const bodyCols = pickCol ? columns.slice(1) : columns;
  const primaryCol = bodyCols.find((c) => c.role === "primary") ?? bodyCols[0];
  const restCols = bodyCols.filter((c) => c !== primaryCol);
  const statusCols = restCols.filter((c) => c.role === "status");
  const actionCols = restCols.filter((c) => c.role === "action" || (!c.role && (c.label === null || c.label === undefined || c.label === "")));
  const blockCols = restCols.filter((c) => c.role === "block");
  const metaCols = restCols.filter((c) => !statusCols.includes(c) && !actionCols.includes(c) && !blockCols.includes(c));

  return (
    <div ref={rootRef} className="@container min-w-0">
      <div className={`${cardsClass} divide-y divide-line/80`}>
        {pickCol && (
          <div className="flex items-center gap-2 border-b border-line px-4 py-2 text-ui-caption text-ink-3">
            {pickCol.label}
            <span>{tr("本页全选", "Select all on page")}</span>
          </div>
        )}
        {visibleRows.map((r) => {
          const primaryContent = primaryCol ? primaryCol.render(r) : null;
          const statuses = statusCols.map((c) => ({ c, v: c.render(r) })).filter((x) => !isEmptyCell(x.v));
          const metas = metaCols.map((c) => ({ c, v: c.render(r) })).filter((x) => !isEmptyCell(x.v));
          const blocks = blockCols.map((c) => ({ c, v: c.render(r) })).filter((x) => !isEmptyCell(x.v));
          const actions = actionCols.map((c) => ({ c, v: c.render(r) })).filter((x) => !isEmptyCell(x.v));

          return (
            <div
              key={rowKey(r)}
              onClick={onRowClick ? () => onRowClick(r) : undefined}
              className={`${dense ? "px-4 py-2.5" : "px-4 py-3"} ${onRowClick ? "cursor-pointer transition-colors hover:bg-bg-sunk/60" : ""}`}
            >
              <div className="flex items-start gap-2.5">
                {pickCol && <div className="shrink-0 pt-0.5">{pickCol.render(r)}</div>}
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
                    {!isEmptyCell(primaryContent) && (
                      <div className="min-w-0 text-ui-label font-medium text-ink break-words">
                        {primaryContent}
                      </div>
                    )}
                    {statuses.length > 0 && (
                      <div className="flex shrink-0 flex-wrap items-center gap-1.5">
                        {statuses.map(({ c, v }) => <span key={c.key}>{v}</span>)}
                      </div>
                    )}
                  </div>
                  {metas.length > 0 && (
                    <div className="mt-1.5 flex flex-wrap items-baseline gap-x-4 gap-y-1 text-ui-caption">
                      {metas.map(({ c, v }) => (
                        <div key={c.key} className="inline-flex max-w-full flex-wrap items-baseline gap-x-1.5">
                          {c.label !== "" && c.label !== null && c.label !== undefined && (
                            <span className="shrink-0 text-ink-4">{c.label}</span>
                          )}
                          <span className={`min-w-0 text-ink-2 break-words ${c.align === "right" ? "num" : ""}`}>{v}</span>
                        </div>
                      ))}
                    </div>
                  )}
                  {blocks.length > 0 && (
                    <div className="mt-1.5 space-y-1">
                      {blocks.map(({ c, v }) => (
                        <div key={c.key} className="min-w-0 text-ui-caption text-ink-3 break-words">
                          {v}
                        </div>
                      ))}
                    </div>
                  )}
                  {actions.length > 0 && (
                    <div className="mt-2 flex flex-wrap items-center gap-2">
                      {actions.map(({ c, v }) => <span key={c.key}>{v}</span>)}
                    </div>
                  )}
                </div>
              </div>
            </div>
          );
        })}
      </div>
      <table className={`${tableClass} w-full table-auto border-collapse text-left text-ui-label`}>
        <thead>
          <tr className="border-b border-line text-ui-caption text-ink-3">
            {columns.map((c) => (
              <th key={c.key} className={`px-3 py-2 align-bottom font-medium ${c.align === "right" ? "text-right" : ""} ${c.className ?? ""}`}>
                {c.label}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {visibleRows.map((r) => (
            <tr
              key={rowKey(r)}
              onClick={onRowClick ? () => onRowClick(r) : undefined}
              className={`border-b border-line/70 last:border-0 ${onRowClick ? "cursor-pointer transition-colors hover:bg-bg-sunk/60" : ""}`}
            >
              {columns.map((c) => (
                <td key={c.key} className={`${dense ? "py-2" : "py-2.5"} px-3 align-top text-ink-2 break-words ${c.align === "right" ? "num text-right" : ""} ${c.className ?? ""}`}>
                  {c.render(r)}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
      {canFold && (
        <div className="border-t border-line/70 px-4 py-2 text-center">
          <Button size="sm" tone="ghost" onClick={toggleExpanded}>
            {expanded
              ? tr(`收起（仅显示前 ${initialLimit} 条）`, `Show fewer (first ${initialLimit})`)
              : tr(`展开全部（共 ${rows.length} 条）`, `Show all (${rows.length} items)`)}
          </Button>
        </div>
      )}
    </div>
  );
}

export function Empty({ children }: { children: ReactNode }) {
  return <div className="px-4 py-10 text-center text-ui-label text-ink-4">{children}</div>;
}

type ButtonTone = "primary" | "secondary" | "accent" | "ok" | "warn" | "danger" | "ghost";
const BTN: Record<ButtonTone, string> = {
  primary: "bg-ink text-bg hover:opacity-85",
  secondary: "bg-surface text-ink ring-1 ring-line-strong hover:bg-bg-sunk",
  accent: "bg-accent-soft text-accent ring-1 ring-accent/30 hover:bg-accent/20",
  ok: "bg-ok/12 text-ok ring-1 ring-ok/30 hover:bg-ok/20",
  warn: "bg-amber/12 text-amber ring-1 ring-amber/30 hover:bg-amber/20",
  danger: "bg-hot text-white hover:opacity-90",
  ghost: "text-ink-2 hover:bg-bg-sunk",
};

export function Button({
  tone = "secondary",
  size = "md",
  busy,
  children,
  className = "",
  ...rest
}: React.ButtonHTMLAttributes<HTMLButtonElement> & { tone?: ButtonTone; size?: "sm" | "md"; busy?: boolean }) {
  return (
    <button
      type="button"
      {...rest}
      disabled={rest.disabled || busy}
      className={`inline-flex items-center justify-center gap-1.5 whitespace-nowrap rounded-control font-medium press disabled:pointer-events-none disabled:opacity-45 ${
        size === "sm" ? "h-7 px-2.5 text-ui-caption-lg" : "h-9 px-3.5 text-ui-label-lg"
      } ${BTN[tone]} ${className}`}
    >
      {busy && <span className="size-3 animate-spin rounded-full border-[1.5px] border-current border-r-transparent" />}
      {children}
    </button>
  );
}

export function ButtonLink({ to, children, tone = "secondary", size = "md" }: { to: string; children: ReactNode; tone?: ButtonTone; size?: "sm" | "md" }) {
  return (
    <Link
      to={to}
      className={`inline-flex items-center justify-center gap-1.5 whitespace-nowrap rounded-control font-medium transition-[opacity,background-color] ${
        size === "sm" ? "h-7 px-2.5 text-ui-caption-lg" : "h-9 px-3.5 text-ui-label-lg"
      } ${BTN[tone]}`}
    >
      {children}
    </Link>
  );
}

const INPUT = "w-full rounded-control bg-surface px-3 py-2 text-ui-label-lg text-ink ring-1 ring-line-strong outline-none transition-shadow placeholder:text-ink-4 focus:ring-2 focus:ring-accent";

export function Field({ label, hint, children }: { label: ReactNode; hint?: ReactNode; children: ReactNode }) {
  const id = useId();
  return (
    <label htmlFor={id} className="block">
      <span className="mb-1 block text-ui-caption-lg font-medium text-ink-2">{label}</span>
      <span className="[&>*]:w-full" id={id}>{children}</span>
      {hint && <span className="mt-1 block text-ui-caption text-ink-4">{hint}</span>}
    </label>
  );
}

export function Input(props: React.ComponentProps<"input">) {
  return <input {...props} className={`${INPUT} ${props.className ?? ""}`} />;
}

export function Textarea(props: React.ComponentProps<"textarea">) {
  return <textarea {...props} className={`${INPUT} min-h-[84px] resize-y leading-relaxed ${props.className ?? ""}`} />;
}

export function Select({ children, ...props }: React.ComponentProps<"select">) {
  return (
    <select {...props} className={`${INPUT} appearance-none bg-[length:12px] bg-[right_10px_center] bg-no-repeat pr-8 ${props.className ?? ""}`} style={{ backgroundImage: "url(\"data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 12 12'><path d='M3 4.5l3 3 3-3' fill='none' stroke='%2366757a' stroke-width='1.4'/></svg>\")" }}>
      {children}
    </select>
  );
}

/** Link-based filter chips bound to one query parameter; `resets` names the filters that depend on it. */
export function FilterChips({ param, options, resets = [] }: { param: string; options: Array<{ value: string; label: ReactNode; count?: number }>; resets?: string[] }) {
  const [sp] = useSearchParams();
  const current = sp.get(param) ?? "";
  return (
    <div className="flex flex-wrap gap-1.5">
      {options.map((o) => {
        const next = new URLSearchParams(sp);
        if (o.value) next.set(param, o.value);
        else next.delete(param);
        for (const name of ["page", ...resets]) next.delete(name);
        const active = current === o.value;
        return (
          <Link
            key={o.value || "all"}
            to={`?${next}`}
            preventScrollReset
            className={`inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-ui-caption-lg transition-colors ${active ? "bg-ink text-bg" : "bg-surface text-ink-2 ring-1 ring-line hover:bg-bg-sunk"}`}
          >
            {o.label}
            {o.count !== undefined && <span className={`num text-ui-caption-md ${active ? "text-bg/70" : "text-ink-4"}`}>{o.count}</span>}
          </Link>
        );
      })}
    </div>
  );
}

export function Pager({ page, hasMore }: { page: number; hasMore: boolean }) {
  const tr = useAdminT();
  const [sp] = useSearchParams();
  const to = (p: number) => {
    const next = new URLSearchParams(sp);
    if (p > 1) next.set("page", String(p));
    else next.delete("page");
    return `?${next}`;
  };
  if (page <= 1 && !hasMore) return null;
  return (
    <div className="mt-4 flex items-center justify-center gap-2 text-ui-label">
      {page > 1 && <ButtonLink to={to(page - 1)} size="sm">{tr("上一页", "Previous page")}</ButtonLink>}
      <span className="num px-2 text-ink-3">{tr("第", "Page ")} {page} {tr("页", " ")}</span>
      {hasMore && <ButtonLink to={to(page + 1)} size="sm">{tr("下一页", "Next page")}</ButtonLink>}
    </div>
  );
}

export function Json({ value, collapsed = true, label }: { value: unknown; collapsed?: boolean; label?: string }) {
  const tr = useAdminT();
  const [open, setOpen] = useState(!collapsed);
  return (
    <details open={open} onToggle={(event) => setOpen(event.currentTarget.open)} className="group rounded-control bg-bg-sunk/70 ring-1 ring-line">
      <summary className="cursor-pointer select-none px-3 py-1.5 text-ui-caption text-ink-3 hover:text-ink-2">{label ?? tr("原始数据", "Raw data")}</summary>
      {open && <pre className="whitespace-pre-wrap break-all px-3 pb-3 font-mono text-ui-caption-md leading-relaxed text-ink-2">{JSON.stringify(value, null, 2)}</pre>}
    </details>
  );
}

/**
 * A modal for manual changes. The submit handler receives the current reason; returning true
 * closes the dialog.
 */
export function ReasonDialog({
  open,
  title,
  description,
  confirmLabel,
  danger,
  requireReason = true,
  reasonMode = requireReason ? "required" : "none",
  children,
  onClose,
  onSubmit,
  busy,
}: {
  open: boolean;
  title: ReactNode;
  description?: ReactNode;
  confirmLabel?: string;
  danger?: boolean;
  requireReason?: boolean;
  reasonMode?: "required" | "optional" | "none";
  children?: ReactNode;
  onClose: () => void;
  onSubmit: (reason: string) => Promise<boolean | void> | boolean | void;
  busy?: boolean;
}) {
  const tr = useAdminT();
  const [reason, setReason] = useState("");
  const missingReason = reasonMode === "required" && !reason.trim();
  const ref = useRef<HTMLTextAreaElement>(null);
  const titleId = useId();
  useEffect(() => {
    if (!open) return;
    setReason("");
    const t = setTimeout(() => ref.current?.focus(), 60);
    return () => clearTimeout(t);
  }, [open]);
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose]);
  return (
    <Presence show={open} motion="sheet">
      <div className="fixed inset-0 z-[75] flex items-end justify-center p-3 sm:items-center">
        <div className="sheet-backdrop absolute inset-0 bg-ink/30 backdrop-blur-[2px]" onClick={onClose} />
        <form
          role="dialog"
          aria-modal="true"
          aria-labelledby={titleId}
          className="sheet-panel sheet-centered relative max-h-[calc(100dvh-1.5rem)] w-full max-w-lg overflow-y-auto overscroll-contain rounded-sheet bg-raised p-5 shadow-2xl ring-1 ring-line-strong"
          onSubmit={async (e) => {
            e.preventDefault();
            if (busy || missingReason) return;
            const closed = await onSubmit(reason.trim());
            if (closed !== false) onClose();
          }}
        >
          <h2 id={titleId} className="text-ui-body-lg font-semibold text-ink">{title}</h2>
          {description && <div className="mt-1.5 text-ui-label leading-relaxed text-ink-3">{description}</div>}
          {children && <div className="mt-4 space-y-3">{children}</div>}
          {reasonMode !== "none" && (
            <div className="mt-4">
              <Field label={reasonMode === "optional" ? tr("原因（选填，写进审计记录）", "Reason (optional, recorded in audit log)") : tr("原因（写进审计记录）", "Reason (recorded in audit log)")}>
                <Textarea ref={ref} value={reason} onChange={(e) => setReason(e.target.value)} placeholder={tr("为什么做这个改动", "Why are you making this change?")} rows={2} maxLength={reasonMode === "optional" ? 500 : undefined} />
              </Field>
            </div>
          )}
          <div className="mt-5 flex justify-end gap-2">
            <Button tone="ghost" onClick={onClose}>{tr("取消", "Cancel")}</Button>
            <Button type="submit" tone={danger ? "danger" : "primary"} busy={busy} disabled={missingReason}>
              {confirmLabel ?? tr("确认", "Confirm")}
            </Button>
          </div>
        </form>
      </div>
    </Presence>
  );
}

export function KV({ items }: { items: Array<[ReactNode, ReactNode]> }) {
  return (
    <dl className="grid grid-cols-1 gap-x-4 gap-y-2 text-ui-label sm:grid-cols-[minmax(0,max-content)_minmax(0,1fr)] sm:gap-y-1.5">
      {items.map(([k, v], i) => (
        <div key={i} className="contents">
          <dt className="text-ink-3">{k}</dt>
          <dd className="min-w-0 text-ink-2 [overflow-wrap:anywhere]">{v ?? <span className="text-ink-4">—</span>}</dd>
        </div>
      ))}
    </dl>
  );
}
