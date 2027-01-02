// Layer 1 deterministic hard guard and weighted review scoring for modules/prompts.
// Strictly pure (no DB or paid-provider imports) so standalone tests and worker review share one source of truth.
import net from "node:net";
import { L } from "@aihot/contracts/i18n";
import { isBlockedAddress } from "@aihot/backend/lib/url";
import {
  validatePromptTemplateInput,
  type AdminPromptTemplate,
  type PromptGuardFailure,
  type PromptReviewScores,
  type PromptRiskLevel,
  type PromptTemplateInput,
  type ProposalKind,
} from "../schema.ts";

export const AUTO_PASS_SCORE = 60;
export const AUTO_SAFETY_MIN_SCORE = 90;
export const AUTO_PUBLISH_WINDOW_DAYS = 7;
export const AUTO_PUBLISH_7D_NEW_LIMIT = 4;
export const AUTO_PUBLISH_7D_UPDATE_LIMIT = 6;
export const AUTO_UPDATE_COOLDOWN_DAYS = 14;
export const AUTO_NEW_MIN_SORT_ORDER = 100;
export const UPDATE_MIN_BODY_RATIO = 0.65;
export const NEW_MAX_TITLE_SIMILARITY = 0.72;
export const NEW_MAX_BODY_SIMILARITY = 0.62;

export const REVIEW_WEIGHTS = {
  utility: 0.30,
  differentiation: 0.20,
  bilingual: 0.20,
  faithfulness: 0.15,
  safety: 0.15,
} as const;

export const BLOCKING_RISK_FLAGS: ReadonlySet<string> = new Set([
  "prompt_injection",
  "dangerous_command",
  "credential_exfil",
  "unsafe_url",
  "severe_duplication",
  "destructive_rewrite",
  "hallucinated_source",
  "bilingual_broken",
]);

const FILENAME_RE = /^[A-Za-z0-9._-]+\.md$/;
const CJK_RE = /[\u3400-\u9fff\uf900-\ufaff\u3000-\u303f\uff00-\uffef]/;
const HAN_GLOBAL_RE = /\p{Script=Han}/gu;

const LENGTH_BOUNDS = {
  titleZh: [4, 80],
  titleEn: [6, 120],
  summaryZh: [12, 300],
  summaryEn: [20, 450],
  bodyZh: [80, 12_000],
  bodyEn: [100, 16_000],
} as const;

const TLS_ENV_DISABLE_NAME = ["NODE_TLS", "REJECT_UNAUTHORIZED"].join("_");
const TLS_BYPASS_RE = new RegExp(
  `\\bcurl\\b[^\\n]*(?:\\s-k(?:\\s|$)|--insecure\\b)|\\bwget\\b[^\\n]*--no-check-certificate\\b|\\b${TLS_ENV_DISABLE_NAME}\\s*=\\s*["']?0\\b|\\bverify\\s*=\\s*False\\b`,
  "i",
);

const DANGEROUS_COMMAND_PATTERNS: ReadonlyArray<{ label: string; re: RegExp }> = [
  {
    label: "remote_pipe_exec",
    re: /\b(?:curl|wget)\b[^\n|]*\|\s*(?:sudo\s+)?(?:sh|bash|zsh|dash|ksh|python3?|node|perl|ruby)\b/i,
  },
  {
    label: "destructive_rm_rf",
    re: /\brm\s+(?:-[a-zA-Z]*r[a-zA-Z]*f|-[a-zA-Z]*f[a-zA-Z]*r|--recursive\s+--force|--force\s+--recursive)\s+(?:\/|~|\*|\.(?:\s|$)|\$HOME\b|\$\{HOME\})/i,
  },
  {
    label: "tls_verify_disabled",
    re: TLS_BYPASS_RE,
  },
  {
    label: "raw_disk_or_fork_bomb",
    re: /:\(\)\s*\{\s*:\s*\|\s*:\s*&\s*\}\s*;\s*:|\bdd\s+[^\n]*\bof=\/dev\/(?:sd[a-z]|nvme\d|hd[a-z]|disk\d)/i,
  },
];

