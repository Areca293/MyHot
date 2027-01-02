// Shared Zod validation schemas and DTOs for modules/prompts (used by API, worker, seed, and admin web UI).
// Pure data/validation only: never imports database, backend internals, or React.
import { z } from "zod";
import { L, type Phrase } from "@aihot/contracts/i18n";
import topicsPack from "../../industry/topics.json" with { type: "json" };
import {
  PROMPT_AUDIENCES,
  PROMPT_KINDS,
  PROMPT_SCENARIOS,
  type PromptAudience,
  type PromptKind,
  type PromptScenario,
  type PromptTemplate,
} from "./catalog.ts";
import { extractPlaceholders } from "./render.ts";

export const PROMPT_SLUG_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
export const PROMPT_VAR_KEY_RE = /^[a-zA-Z0-9_]+$/;

export const PROMPT_STATUSES = ["draft", "published", "archived"] as const;
export type PromptStatus = (typeof PROMPT_STATUSES)[number];

export const PROPOSAL_KINDS = ["new", "update"] as const;
export type ProposalKind = (typeof PROPOSAL_KINDS)[number];

export const PROPOSAL_STATUSES = ["pending", "approved", "rejected"] as const;
export type ProposalStatus = (typeof PROPOSAL_STATUSES)[number];

export const PROMPT_REVIEW_STATES = ["unreviewed", "passed", "deferred", "failed_guard", "failed_llm"] as const;
export type PromptReviewState = (typeof PROMPT_REVIEW_STATES)[number];

export const PROMPT_RISK_LEVELS = ["low", "medium", "high"] as const;
export type PromptRiskLevel = (typeof PROMPT_RISK_LEVELS)[number];

export const PROMPT_REVIEW_DECISIONS = [
  "auto_published",
  "auto_rejected_guard",
  "auto_rejected_llm",
  "deferred_quota",
  "shadow_pass",
  "shadow_reject_guard",
  "shadow_reject_llm",
] as const;
export type PromptReviewDecision = (typeof PROMPT_REVIEW_DECISIONS)[number];

export interface IndustryTopicOption {
  readonly slug: string;
  readonly name: string;
}

export const INDUSTRY_TOPICS: readonly IndustryTopicOption[] = (
  topicsPack.topics as ReadonlyArray<{ slug: string; name: string }>
).map((topic) => ({ slug: topic.slug, name: topic.name }));

export const INDUSTRY_TOPIC_SLUGS: ReadonlySet<string> = new Set(INDUSTRY_TOPICS.map((t) => t.slug));

const SCENARIO_KEYS = new Set(Object.keys(PROMPT_SCENARIOS));

const nonEmptyText = z.string().trim().min(1, "不能为空");

export const phraseSchema = z.object({
  zh: nonEmptyText,
  en: nonEmptyText,
});

export const promptVariableOptionSchema = z.object({
  value: z.string().trim().min(1, "选项值不能为空").max(80),
  label: phraseSchema,
});

export const promptVariableSchema = z.object({
  key: z.string().trim().min(1, "变量名不能为空").max(60).regex(PROMPT_VAR_KEY_RE, "变量名只能包含字母、数字和下划线"),
  label: phraseSchema,
  placeholder: phraseSchema,
  example: phraseSchema,
  multiline: z.boolean().optional(),
  required: z.boolean().optional(),
  options: z.array(promptVariableOptionSchema).min(1).max(20).optional(),
});

