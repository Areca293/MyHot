import { z } from "zod";
import { credential, modelCallsEnabled } from "../config.ts";
import { sha256 } from "../lib/ids.ts";
import { ModelUnavailableError } from "./receipts.ts";

export const FORTYTWO_ENDPOINT = "https://api.fortytwo.network/v1";
export const FORTYTWO_PRICING = "https://docs.fortytwo.network/docs/pricing";
export const FORTYTWO_MODEL = "deepseek/deepseek-v4.1-flash-1017:free";
export const FORTYTWO_ROLE = "fortytwo-deepseek-free";
export const FORTYTWO_CONTEXT = 1_048_576;
export const FORTYTWO_OUTPUT = 262_144;
// Real free-route replies can take more than a minute even for small structured outputs.
export const FORTYTWO_TIMEOUT_MS = 120_000;

const Effort = z.enum(["none", "minimal", "low", "medium", "high", "xhigh", "max"]);
const effortDefaults = {
  prefilter_article: "none", prefilter_batch: "none", structure_article: "low",
  summarize_article: "low", understand_article: "low", mend_wording: "low",
  translate_body: "none", translate_quoted: "none", translate_copy_en: "none", translate_copy_zh: "none",
  score_article: "medium", group_article: "medium", group_signal: "medium", group_story: "medium", group_card: "medium",
  group_review: "high", group_story_review: "high", group_card_review: "high",
  story_digest: "medium", report_weekly: "high", report_monthly: "high",
} as const satisfies Record<string, z.infer<typeof Effort>>;

export const fortytwoEnabled = () => process.env.FORTYTWO_ENABLED === "true";
export const fortytwoKey = () => credential("models", "FORTYTWO_API_KEY");
export const fortytwoAccount = () => process.env.FORTYTWO_ACCOUNT_ID?.trim() || null;

export function fortytwoBlockReason() {
  if (!fortytwoEnabled()) return "disabled";
  if (!modelCallsEnabled() || process.env.AI_ROUTING_ENABLED !== "true" || process.env.AI_FREE_TIER_ONLY === "false") return "managed free-only routing is required";
  const base = credential("models", "FORTYTWO_BASE_URL");
  if ((base && base.replace(/\/+$/, "") !== FORTYTWO_ENDPOINT) || (process.env.FORTYTWO_MODEL && process.env.FORTYTWO_MODEL !== FORTYTWO_MODEL)) {
    return "only the exact free model and official endpoint are allowed";
  }
  if (!fortytwoKey()) return "missing API key";
  if (!/^[\w-]{1,80}$/.test(fortytwoAccount() ?? "")) return "missing stable account label";
  if (process.env.FORTYTWO_ACCOUNT_CONFIRMED !== "true") return "account billing and web search controls are unconfirmed";
  return null;
}

export function isFortytwoRoute(base: string, key: string, model: unknown) {
  const host = URL.canParse(base) ? new URL(base).hostname.replace(/\.$/, "") : "";
  return host === "fortytwo.network" || host.endsWith(".fortytwo.network") || key === fortytwoKey()
    || model === FORTYTWO_MODEL || model === FORTYTWO_MODEL.slice(0, -":free".length);
}

export function fortytwoPurposeAllowed(purpose: string) {
  return Object.hasOwn(effortDefaults, purpose)
    && (process.env.FORTYTWO_PUBLIC_PURPOSES ?? "").split(",").some(value => value.trim() === purpose);
}

export function fortytwoEffort(purpose: string) {
  const fallback = Object.hasOwn(effortDefaults, purpose) ? effortDefaults[purpose as keyof typeof effortDefaults] : "low";
  try {
    const overrides = z.record(z.string().refine(key => Object.hasOwn(effortDefaults, key)), Effort)
      .parse(JSON.parse(process.env.FORTYTWO_REASONING_BY_PURPOSE || "{}"));
    const result = Effort.safeParse(overrides[purpose] ?? process.env.FORTYTWO_REASONING_EFFORT ?? fallback);
    return result.success ? result.data : null;
  } catch {
    return null;
  }
}

const Wire = z.strictObject({
  model: z.literal(FORTYTWO_MODEL),
  messages: z.array(z.strictObject({ role: z.enum(["system", "user"]), content: z.string() })).min(1).max(2),
  temperature: z.number().min(0).max(2),
  max_tokens: z.number().int().positive().max(FORTYTWO_OUTPUT),
  response_format: z.strictObject({
    type: z.literal("json_schema"),
    json_schema: z.strictObject({ name: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/), strict: z.literal(true), schema: z.record(z.string(), z.unknown()) }),
  }).optional(),
});

// Operator review covers public provenance and personal data that pattern matching cannot identify.
// Reject common contact details and credentials even for explicitly reviewed purposes.
const sensitiveText = /[\w.%+-]+@[\w.-]+\.[a-z]{2,}|(?:\+\d{1,3}[ .-]?)?(?:\(\d{3}\)|\b\d{3})[ .-]\d{3}[ .-]\d{4}\b|\b1[3-9]\d{9}\b|-----BEGIN [A-Z ]*PRIVATE KEY-----|\b(?:sk[-_](?:proj[-_])?|gh[pousr]_|github_pat_|AKIA)[a-zA-Z0-9_-]{12,}\b|\bBearer\s+[\w./+-]{12,}|\bhttps?:\/\/[^\s/@]+@|\b(?:password|passwd|api[-_ ]?key|access[-_ ]?token|secret)\s*[:=]\s*["']?[^\s"',;]{8,}/i;

/** Bind review to the exact prompt, material, and task, even if a stored article changes in place. */
export function fortytwoInputFingerprint(purpose: string, subject: string, system: string, user: string) {
  return sha256(JSON.stringify([purpose, subject, system, user]));
}

export function fortytwoWire(body: unknown, purpose: string, effort: z.infer<typeof Effort> | null, subject = "") {
  if (!effort) throw new ModelUnavailableError("Fortytwo reasoning effort is invalid");
  const checked = Wire.safeParse(body);
  if (!fortytwoPurposeAllowed(purpose) || !checked.success || checked.data.messages.some(message => sensitiveText.test(message.content))) {
    throw new ModelUnavailableError("Fortytwo requires approved public text without personal data or secrets");
  }
  const reviewed = process.env.FORTYTWO_REVIEWED_INPUTS;
  if (reviewed !== undefined) {
    const system = checked.data.messages.find(message => message.role === "system")?.content ?? "";
    const user = checked.data.messages.find(message => message.role === "user");
    const fingerprint = user && fortytwoInputFingerprint(purpose, subject, system, user.content);
    if (!fingerprint || !reviewed.split(",").some(value => value.trim() === fingerprint)) {
      throw new ModelUnavailableError("Fortytwo input has no matching public-content review");
    }
  }
  return JSON.stringify({ ...checked.data, reasoning_effort: effort, stream: false });
}
