// Shared UI pieces used by the prompts index and detail routes.
import { useEffect, useRef, useState } from "react";
import { Badge } from "@aihot/web/components/ui/Badge";
import { buttonClass } from "@aihot/web/components/ui/Controls";
import { IconCheck, IconCopy } from "@aihot/web/components/icons";
import { copyText } from "@aihot/web/lib/clipboard";
import { useT } from "@aihot/web/lib/i18n";
import { PROMPT_AUDIENCE_META, PROMPT_KIND_META, type PromptAudience, type PromptKind } from "../catalog.ts";

const KIND_TONES: Record<PromptKind, "accent" | "amber" | "ok" | "neutral"> = {
  prompt: "accent",
  system: "amber",
  "agent-config": "ok",
  workflow: "neutral",
};

export function PromptKindBadge({ kind }: { kind: PromptKind }) {
  const t = useT();
  return <Badge tone={KIND_TONES[kind]}>{t(PROMPT_KIND_META[kind].short)}</Badge>;
}

export function PromptAudienceBadge({ audience }: { audience: PromptAudience }) {
  const t = useT();
  return <Badge tone="neutral">{t(PROMPT_AUDIENCE_META[audience].label)}</Badge>;
}

/** Pill copy button backed by lib/clipboard.ts with swapped confirmation feedback. */
export function PromptCopyButton({
  text,
  label,
  disabled = false,
  title,
  variant = "secondary",
  size = "sm",
  className = "",
}: {
  text: string;
  label?: string;
  disabled?: boolean;
  title?: string;
  variant?: "primary" | "secondary";
  size?: "sm" | "md";
  className?: string;
}) {
  const t = useT();
  const [state, setState] = useState<"idle" | "copied" | "failed">("idle");
  const [pressed, setPressed] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);

  const idle = label ?? t("复制", "Copy");
  const copied = t("已复制", "Copied");
  const failed = t("请手动复制", "Copy manually");

  async function onCopy() {
    if (disabled) return;
    let ok = true;
    try {
      await copyText(text);
    } catch {
      ok = false;
    }
    setPressed(true);
    setState(ok ? "copied" : "failed");
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setState("idle"), ok ? 1600 : 2400);
  }

  return (
    <button
      type="button"
      disabled={disabled}
      title={title}
      onClick={onCopy}
      aria-label={state === "copied" ? copied : state === "failed" ? failed : idle}
      className={`${buttonClass(variant, size)} ${state === "copied" && variant === "secondary" ? "border-ok/40 text-ok" : state === "failed" && variant === "secondary" ? "border-hot/40 text-hot" : ""} ${className}`}
    >
      <span key={state} className={`inline-flex ${pressed ? "anim-swap-in" : ""}`}>
        {state === "copied" ? <IconCheck size={14} /> : <IconCopy size={14} />}
      </span>
      <span>{state === "copied" ? copied : state === "failed" ? failed : idle}</span>
    </button>
  );
}

/** Compact icon-only copy button (e.g. beside a recommended filename) backed by lib/clipboard.ts. */
export function PromptCopyIconButton({
  text,
  label,
  className = "",
}: {
  text: string;
  label?: string;
  className?: string;
}) {
  const t = useT();
  const [state, setState] = useState<"idle" | "copied" | "failed">("idle");
  const [pressed, setPressed] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);

  const idle = label ?? t("复制", "Copy");
  const copied = t("已复制", "Copied");
  const failed = t("复制失败", "Copy failed");
  const currentLabel = state === "copied" ? copied : state === "failed" ? failed : idle;

  async function onCopy() {
    let ok = true;
    try {
      await copyText(text);
    } catch {
      ok = false;
    }
    setPressed(true);
    setState(ok ? "copied" : "failed");
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setState("idle"), ok ? 1600 : 2400);
  }

  return (
    <button
      type="button"
      onClick={onCopy}
      aria-label={currentLabel}
      title={currentLabel}
      className={`grid size-7 shrink-0 place-items-center rounded-mark press touch:size-11 ${
        state === "copied"
          ? "text-ok"
          : state === "failed"
            ? "text-hot"
            : "text-ink-4 hover:bg-surface hover:text-ink"
      } ${className}`}
    >
      <span key={state} className={`inline-flex ${pressed ? "anim-swap-in" : ""}`}>
        {state === "copied" ? <IconCheck size={14} /> : <IconCopy size={14} />}
      </span>
    </button>
  );
}