export const promptTemplateInputSchema = z
  .object({
    slug: z
      .string()
      .trim()
      .min(2, "slug 至少 2 个字符")
      .max(80, "slug 不超过 80 个字符")
      .regex(PROMPT_SLUG_RE, "slug 只能包含小写字母、数字和连字符"),
    kind: z.enum(PROMPT_KINDS),
    audience: z.enum(PROMPT_AUDIENCES),
    status: z.enum(PROMPT_STATUSES).optional(),
    title: phraseSchema,
    summary: phraseSchema,
    scenarios: z.array(z.string().trim().min(1)).min(1, "至少选择 1 个场景标签").max(6),
    modelFit: phraseSchema,
    modelEra: z.string().trim().max(40).default(""),
    filename: z.string().trim().min(1, "推荐文件名不能为空").max(120),
    variables: z.array(promptVariableSchema).max(20),
    body: phraseSchema,
    tips: z.array(phraseSchema).min(1, "至少提供 1 条使用建议").max(12),
    relatedTopics: z.array(z.string().trim().min(1)).max(12).default([]),
    sourceUrls: z.array(z.string().trim().url("参考链接必须是合法 URL")).max(12).default([]),
    sortOrder: z.number().int().min(0).max(10_000).default(100),
  })
  .superRefine((val, ctx) => {
    // 1. Validate scenario keys
    const seenScenarios = new Set<string>();
    for (let i = 0; i < val.scenarios.length; i++) {
      const key = val.scenarios[i]!;
      if (!SCENARIO_KEYS.has(key)) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["scenarios", i], message: `未知的场景标签：${key}` });
      } else if (seenScenarios.has(key)) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["scenarios", i], message: `场景标签重复：${key}` });
      }
      seenScenarios.add(key);
    }

    // 2. Validate relatedTopics against industry/topics.json
    const seenTopics = new Set<string>();
    for (let i = 0; i < val.relatedTopics.length; i++) {
      const slug = val.relatedTopics[i]!;
      if (!INDUSTRY_TOPIC_SLUGS.has(slug)) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["relatedTopics", i], message: `未在 industry/topics.json 中定义的主题：${slug}` });
      } else if (seenTopics.has(slug)) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["relatedTopics", i], message: `关联主题重复：${slug}` });
      }
      seenTopics.add(slug);
    }

    // 3. Validate unique variable keys
    const declaredKeys = new Set<string>();
    for (let i = 0; i < val.variables.length; i++) {
      const v = val.variables[i]!;
      if (declaredKeys.has(v.key)) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["variables", i, "key"], message: `变量名重复：${v.key}` });
      }
      declaredKeys.add(v.key);
    }

    // 4. Strict placeholder consistency between body.zh, body.en, and declared variables
    const zhKeys = new Set(extractPlaceholders(val.body.zh));
    const enKeys = new Set(extractPlaceholders(val.body.en));

    for (const key of zhKeys) {
      if (!declaredKeys.has(key)) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["body", "zh"], message: `中文正文包含未声明的变量占位符 {{${key}}}` });
      }
    }
    for (const key of enKeys) {
      if (!declaredKeys.has(key)) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["body", "en"], message: `英文正文包含未声明的变量占位符 {{${key}}}` });
      }
    }
    for (const key of declaredKeys) {
      if (!zhKeys.has(key)) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["variables"], message: `已声明变量 {{${key}}} 未在中文正文中使用` });
      }
      if (!enKeys.has(key)) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["variables"], message: `已声明变量 {{${key}}} 未在英文正文中使用` });
      }
    }
  });

export type PromptTemplateInput = z.infer<typeof promptTemplateInputSchema>;

/** Complete prior template revision stored in `prompt_templates.previous_revision` for one-click rollback. */
export const promptRevisionSnapshotSchema = z.object({
  version: z.number().int().min(1),
  status: z.enum(PROMPT_STATUSES),
  kind: z.enum(PROMPT_KINDS),
  audience: z.enum(PROMPT_AUDIENCES),
  title: phraseSchema,
  summary: phraseSchema,
  scenarios: z.array(z.string().trim().min(1)).min(1).max(6),
  modelFit: phraseSchema,
  modelEra: z.string().trim().max(40).default(""),
  filename: z.string().trim().min(1).max(120),
  variables: z.array(promptVariableSchema).max(20),
  body: phraseSchema,
  tips: z.array(phraseSchema).min(1).max(12),
  relatedTopics: z.array(z.string().trim().min(1)).max(12).default([]),
  sourceUrls: z.array(z.string().trim()).max(12).default([]),
  sortOrder: z.number().int().min(0).max(10_000).default(100),
  reviewedAt: z.string().nullable().default(null),
  publishedAt: z.string().nullable().default(null),
  savedAt: z.string(),
  savedBy: z.string(),
  proposalId: z.number().int().positive().nullable().default(null),
});

export type PromptTemplateRevisionSnapshot = z.infer<typeof promptRevisionSnapshotSchema>;

export interface PromptGuardFailure {
  readonly code: string;
  readonly message: Phrase;
}

export interface PromptReviewScores {
  readonly utility: number;
  readonly differentiation: number;
  readonly bilingual: number;
  readonly faithfulness: number;
  readonly safety: number;
}

export interface PromptReviewDetail {
  readonly guard: {
    readonly passed: boolean;
    readonly failures: readonly PromptGuardFailure[];
    readonly maxTitleSimilarity?: number;
    readonly maxBodySimilarity?: number;
    readonly mostSimilarSlug?: string | null;
  };
  readonly scores?: PromptReviewScores;
  readonly riskFlags: readonly string[];
  readonly reason?: Phrase;
  readonly reviewerModel: string | null;
  readonly reviewedAt: string;
  readonly decision: PromptReviewDecision;
}

export interface PromptAutoPublishQuota {
  readonly windowDays: number;
  readonly newUsed: number;
  readonly newLimit: number;
  readonly updateUsed: number;
  readonly updateLimit: number;
}

/** Public representation returned by /api/v1/prompts and consumed by public web routes, MCP, and Agent API. */
export interface PublicPromptTemplate extends PromptTemplate {
  readonly modelEra?: string;
  readonly sourceUrls?: readonly string[];
  readonly sortOrder?: number;
  readonly version?: number;
  readonly reviewedAt?: string | null;
  readonly publishedAt?: string | null;
  readonly updatedAt?: string | null;
}

