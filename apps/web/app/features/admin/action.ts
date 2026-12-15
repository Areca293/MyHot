// Client-side admin commands: same-origin fetch to /api/admin/* with the session's CSRF token, a
// stable Idempotency-Key per submitted command, and a revalidation of the page's loaders on success.
import { useCallback, useRef, useState } from "react";
import { useRevalidator, useRouteLoaderData } from "react-router";
import type { AdminMe } from "@aihot/contracts/admin";
import { L } from "../../lib/i18n";
import { useAdminT } from "./locale";
import { toast } from "./toast";

const PROBLEMS: Record<string, ReturnType<typeof L>> = {
  forbidden: L("登录验证已过期，请刷新页面。", "Your session verification expired. Reload the page."),
  invalid_request: L("请检查填写内容后重试。", "Check the submitted values and try again."),
  not_found: L("找不到这条记录。", "This record could not be found."),
  conflict: L("状态已变化，请刷新后重试。", "This action conflicts with the current state. Reload and try again."),
  openrouter_review_required: L("请先完成 OpenRouter 账单核验。", "Complete the OpenRouter billing review before releasing the receipt."),
  superseded_by_fallback: L("备用模型已接管此请求，原回执仅用于核账。", "A fallback model took over. This receipt is available for billing review only."),
  internal_error: L("操作失败，请稍后再试。", "The operation failed. Try again shortly."),
};

/** A command the api refused; the message is its explanation. */
class AdminError extends Error {}

function useAdminMe(): AdminMe {
  return (useRouteLoaderData("admin-layout") as { me: AdminMe } | undefined)?.me ?? { name: "", csrf: "", dev: false };
}

function newKey() {
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

export function useAdminAction() {
  const tr = useAdminT();
  const me = useAdminMe();
  const revalidator = useRevalidator();
  const [pending, setPending] = useState<string | null>(null);
  const keys = useRef(new Map<string, string>());

  const run = useCallback(
    async <T = unknown>(
      method: "POST" | "PATCH" | "PUT" | "DELETE",
      path: string,
      body?: unknown,
      opts: { success?: string; label?: string; revalidate?: boolean } = {},
    ): Promise<T | null> => {
      const label = opts.label ?? `${method} ${path}`;
      // The same command retried after a failure keeps its key, so paid work is not repeated.
      const key = keys.current.get(label) ?? newKey();
      keys.current.set(label, key);
      setPending(label);
      try {
        const res = await fetch(path, {
          method,
          credentials: "same-origin",
          // A JSON content type with no body is refused, so commands without a body send neither.
          headers: { ...(body === undefined ? {} : { "content-type": "application/json" }), "x-csrf-token": me.csrf, "idempotency-key": key },
          body: body === undefined ? undefined : JSON.stringify(body),
        });
        if (res.status === 401) {
          window.location.href = `/api/auth/login?return=${encodeURIComponent(window.location.pathname + window.location.search)}`;
          return null;
        }
        const text = await res.text();
        const json = text ? JSON.parse(text) : null;
        if (!res.ok) {
          const message = PROBLEMS[json?.code];
          throw new AdminError(message ? tr(message) : tr(`请求失败（${res.status}）`, `Request failed (${res.status}).`));
        }
        keys.current.delete(label);
        if (opts.success) toast(opts.success, "ok");
        if (opts.revalidate !== false) revalidator.revalidate();
        // null means failure to callers; an empty success (204) is an empty object.
        return (json ?? {}) as T;
      } catch (error) {
        toast(error instanceof AdminError ? error.message : tr("网络错误，请稍后再试", "Network error. Try again shortly."), "error");
        return null;
      } finally {
        setPending(null);
      }
    },
    [me.csrf, revalidator, tr],
  );

  return { run, pending, busy: pending !== null || revalidator.state === "loading" };
}
