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
export type FortytwoEffort = z.infer<typeof Effort>;
const effortDefaults = {
  prefilter_article: "none", prefilter_batch: "none", structure_article: "low",
  summarize_article: "low", understand_article: "low", mend_wording: "low",
  translate_body: "none", translate_quoted: "none", translate_copy_en: "none", translate_copy_zh: "none",
  score_article: "medium", structure_summarize_article: "low", group_gray: "medium", signal_gray: "medium",
  selection_value: "medium", independent_echo: "medium",
  story_digest: "medium", report_weekly: "high", report_monthly: "high",
} as const satisfies Record<string, FortytwoEffort>;

export type FortytwoPurpose = keyof typeof effortDefaults;
export const FORTYTWO_PURPOSES = Object.keys(effortDefaults) as ReadonlyArray<FortytwoPurpose>;
export const isFortytwoKnownPurpose = (purpose: string): purpose is FortytwoPurpose => Object.hasOwn(effortDefaults, purpose);

export const FORTYTWO_HARD_DEFAULTS = { rpm: 10, rph: 250, hourlyInput: 500_000, hourlyOutput: 100_000, dailyInput: 3_000_000, dailyOutput: 1_000_000 } as const;
export const FORTYTWO_SOFT_DEFAULTS = { rpm: 9, rph: 240, hourlyInput: 475_000, hourlyOutput: 95_000, dailyInput: 2_850_000, dailyOutput: 950_000 } as const;
export type FortytwoQuota = { -readonly [K in keyof typeof FORTYTWO_HARD_DEFAULTS]: number };
export const FORTYTWO_QUOTA_KEYS = Object.keys(FORTYTWO_HARD_DEFAULTS) as Array<keyof FortytwoQuota>;
const PositiveQuota = z.int().positive().optional();
const QuotaCaps = z.strictObject({
  rpm: PositiveQuota, rph: PositiveQuota, hourlyInput: PositiveQuota, hourlyOutput: PositiveQuota, dailyInput: PositiveQuota, dailyOutput: PositiveQuota,
});
const QuotaLimits = z.strictObject({ hard: QuotaCaps.optional(), soft: QuotaCaps.optional() });
const buildQuota = (get: (key: keyof FortytwoQuota) => number) =>
  Object.fromEntries(FORTYTWO_QUOTA_KEYS.map(key => [key, get(key)])) as FortytwoQuota;

export function fortytwoLimits() {
  try {
    const raw = process.env.FORTYTWO_LIMITS?.trim() || "{}";
    const caps = QuotaLimits.parse(JSON.parse(raw));
    const hard = buildQuota(key => Math.min(caps.hard?.[key] ?? FORTYTWO_HARD_DEFAULTS[key], FORTYTWO_HARD_DEFAULTS[key]));
    return { hard, soft: buildQuota(key => Math.min(caps.soft?.[key] ?? FORTYTWO_SOFT_DEFAULTS[key], hard[key])) };
  } catch {
    throw new ModelUnavailableError("Fortytwo quota configuration is invalid");
  }
}

export interface FortytwoConfigInspection {
  approvedPurposes: FortytwoPurpose[];
  unknownPublicPurposes: string[];
  overrides: Partial<Record<FortytwoPurpose, FortytwoEffort>>;
  invalidOverridePurposes: Array<{ purpose: FortytwoPurpose; value: unknown }>;
  unknownReasoningPurposes: string[];
  malformedReasoningMap: boolean;
  globalEffort: FortytwoEffort | null;
  invalidGlobalEffort: string | null;
  reviewedInputsEmpty: boolean;
  invalidReviewedInputCount: number;
  invalidCapacityEnv: Array<"FORTYTWO_INPUT_LIMIT" | "FORTYTWO_OUTPUT_LIMIT">;
  invalidLimits: boolean;
  errors: string[];
  warnings: string[];
}