/** Full administrative representation returned by /api/admin/prompts. */
export interface AdminPromptTemplate extends PublicPromptTemplate {
  readonly status: PromptStatus;
  readonly modelEra: string;
  readonly sourceUrls: readonly string[];
  readonly sortOrder: number;
  readonly version: number;
  readonly reviewedAt: string | null;
  readonly publishedAt: string | null;
  readonly previousSnapshot?: PromptTemplateRevisionSnapshot | null;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface PromptProposalSourceArticle {
  readonly id: string;
  readonly title: string;
  readonly url: string;
}

export interface AdminPromptProposal {
  readonly id: number;
  readonly proposalKind: ProposalKind;
  readonly targetSlug: string | null;
  readonly status: ProposalStatus;
  readonly fingerprint: string;
  readonly draft: PromptTemplateInput;
  readonly rationale: Phrase;
  readonly sourceArticleIds: readonly string[];
  readonly sourceUrls: readonly string[];
  readonly sourceArticles?: readonly PromptProposalSourceArticle[];
  readonly targetCurrent?: AdminPromptTemplate | null;
  readonly modelUsed: string | null;
  readonly reviewState: PromptReviewState;
  readonly reviewScore: number | null;
  readonly reviewRiskLevel: PromptRiskLevel | null;
  readonly reviewDetail: PromptReviewDetail | null;
  readonly reviewedBy: string | null;
  readonly reviewedAt: string | null;
  readonly createdAt: string;
}

export interface PublicPromptsListResponse {
  readonly items: readonly PublicPromptTemplate[];
  readonly total: number;
  readonly revision: string;
}

export interface PublicPromptDetailResponse {
  readonly item: PublicPromptTemplate;
  readonly related: readonly PublicPromptTemplate[];
  readonly revision: string;
}

export interface AdminPromptsPayload {
  readonly csrf: string;
  readonly templates: readonly AdminPromptTemplate[];
  readonly counts: {
    readonly all: number;
    readonly published: number;
    readonly draft: number;
    readonly archived: number;
  };
  readonly pendingProposalCount: number;
  readonly curationEnabled: boolean;
  readonly autoReviewEnabled: boolean;
  readonly autoPublishEnabled: boolean;
  readonly autoPublishQuota: PromptAutoPublishQuota;
  readonly topics: readonly IndustryTopicOption[];
}

export interface AdminProposalsPayload {
  readonly items: readonly AdminPromptProposal[];
  readonly counts: {
    readonly pending: number;
    readonly approved: number;
    readonly rejected: number;
  };
}

export interface PromptImportItemResult {
  readonly index: number;
  readonly slug: string;
  readonly ok: boolean;
  readonly action?: "inserted" | "updated" | "skipped" | "valid";
  readonly errors?: readonly string[];
}

export interface PromptImportResponse {
  readonly dryRun: boolean;
  readonly total: number;
  readonly validCount: number;
  readonly invalidCount: number;
  readonly inserted: number;
  readonly updated: number;
  readonly skipped: number;
  readonly results: readonly PromptImportItemResult[];
}

/** Resolve stored scenario keys into PromptScenario objects (skipping any unknown legacy keys). */
export function resolvePromptScenarios(keys: readonly string[]): PromptScenario[] {
  const out: PromptScenario[] = [];
  for (const key of keys) {
    const found = (PROMPT_SCENARIOS as Record<string, PromptScenario>)[key];
    if (found) out.push(found);
  }
  return out;
}

/** Validate raw template input and return structured human-readable errors. */
export function validatePromptTemplateInput(
  raw: unknown,
): { ok: true; data: PromptTemplateInput } | { ok: false; errors: string[] } {
  const parsed = promptTemplateInputSchema.safeParse(raw);
  if (parsed.success) return { ok: true, data: parsed.data };
  const errors = parsed.error.issues.map((issue) => {
    const where = issue.path.length ? `${issue.path.join(".")}: ` : "";
    return `${where}${issue.message}`;
  });
  return { ok: false, errors };
}

/** Convert a static V1 PromptTemplate into a validated PromptTemplateInput for seeding. */
export function catalogTemplateToInput(tpl: PromptTemplate, sortOrder: number, modelEra = "2026-q4"): PromptTemplateInput {
  return {
    slug: tpl.slug,
    kind: tpl.kind as PromptKind,
    audience: tpl.audience as PromptAudience,
    status: "published",
    title: L(tpl.title.zh, tpl.title.en),
    summary: L(tpl.summary.zh, tpl.summary.en),
    scenarios: tpl.scenarios.map((s) => s.key),
    modelFit: L(tpl.modelFit.zh, tpl.modelFit.en),
    modelEra,
    filename: tpl.filename,
    variables: tpl.variables.map((v) => ({
      key: v.key,
      label: L(v.label.zh, v.label.en),
      placeholder: L(v.placeholder.zh, v.placeholder.en),
      example: L(v.example.zh, v.example.en),
      ...(v.multiline ? { multiline: true } : {}),
      ...(v.required ? { required: true } : {}),
      ...(v.options?.length
        ? { options: v.options.map((o) => ({ value: o.value, label: L(o.label.zh, o.label.en) })) }
        : {}),
    })),
    body: L(tpl.body.zh, tpl.body.en),
    tips: tpl.tips.map((tip) => L(tip.zh, tip.en)),
    relatedTopics: [...tpl.relatedTopics],
    sourceUrls: [],
    sortOrder,
  };
}
