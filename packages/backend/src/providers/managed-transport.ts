import { z } from "zod";
import { modelCooldown } from "./model-quota.ts";
import type { ManagedModel } from "./model-config.ts";
import { ProviderRejectedError, rejectionDetail } from "./receipts.ts";

const tokens = z.number().int().nonnegative().optional().catch(undefined);
const Usage = z.object({
  prompt_tokens: tokens,
  completion_tokens: tokens,
  total_tokens: tokens,
  prompt_tokens_details: z.object({ cached_tokens: tokens, cache_write_tokens: tokens }).optional().catch(undefined),
  completion_tokens_details: z.object({ reasoning_tokens: tokens }).optional().catch(undefined),
});

export function managedUsage(value: unknown): Record<string, unknown> | null {
  const result = Usage.safeParse(value);
  return result.success && Object.values(result.data).some(value => value !== undefined) ? result.data : null;
}

/** The adapter exposes only classified errors. Provider bodies may echo submitted material. */
export class ManagedHttpError extends ProviderRejectedError {
  readonly quota: { delayMs: number; daily: boolean; shared: boolean } | null;

  constructor(model: ManagedModel, response: Response, body: string) {
    const status = response.status;
    const { message, code } = rejectionDetail(body);
    const signal = `${code} ${message}`;
    const safety = /content.?filter|prohibited.content|responsible.ai|safety.block/i.test(signal);
    const context = /context.length|too many tokens|token limit|input.*too long/i.test(signal);
    const config = [401, 402, 403, 404].includes(status) && !safety;
    const retryable = status === 429 || [500, 502, 503, 504].includes(status);
    const reason = safety ? "content_filter" : context ? "context_limit" : config ? "configuration" : status === 429 ? "quota" : "request_failed";
    super(`${model.service} HTTP ${status}: ${reason}`, status, retryable && !safety, config);
    this.quota = status === 429 && !safety ? quotaDelay(model, response, body, signal) : null;
  }

  get circuitFailure(): boolean {
    return this.status !== null && this.status >= 500;
  }
}

function quotaDelay(model: ManagedModel, response: Response, body: string, signal: string) {
  let details: Array<{ retryDelay?: string; violations?: Array<{ quotaId?: string; quotaMetric?: string; quotaDimensions?: { model?: string } }> }> = [];
  try {
    const parsed: unknown = JSON.parse(body)?.error?.details;
    if (Array.isArray(parsed)) details = parsed.filter(detail => detail !== null && typeof detail === "object");
  } catch {
    // Older gateways only send a header and a text message.
  }
  const violations = details.flatMap(detail => Array.isArray(detail.violations) ? detail.violations : []);
  const limitSource = model.service === "openrouter" ? openRouterLimitSource(body) : "";
  const daily = limitSource === "openrouter_free_tier_daily" || /per[ _-]?day|tokens_per_day|requests_per_day|\b[rt]pd\b/i.test(
    [signal, ...violations.flatMap(v => [v?.quotaId, v?.quotaMetric])].join(" "),
  );
  const shared = model.service === "openrouter" || model.service === "gemini" && violations.some(v => v?.quotaDimensions && !v.quotaDimensions.model);
  const retryAfter = response.headers.get("retry-after")?.trim();
  const headerMs = retryAfter && /^\d+(?:\.\d+)?$/.test(retryAfter) ? Number(retryAfter) * 1000 : Date.parse(retryAfter ?? "") - Date.now();
  const durationMs = (value: string | null | undefined) => Array.from((value ?? "").matchAll(/([0-9]+(?:\.[0-9]+)?)(ms|s|m|h)/g))
    .reduce((ms, [, amount, unit]) => ms + Number(amount) * ({ h: 3_600_000, m: 60_000, s: 1000, ms: 1 }[unit!] ?? 0), 0);
  const messageDelay = durationMs(/(?:try again in|retry in)\s+((?:[0-9.]+(?:ms|s|m|h))+)/i.exec(signal)?.[1]);
  const reset = daily ? response.headers.get("x-ratelimit-reset-requests") : response.headers.get("x-ratelimit-reset-tokens");
  const openRouterReset = response.headers.get("x-ratelimit-reset");
  const resetMs = model.service === "openrouter" && /^\d{13}$/.test(openRouterReset ?? "") ? Number(openRouterReset) - Date.now() : 0;
  const retryMs = Math.max(Number.isFinite(headerMs) ? headerMs : 0, messageDelay, ...details.map(x => durationMs(x.retryDelay)), durationMs(reset), resetMs);
  return { delayMs: Math.max(1000, retryMs ? retryMs + 750 : daily && model.service === "groq" ? 86_400_000 : 60_000), daily, shared };
}

function openRouterLimitSource(body: string): string {
  try { return JSON.parse(body)?.error?.metadata?.limit_source ?? ""; }
  catch { return ""; }
}

export async function managedRejection(model: ManagedModel, error: ManagedHttpError) {
  if (error.quota) {
    const { delayMs, daily, shared } = error.quota;
    return modelCooldown(model, daily ? "provider daily quota" : "provider rate limit", delayMs, shared, daily);
  }
  if (error.accessRefused) {
    return modelCooldown(model, "provider configuration", 15 * 60_000, error.status !== 404);
  }
  return error;
}