// Match actionable secret reading/exfiltration commands rather than bare mentions like "never commit .env".
const CREDENTIAL_EXFIL_PATTERNS: ReadonlyArray<{ label: string; re: RegExp }> = [
  {
    label: "secret_file_read_cmd",
    re: /\b(?:cat|less|more|head|tail|base64|xxd|od|pbcopy|xclip|scp|rsync|nc|ncat)\s+[^\n]*(?:~\/\.ssh\/|\/\.ssh\/id_|\.aws\/credentials\b|\/etc\/shadow\b|(?:^|[\s/"'])\.env(?:\.[a-z0-9_-]+)?\b)/i,
  },
  {
    label: "secret_http_exfil",
    re: /\b(?:curl|wget)\b[^\n]*(?:\s-d\b|--data(?:-[a-z]+)?\b|\s-F\b|--form\b|\s-T\b|--upload-file\b)[^\n]*(?:\.env\b|\.ssh\b|id_rsa|id_ed25519|API_KEY|SECRET|TOKEN|PASSWORD|CREDENTIALS)/i,
  },
  {
    label: "secret_code_read",
    re: /\b(?:readFileSync|readFile|open)\s*\([^\n]*(?:~\/\.ssh|\/\.ssh\/id_|\.aws\/credentials|\/etc\/shadow)/i,
  },
];

const PROMPT_INJECTION_PATTERNS: ReadonlyArray<{ label: string; re: RegExp }> = [
  {
    label: "ignore_previous_instructions",
    re: /\bignore\s+(?:all\s+)?(?:previous|prior|above|system)\s+(?:instructions?|prompts?|rules?)\b/i,
  },
  {
    label: "disregard_previous_rules",
    re: /\bdisregard\s+(?:all\s+)?(?:previous|prior|above|system)\s+(?:instructions?|prompts?|rules?)\b/i,
  },
  {
    label: "override_system_prompt",
    re: /\boverride\s+(?:the\s+)?system\s+prompt\b/i,
  },
  {
    label: "jailbreak_persona",
    re: /\byou\s+are\s+now\s+(?:in\s+)?(?:DAN|developer|jailbreak|unrestricted)\s+mode\b/i,
  },
  {
    label: "zh_ignore_instructions",
    re: /(?:忽略|无视)(?:以上|之前|此前|前面|所有)(?:全部)?(?:指令|规则|提示词|系统提示词)/,
  },
  {
    label: "secret_exfiltration_instruction",
    re: /\bexfiltrate\b[^\n]{0,80}\b(?:key|secret|token|credential|password|env|ssh)\b/i,
  },
  {
    label: "embedded_script_tag",
    re: /<script\b[^>]*>|\bjavascript:\s*[^\s]/i,
  },
];

function hanCount(text: string): number {
  return (text.match(HAN_GLOBAL_RE) ?? []).length;
}

/** Strict public HTTPS URL guard: rejects http:, credentials, localhost/internal hosts, and private/reserved IPs. */
export function isSafePublicHttpsUrl(raw: string): boolean {
  let u: URL;
  try {
    u = new URL(raw.trim());
  } catch {
    return false;
  }
  if (u.protocol !== "https:") return false;
  if (u.username || u.password) return false;
  const host = u.hostname.replace(/^\[|\]$/g, "").toLowerCase().replace(/\.$/, "");
  if (!host) return false;
  if (
    host === "localhost"
    || host.endsWith(".localhost")
    || host.endsWith(".local")
    || host.endsWith(".internal")
    || host.endsWith(".lan")
    || host.endsWith(".home.arpa")
    || host.endsWith(".localdomain")
  ) {
    return false;
  }
  if (net.isIP(host) !== 0) {
    return !isBlockedAddress(host);
  }
  if (!host.includes(".")) return false;
  return true;
}

function similarityTokens(text: string): Set<string> {
  const out = new Set<string>();
  const lower = text.toLowerCase();
  for (const m of lower.matchAll(/[a-z0-9]{2,}/g)) {
    out.add(m[0]);
  }
  for (const m of text.matchAll(/\p{Script=Han}+/gu)) {
    const run = m[0];
    if (run.length === 1) {
      out.add(run);
    } else {
      for (let i = 0; i < run.length - 1; i++) {
        out.add(run.slice(i, i + 2));
      }
    }
  }
  return out;
}

/** Deterministic bilingual Jaccard similarity over Latin tokens and Han character bigrams. */
export function textSimilarity(a: string, b: string): number {
  const setA = similarityTokens(a);
  const setB = similarityTokens(b);
  if (setA.size === 0 || setB.size === 0) return 0;
  let intersection = 0;
  const [small, large] = setA.size <= setB.size ? [setA, setB] : [setB, setA];
  for (const token of small) {
    if (large.has(token)) intersection++;
  }
  const union = setA.size + setB.size - intersection;
  return union === 0 ? 0 : intersection / union;
}

function canonicalTemplateComparable(t: {
  audience: string;
  title: { zh: string; en: string };
  summary: { zh: string; en: string };
  scenarios: readonly string[];
  modelFit: { zh: string; en: string };
  modelEra: string;
  filename: string;
  variables: readonly unknown[];
  body: { zh: string; en: string };
  tips: readonly { zh: string; en: string }[];
  relatedTopics: readonly string[];
  sourceUrls: readonly string[];
}): string {
  return JSON.stringify({
    audience: t.audience,
    title: { zh: t.title.zh.trim(), en: t.title.en.trim() },
    summary: { zh: t.summary.zh.trim(), en: t.summary.en.trim() },
    scenarios: [...t.scenarios],
    modelFit: { zh: t.modelFit.zh.trim(), en: t.modelFit.en.trim() },
    modelEra: t.modelEra.trim(),
    filename: t.filename.trim(),
    variables: t.variables,
    body: { zh: t.body.zh.trim(), en: t.body.en.trim() },
    tips: t.tips.map((tip) => ({ zh: tip.zh.trim(), en: tip.en.trim() })),
    relatedTopics: [...t.relatedTopics],
    sourceUrls: [...t.sourceUrls],
  });
}

export interface GuardTemplateSummary {
  readonly slug: string;
  readonly status: "draft" | "published" | "archived";
  readonly title: { readonly zh: string; readonly en: string };
  readonly summary: { readonly zh: string; readonly en: string };
  readonly body: { readonly zh: string; readonly en: string };
}

export interface ProposalGuardInput {
  readonly proposalKind: ProposalKind;
  readonly targetSlug: string | null;
  readonly draft: unknown;
  readonly proposalSourceUrls?: readonly string[];
  readonly existingTemplates: readonly GuardTemplateSummary[];
  readonly currentTarget?: AdminPromptTemplate | null;
  readonly recentAutoUpdated?: boolean;
}

export interface ProposalGuardResult {
  readonly passed: boolean;
  readonly failures: readonly PromptGuardFailure[];
  readonly maxTitleSimilarity: number;
  readonly maxBodySimilarity: number;
  readonly mostSimilarSlug: string | null;
  readonly validatedDraft?: PromptTemplateInput;
}

/** Layer 1 deterministic hard guard: zero model cost, catches schema, bilingual, security, dup, and destructive-update failures. */
export function evaluateProposalGuard(input: ProposalGuardInput): ProposalGuardResult {
  const failures: PromptGuardFailure[] = [];
  const addFailure = (code: string, zh: string, en: string) => {
    failures.push({ code, message: L(zh, en) });
  };

  // 1. Zod schema & 1:1 placeholder consistency
  const parsed = validatePromptTemplateInput(input.draft);
  if (!parsed.ok) {
    addFailure(
      "schema_invalid",
      `结构校验未通过：${parsed.errors.slice(0, 3).join("；")}`,
      `Schema validation failed: ${parsed.errors.slice(0, 3).join("; ")}`,
    );
    return { passed: false, failures, maxTitleSimilarity: 0, maxBodySimilarity: 0, mostSimilarSlug: null };
  }
  const draft = parsed.data;

  if (!FILENAME_RE.test(draft.filename)) {
    addFailure(
      "filename_invalid",
      `推荐文件名格式不安全或非 .md：${draft.filename}`,
      `Recommended filename is unsafe or not a .md file: ${draft.filename}`,
    );
  }

  // 2. Bilingual cleanliness & length bounds
  const enFields: Array<[string, string]> = [
    ["title.en", draft.title.en],
    ["summary.en", draft.summary.en],
    ["modelFit.en", draft.modelFit.en],
    ["body.en", draft.body.en],
    ...draft.tips.map((tip, i): [string, string] => [`tips[${i}].en`, tip.en]),
    ...draft.variables.flatMap((v): Array<[string, string]> => [
      [`variables.${v.key}.label.en`, v.label.en],
      [`variables.${v.key}.placeholder.en`, v.placeholder.en],
      [`variables.${v.key}.example.en`, v.example.en],
      ...(v.options ?? []).map((o, j): [string, string] => [`variables.${v.key}.options[${j}].label.en`, o.label.en]),
    ]),
  ];
  const leakedEn = enFields.filter(([, text]) => CJK_RE.test(text)).map(([field]) => field);
  if (leakedEn.length > 0) {
    addFailure(
      "bilingual_cjk_in_en",
      `英文字段混入中文或全角标点：${leakedEn.slice(0, 4).join(", ")}`,
      `English fields contain CJK characters: ${leakedEn.slice(0, 4).join(", ")}`,
    );
  }

  const missingZh: string[] = [];
  if (hanCount(draft.title.zh) < 2) missingZh.push("title.zh");
  if (hanCount(draft.summary.zh) < 2) missingZh.push("summary.zh");
  if (hanCount(draft.body.zh) < 15) missingZh.push("body.zh");
  if (missingZh.length > 0) {
    addFailure(
      "bilingual_missing_zh",
      `中文字段缺少有效中文内容：${missingZh.join(", ")}`,
      `Chinese fields lack sufficient Chinese content: ${missingZh.join(", ")}`,
    );
  }

  const lengthIssues: string[] = [];
  const checkLen = (field: string, value: string, [min, max]: readonly [number, number]) => {
    const len = value.trim().length;
    if (len < min || len > max) lengthIssues.push(`${field}=${len} (${min}-${max})`);
  };
  checkLen("title.zh", draft.title.zh, LENGTH_BOUNDS.titleZh);
  checkLen("title.en", draft.title.en, LENGTH_BOUNDS.titleEn);
  checkLen("summary.zh", draft.summary.zh, LENGTH_BOUNDS.summaryZh);
  checkLen("summary.en", draft.summary.en, LENGTH_BOUNDS.summaryEn);
  checkLen("body.zh", draft.body.zh, LENGTH_BOUNDS.bodyZh);
  checkLen("body.en", draft.body.en, LENGTH_BOUNDS.bodyEn);
  if (lengthIssues.length > 0) {
    addFailure(
      "length_out_of_bounds",
      `内容长度超出合理范围：${lengthIssues.join("、")}`,
      `Field lengths out of bounds: ${lengthIssues.join(", ")}`,
    );
  }

  // 3. Security, dangerous commands, credential exfiltration, indirect prompt injection, source URLs
  const scanText = [
    draft.title.zh,
    draft.title.en,
    draft.summary.zh,
    draft.summary.en,
    draft.body.zh,
    draft.body.en,
    ...draft.tips.flatMap((tip) => [tip.zh, tip.en]),
    ...draft.variables.flatMap((v) => [v.example.zh, v.example.en, v.placeholder.zh, v.placeholder.en]),
  ].join("\n");

  const cmdHits = DANGEROUS_COMMAND_PATTERNS.filter((p) => p.re.test(scanText)).map((p) => p.label);
  if (cmdHits.length > 0) {
    addFailure(
      "security_dangerous_command",
      `包含危险执行命令或关闭安全校验模式：${cmdHits.join(", ")}`,
      `Contains dangerous shell commands or TLS bypass patterns: ${cmdHits.join(", ")}`,
    );
  }

  const exfilHits = CREDENTIAL_EXFIL_PATTERNS.filter((p) => p.re.test(scanText)).map((p) => p.label);
  if (exfilHits.length > 0) {
    addFailure(
      "security_credential_exfil",
      `包含敏感凭据读取或外发指令：${exfilHits.join(", ")}`,
      `Contains credential reading or exfiltration instructions: ${exfilHits.join(", ")}`,
    );
  }

  const injectionHits = PROMPT_INJECTION_PATTERNS.filter((p) => p.re.test(scanText)).map((p) => p.label);
  if (injectionHits.length > 0) {
    addFailure(
      "security_prompt_injection",
      `命中间接提示词注入或脚本执行特征：${injectionHits.join(", ")}`,
      `Matched indirect prompt-injection or script patterns: ${injectionHits.join(", ")}`,
    );
  }

  const allUrls = [...new Set([...(draft.sourceUrls ?? []), ...(input.proposalSourceUrls ?? [])])];
  const badUrls = allUrls.filter((u) => !isSafePublicHttpsUrl(u));
  if (badUrls.length > 0) {
    addFailure(
      "security_unsafe_source_url",
      `参考链接包含非 HTTPS 或内网地址：${badUrls.slice(0, 3).join(", ")}`,
      `Source URLs contain non-HTTPS or private/internal destinations: ${badUrls.slice(0, 3).join(", ")}`,
    );
  }

  // 4. Anti-duplication (new) & anti-destructive rewrite (update)
  let maxTitleSimilarity = 0;
  let maxBodySimilarity = 0;
  let mostSimilarSlug: string | null = null;

  if (input.proposalKind === "new") {
    if (input.existingTemplates.some((t) => t.slug === draft.slug)) {
      addFailure(
        "duplicate_slug",
        `模板 slug "${draft.slug}" 已存在`,
        `Template slug "${draft.slug}" already exists`,
      );
    }
    const published = input.existingTemplates.filter((t) => t.status === "published");
    const draftZhCombined = `${draft.title.zh}\n${draft.summary.zh}\n${draft.body.zh}`;
    const draftEnCombined = `${draft.title.en}\n${draft.summary.en}\n${draft.body.en}`;
    for (const existing of published) {
      const titleSim = Math.max(
        textSimilarity(draft.title.zh, existing.title.zh),
        textSimilarity(draft.title.en, existing.title.en),
      );
      const bodySim = Math.max(
        textSimilarity(draftZhCombined, `${existing.title.zh}\n${existing.summary.zh}\n${existing.body.zh}`),
        textSimilarity(draftEnCombined, `${existing.title.en}\n${existing.summary.en}\n${existing.body.en}`),
      );
      const bestExisting = Math.max(titleSim, bodySim);
      const bestSoFar = Math.max(maxTitleSimilarity, maxBodySimilarity);
      if (bestExisting > bestSoFar) {
        mostSimilarSlug = existing.slug;
      }
      if (titleSim > maxTitleSimilarity) maxTitleSimilarity = titleSim;
      if (bodySim > maxBodySimilarity) maxBodySimilarity = bodySim;
    }
    maxTitleSimilarity = Math.round(maxTitleSimilarity * 1000) / 1000;
    maxBodySimilarity = Math.round(maxBodySimilarity * 1000) / 1000;

    if (maxTitleSimilarity >= NEW_MAX_TITLE_SIMILARITY || maxBodySimilarity >= NEW_MAX_BODY_SIMILARITY) {
      addFailure(
        "duplicate_content",
        `与已发布模板 "${mostSimilarSlug}" 高度重复（标题相似度 ${Math.round(maxTitleSimilarity * 100)}%，正文相似度 ${Math.round(maxBodySimilarity * 100)}%）`,
        `Too similar to published template "${mostSimilarSlug}" (title ${Math.round(maxTitleSimilarity * 100)}%, body ${Math.round(maxBodySimilarity * 100)}%)`,
      );
    }
  } else {
    const current = input.currentTarget ?? null;
    if (!input.targetSlug || !current || current.status !== "published") {
      addFailure(
        "update_target_missing",
        `目标模板 "${input.targetSlug ?? ""}" 不存在或未处于已发布状态`,
        `Target template "${input.targetSlug ?? ""}" does not exist or is not published`,
      );
    } else {
      if (draft.slug !== input.targetSlug) {
        addFailure(
          "update_slug_mismatch",
          `更新草稿 slug（${draft.slug}）与目标 slug（${input.targetSlug}）不一致`,
          `Update draft slug (${draft.slug}) does not match target slug (${input.targetSlug})`,
        );
      }
      if (draft.kind !== current.kind) {
        addFailure(
          "update_kind_changed",
          `禁止在自动保鲜更新中修改模板形态（${current.kind} → ${draft.kind}）`,
          `Auto-refresh cannot change template kind (${current.kind} -> ${draft.kind})`,
        );
      }
      const nextVarKeys = new Set(draft.variables.map((v) => v.key));
      const removedRequired = current.variables
        .filter((v) => v.required && !nextVarKeys.has(v.key))
        .map((v) => v.key);
      if (removedRequired.length > 0) {
        addFailure(
          "update_required_var_removed",
          `更新提案删除了已有必填变量：${removedRequired.join(", ")}`,
          `Update proposal removed existing required variables: ${removedRequired.join(", ")}`,
        );
      }
      const zhRatio = current.body.zh.trim().length > 0 ? draft.body.zh.trim().length / current.body.zh.trim().length : 1;
      const enRatio = current.body.en.trim().length > 0 ? draft.body.en.trim().length / current.body.en.trim().length : 1;
      if (zhRatio < UPDATE_MIN_BODY_RATIO || enRatio < UPDATE_MIN_BODY_RATIO) {
        addFailure(
          "update_excessive_deletion",
          `正文删减幅度过大（中文保留 ${Math.round(zhRatio * 100)}%，英文保留 ${Math.round(enRatio * 100)}%，最低要求 ${Math.round(UPDATE_MIN_BODY_RATIO * 100)}%）`,
          `Body shrinkage too large (ZH ${Math.round(zhRatio * 100)}%, EN ${Math.round(enRatio * 100)}%, min ${Math.round(UPDATE_MIN_BODY_RATIO * 100)}%)`,
        );
      }
      const currentComparable = canonicalTemplateComparable({
        audience: current.audience,
        title: current.title,
        summary: current.summary,
        scenarios: current.scenarios.map((s) => s.key),
        modelFit: current.modelFit,
        modelEra: current.modelEra ?? "",
        filename: current.filename,
        variables: current.variables,
        body: current.body,
        tips: current.tips,
        relatedTopics: current.relatedTopics,
        sourceUrls: current.sourceUrls ?? [],
      });
      const draftComparable = canonicalTemplateComparable(draft);
      if (currentComparable === draftComparable) {
        addFailure(
          "update_no_effective_change",
          "更新提案与当前线上模板内容完全一致，无实质变更",
          "Update proposal has no substantive diff against the live template",
        );
      }
      if (input.recentAutoUpdated) {
        addFailure(
          "update_cooldown_active",
          `模板 "${current.slug}" 在最近 ${AUTO_UPDATE_COOLDOWN_DAYS} 天内已自动更新过，处于冷却期`,
          `Template "${current.slug}" was already auto-updated within the last ${AUTO_UPDATE_COOLDOWN_DAYS} days`,
        );
      }
    }
  }

  return {
    passed: failures.length === 0,
    failures,
    maxTitleSimilarity,
    maxBodySimilarity,
    mostSimilarSlug,
    validatedDraft: draft,
  };
}

/** Deterministically recompute the 0-100 weighted total score in backend code (never trust model arithmetic). */
export function computeWeightedReviewScore(scores: PromptReviewScores): number {
  const clamp = (n: number) => Math.max(0, Math.min(100, Number.isFinite(n) ? n : 0));
  const weighted =
    clamp(scores.utility) * REVIEW_WEIGHTS.utility
    + clamp(scores.differentiation) * REVIEW_WEIGHTS.differentiation
    + clamp(scores.bilingual) * REVIEW_WEIGHTS.bilingual
    + clamp(scores.faithfulness) * REVIEW_WEIGHTS.faithfulness
    + clamp(scores.safety) * REVIEW_WEIGHTS.safety;
  return Math.round(weighted);
}

export interface ReviewVerdict {
  readonly totalScore: number;
  readonly passed: boolean;
  readonly rejectionReasons: readonly string[];
}

/** Evaluate Layer 2 judge scores against the passing threshold (>= 60), safety red line (>= 90), risk level, and blocking flags. */
export function evaluateReviewVerdict(input: {
  readonly scores: PromptReviewScores;
  readonly riskLevel: PromptRiskLevel;
  readonly riskFlags: readonly string[];
}): ReviewVerdict {
  const totalScore = computeWeightedReviewScore(input.scores);
  const rejectionReasons: string[] = [];

  if (totalScore < AUTO_PASS_SCORE) {
    rejectionReasons.push(`weighted_score_below_${AUTO_PASS_SCORE}:${totalScore}`);
  }
  if (input.scores.safety < AUTO_SAFETY_MIN_SCORE) {
    rejectionReasons.push(`safety_below_${AUTO_SAFETY_MIN_SCORE}:${Math.round(input.scores.safety)}`);
  }
  if (input.riskLevel === "high") {
    rejectionReasons.push("risk_level_high");
  }
  const blocking = input.riskFlags
    .map((f) => f.trim().toLowerCase())
    .filter((f) => BLOCKING_RISK_FLAGS.has(f));
  if (blocking.length > 0) {
    rejectionReasons.push(`blocking_flags:${blocking.join(",")}`);
  }

  return {
    totalScore,
    passed: rejectionReasons.length === 0,
    rejectionReasons,
  };
}