export function inspectFortytwoConfig(): FortytwoConfigInspection {
  const errors: string[] = [];
  const warnings: string[] = [];

  const rawPublic = (process.env.FORTYTWO_PUBLIC_PURPOSES ?? "").split(",").map(value => value.trim()).filter(Boolean);
  const approvedPurposes: FortytwoPurpose[] = [];
  const unknownPublicPurposes: string[] = [];
  for (const purpose of new Set(rawPublic)) {
    if (isFortytwoKnownPurpose(purpose)) approvedPurposes.push(purpose);
    else unknownPublicPurposes.push(purpose);
  }
  if (unknownPublicPurposes.length) {
    warnings.push(`FORTYTWO_PUBLIC_PURPOSES ignores unknown purpose(s): ${unknownPublicPurposes.join(", ")}`);
  }

  const rawGlobal = process.env.FORTYTWO_REASONING_EFFORT?.trim() ?? "";
  let globalEffort: FortytwoEffort | null = null;
  let invalidGlobalEffort: string | null = null;
  if (rawGlobal) {
    const parsed = Effort.safeParse(rawGlobal);
    if (parsed.success) globalEffort = parsed.data;
    else {
      invalidGlobalEffort = rawGlobal;
      errors.push(`FORTYTWO_REASONING_EFFORT has invalid effort "${rawGlobal}"`);
    }
  }

  const rawMap = process.env.FORTYTWO_REASONING_BY_PURPOSE?.trim() ?? "";
  const overrides: Partial<Record<FortytwoPurpose, FortytwoEffort>> = {};
  const invalidOverridePurposes: Array<{ purpose: FortytwoPurpose; value: unknown }> = [];
  const unknownReasoningPurposes: string[] = [];
  let malformedReasoningMap = false;
  if (rawMap) {
    let parsedJson: unknown;
    try {
      parsedJson = JSON.parse(rawMap);
    } catch {
      malformedReasoningMap = true;
    }
    if (!malformedReasoningMap && (!parsedJson || typeof parsedJson !== "object" || Array.isArray(parsedJson))) {
      malformedReasoningMap = true;
    }
    if (malformedReasoningMap) {
      errors.push("FORTYTWO_REASONING_BY_PURPOSE must be a JSON object");
    } else {
      for (const [key, value] of Object.entries(parsedJson as Record<string, unknown>)) {
        if (!isFortytwoKnownPurpose(key)) {
          unknownReasoningPurposes.push(key);
          continue;
        }
        const checked = Effort.safeParse(value);
        if (checked.success) overrides[key] = checked.data;
        else invalidOverridePurposes.push({ purpose: key, value });
      }
      if (unknownReasoningPurposes.length) {
        warnings.push(`FORTYTWO_REASONING_BY_PURPOSE ignores unknown purpose(s): ${unknownReasoningPurposes.join(", ")}`);
      }
      if (invalidOverridePurposes.length) {
        errors.push(`FORTYTWO_REASONING_BY_PURPOSE has invalid effort for: ${invalidOverridePurposes.map(item => item.purpose).join(", ")}`);
      }
    }
  }

  const reviewedRaw = process.env.FORTYTWO_REVIEWED_INPUTS;
  const reviewedInputsEmpty = reviewedRaw !== undefined && reviewedRaw.trim() === "";
  let invalidReviewedInputCount = 0;
  if (reviewedInputsEmpty) {
    warnings.push("FORTYTWO_REVIEWED_INPUTS is set to empty, blocking all Fortytwo requests");
  } else if (reviewedRaw !== undefined) {
    for (const token of new Set(reviewedRaw.split(",").map(value => value.trim()).filter(Boolean))) {
      if (!/^[0-9a-f]{64}$/i.test(token)) invalidReviewedInputCount++;
    }
    if (invalidReviewedInputCount > 0) {
      warnings.push(`FORTYTWO_REVIEWED_INPUTS contains ${invalidReviewedInputCount} invalid fingerprint(s)`);
    }
  }

  const invalidCapacityEnv: Array<"FORTYTWO_INPUT_LIMIT" | "FORTYTWO_OUTPUT_LIMIT"> = [];
  for (const envName of ["FORTYTWO_INPUT_LIMIT", "FORTYTWO_OUTPUT_LIMIT"] as const) {
    const value = process.env[envName];
    if (!value) continue;
    const num = Number(value);
    if (!/^\d+$/.test(value) || !Number.isSafeInteger(num) || num < 1) {
      invalidCapacityEnv.push(envName);
      errors.push(`${envName} must be an integer >= 1`);
    }
  }

  let invalidLimits = false;
  try {
    fortytwoLimits();
  } catch {
    invalidLimits = true;
    errors.push("FORTYTWO_LIMITS must be a valid quota JSON object");
  }

  return {
    approvedPurposes, unknownPublicPurposes, overrides, invalidOverridePurposes, unknownReasoningPurposes,
    malformedReasoningMap, globalEffort, invalidGlobalEffort, reviewedInputsEmpty, invalidReviewedInputCount,
    invalidCapacityEnv, invalidLimits, errors, warnings,
  };
}

function effortFromInspection(config: FortytwoConfigInspection, purpose: string): FortytwoEffort | null {
  if (config.malformedReasoningMap) return null;
  if (isFortytwoKnownPurpose(purpose)) {
    if (config.invalidOverridePurposes.some(item => item.purpose === purpose)) return null;
    const override = config.overrides[purpose];
    if (override !== undefined) return override;
    if (config.invalidGlobalEffort !== null) return null;
    return config.globalEffort ?? effortDefaults[purpose];
  }
  if (config.invalidGlobalEffort !== null) return null;
  return config.globalEffort ?? "low";
}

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
  const config = inspectFortytwoConfig();
  if (config.invalidLimits || config.invalidCapacityEnv.length) return "invalid quota configuration";
  if (!config.approvedPurposes.length) return "no approved public purposes configured";
  if (config.malformedReasoningMap || !config.approvedPurposes.some(purpose => effortFromInspection(config, purpose) !== null)) {
    return "invalid reasoning configuration";
  }
  return null;
}

export function isFortytwoRoute(base: string, key: string, model: unknown) {
  const host = URL.canParse(base) ? new URL(base).hostname.replace(/\.$/, "") : "";
  return host === "fortytwo.network" || host.endsWith(".fortytwo.network") || key === fortytwoKey()
    || model === FORTYTWO_MODEL || model === FORTYTWO_MODEL.slice(0, -":free".length);
}

export function fortytwoPurposeAllowed(purpose: string) {
  return isFortytwoKnownPurpose(purpose)
    && (process.env.FORTYTWO_PUBLIC_PURPOSES ?? "").split(",").some(value => value.trim() === purpose);
}

export function fortytwoEffort(purpose: string): FortytwoEffort | null {
  return effortFromInspection(inspectFortytwoConfig(), purpose);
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
