// Phase 2 Worker curation for modules/prompts:
// - Discover new bilingual prompt/agent template proposals from recent high-score selected articles.
// - Propose freshness updates for stale (>90d unreviewed) or topic-updated published templates.
// All model calls flow through chatJson() -> providers/receipts.ts with budget circuit breaking,
// gated by both MODEL_CALLS_ENABLED and PROMPTS_CURATION_ENABLED=true. Proposals are always pending.
import { z } from "zod";
import { modelCallsEnabled } from "@aihot/backend/config";
import { sql } from "@aihot/backend/db";
import { modelRoute } from "@aihot/backend/editorial/models";
import { sha256 } from "@aihot/backend/lib/ids";
import { shutdownSignal } from "@aihot/backend/lib/shutdown";
import { chatJson } from "@aihot/backend/providers/llm";
import { completeReceipt, stopsBatchRun } from "@aihot/backend/providers/receipts";
import { PROMPT_SCENARIO_LIST } from "../catalog.ts";
import { INDUSTRY_TOPICS, promptTemplateInputSchema } from "../schema.ts";
import { listPublishedPrompts } from "./read.ts";

export function promptsCurationEnabled(): boolean {
  return modelCallsEnabled() && process.env.PROMPTS_CURATION_ENABLED === "true";
}

/** Check whether `now` matches the target hour and minute in Europe/Dublin (handles GMT/IST DST automatically). */
export function isDublinSlot(now: Date, targetHour: number, targetMinute: number): boolean {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Europe/Dublin",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).formatToParts(now);
  const hour = Number(parts.find((p) => p.type === "hour")?.value ?? "-1");
  const minute = Number(parts.find((p) => p.type === "minute")?.value ?? "-1");
  return hour === targetHour && minute === targetMinute;
}

const DISCOVERY_KEYWORDS = [
  "prompt", "system prompt", "agents.md", "skill.md", "claude.md", "workflow",
  "agent", "skill", "mcp", "cursor", "claude code", "codex", "coding agent",
  "提示词", "工作流", "智能体", "规范", "模板", "教程", "最佳实践", "技能",
];

const DISCOVERY_CATEGORIES = new Set(["tutorials", "tools", "engineering", "agents", "models", "products"]);

interface CandidateArticle {
  article_id: string;
  title: string;
  summary: string | null;
  reason: string | null;
  category: string | null;
  tags: string[];
  score: string | number | null;
  url: string;
  timeline_at: Date;
}

function isDiscoveryCandidate(article: CandidateArticle): boolean {
  const hay = [article.title, article.summary ?? "", article.reason ?? "", ...(article.tags ?? [])].join(" ").toLowerCase();
  if (article.category && DISCOVERY_CATEGORIES.has(article.category.toLowerCase())) {
    if (DISCOVERY_KEYWORDS.some((kw) => hay.includes(kw))) return true;
  }
  return DISCOVERY_KEYWORDS.some((kw) => hay.includes(kw));
}

const discoverModelSchema = z.object({
  worthProposing: z.boolean(),
  rationaleZh: z.string().trim().default(""),
  rationaleEn: z.string().trim().default(""),
  template: promptTemplateInputSchema.optional(),
});

const refreshModelSchema = z.object({
  needsUpdate: z.boolean(),
  rationaleZh: z.string().trim().default(""),
  rationaleEn: z.string().trim().default(""),
  template: promptTemplateInputSchema.optional(),
});

const VALID_SCENARIO_KEYS = PROMPT_SCENARIO_LIST.map((s) => s.key).join(", ");
const VALID_TOPIC_SLUGS = INDUSTRY_TOPICS.slice(0, 40).map((t) => t.slug).join(", ");

const DISCOVER_SYSTEM_PROMPT = `You are a senior editor curating a bilingual (Chinese + English) Prompt & Agent Template Library for AI practitioners and everyday knowledge workers.
Given a recent high-signal AI article and the list of existing templates, decide if the article introduces a genuinely reusable, concrete prompt, system prompt, agent config (e.g. AGENTS.md / SKILL.md), or multi-step workflow that is NOT already covered.
If NOT worth proposing, return {"worthProposing": false, "rationaleZh": "...", "rationaleEn": "..."}.
If worth proposing, return {"worthProposing": true, "rationaleZh": "...", "rationaleEn": "...", "template": {...}}.
Strict rules for template:
- slug: lowercase letters, digits, hyphens only (e.g. "mcp-tool-spec").
- kind: one of "prompt" | "system" | "agent-config" | "workflow".
- audience: one of "general" | "builder" | "both".
- title, summary, modelFit, body: objects with non-empty "zh" and "en" strings.
- scenarios: 1 to 3 keys from [${VALID_SCENARIO_KEYS}].
- relatedTopics: 1 to 5 slugs strictly from [${VALID_TOPIC_SLUGS}].
- variables: array of { key, label: {zh,en}, placeholder: {zh,en}, example: {zh,en}, required?, multiline? }.
- Every {{key}} in body.zh AND body.en MUST match variables keys 1-to-1 (no undeclared placeholders, no unused variables).
- tips: 2 to 4 objects with non-empty {zh, en}.
- Return valid JSON only.`;

const REFRESH_SYSTEM_PROMPT = `You are a senior editor maintaining a bilingual (Chinese + English) Prompt & Agent Template Library.
Review an existing published template alongside recent AI developments.
Only propose an update if the template has outdated model recommendations, obsolete practices, or clear improvements backed by recent developments.
Keep the template's slug and core intent intact; focus updates on outdated phrasing, modelFit, modelEra, tips, or body refinements.
If no update is needed, return {"needsUpdate": false, "rationaleZh": "...", "rationaleEn": "..."}.
If an update is warranted, return {"needsUpdate": true, "rationaleZh": "...", "rationaleEn": "...", "template": {...}} where every {{key}} in body.zh and body.en matches variables 1-to-1, scenarios come from [${VALID_SCENARIO_KEYS}], and relatedTopics come from [${VALID_TOPIC_SLUGS}].
Return valid JSON only.`;

export interface CurationRunResult {
  mode: "discover" | "refresh";
  skipped?: string;
  scanned: number;
  proposed: number;
  deduped: number;
  proposalIds: number[];
  stoppedEarly?: string;
}

export async function discoverPromptProposals(opts: {
  now?: Date;
  lookbackDays?: number;
  enqueueReview?: (proposalId: number) => Promise<unknown>;
} = {}): Promise<CurationRunResult> {
  if (!promptsCurationEnabled()) {
    return { mode: "discover", skipped: "disabled", scanned: 0, proposed: 0, deduped: 0, proposalIds: [] };
  }

  const now = opts.now ?? new Date();
  const lookbackDays = opts.lookbackDays ?? 10;
  const cutoff = new Date(now.getTime() - lookbackDays * 86_400_000);

  const [articles, existingTemplates] = await Promise.all([
    sql<CandidateArticle[]>`
      SELECT article_id, title, summary, reason, category, tags, score, url, timeline_at
      FROM publications
      WHERE selected = true
        AND visibility <> 'withdrawn'
        AND timeline_at >= ${cutoff}
      ORDER BY score DESC NULLS LAST, timeline_at DESC
      LIMIT 60
    `,
    sql<{ slug: string; title_zh: string; title_en: string }[]>`
      SELECT slug, title_zh, title_en FROM prompt_templates ORDER BY sort_order ASC
    `,
  ]);

  const candidates = articles.filter(isDiscoveryCandidate);
  if (!candidates.length) {
    return { mode: "discover", scanned: 0, proposed: 0, deduped: 0, proposalIds: [] };
  }

  const fingerprints = candidates.map((a) => sha256(`discover:${a.article_id}`));
  const existingFpRows = await sql<{ fingerprint: string }[]>`
    SELECT fingerprint FROM prompt_proposals WHERE fingerprint = ANY(${fingerprints})
  `;
  const existingFps = new Set(existingFpRows.map((r) => r.fingerprint));

  const existingSummary = existingTemplates.map((t) => `- ${t.slug}: ${t.title_zh} / ${t.title_en}`).join("\n");
  const { model, fallbackModel } = await modelRoute("prompts_curate");

  let scanned = 0;
  let proposed = 0;
  let deduped = 0;
  const proposalIds: number[] = [];
  let stoppedEarly: string | undefined;

  for (let i = 0; i < candidates.length; i++) {
    if (shutdownSignal.signal.aborted) {
      stoppedEarly = "shutdown";
      break;
    }
    const article = candidates[i]!;
    const fingerprint = fingerprints[i]!;
    if (existingFps.has(fingerprint)) {
      deduped++;
      continue;
    }
    scanned++;

    try {
      const result = await chatJson({
        model,
        fallbackModel,
        purpose: "prompts_discover",
        subject: article.article_id,
        promptVersion: "prompts-discover-v1",
        system: DISCOVER_SYSTEM_PROMPT,
        user: [
          `Existing templates (${existingTemplates.length}):`,
          existingSummary || "(none)",
          "",
          `Candidate article (${article.article_id}):`,
          `Title: ${article.title}`,
          `URL: ${article.url}`,
          `Category: ${article.category ?? "-"}`,
          `Tags: ${(article.tags ?? []).join(", ")}`,
          `Summary: ${article.summary ?? ""}`,
          `Editorial Reason: ${article.reason ?? ""}`,
        ].join("\n"),
        schema: discoverModelSchema,
        deferPaid: true,
        maxTokens: 3500,
      });

      const insertedId = await sql.begin(async (tx) => {
        let newId: number | null = null;
        if (result.data.worthProposing && result.data.template) {
          const draft = {
            ...result.data.template,
            sourceUrls: result.data.template.sourceUrls.length ? result.data.template.sourceUrls : [article.url],
          };
          const inserted = await tx<{ id: string | number }[]>`
            INSERT INTO prompt_proposals (
              proposal_kind, target_slug, status, fingerprint, draft,
              rationale_zh, rationale_en, source_article_ids, source_urls, model_used
            ) VALUES (
              'new', NULL, 'pending', ${fingerprint}, ${tx.json(draft as never)},
              ${result.data.rationaleZh}, ${result.data.rationaleEn},
              ${[article.article_id]}, ${[article.url]}, ${result.model}
            )
            ON CONFLICT (fingerprint) DO NOTHING
            RETURNING id
          `;
          if (inserted.length > 0) newId = Number(inserted[0]!.id);
        }
        await completeReceipt(tx, result.receiptId);
        return newId;
      });

      if (insertedId !== null) {
        proposed++;
        proposalIds.push(insertedId);
        if (opts.enqueueReview) {
          await opts.enqueueReview(insertedId).catch(() => {});
        }
      }
    } catch (error) {
      if (stopsBatchRun(error)) {
        stoppedEarly = (error as Error).message.slice(0, 120);
        break;
      }
    }
  }

  return { mode: "discover", scanned, proposed, deduped, proposalIds, ...(stoppedEarly ? { stoppedEarly } : {}) };
}

export async function refreshPromptProposals(opts: {
  now?: Date;
  staleDays?: number;
  recentDays?: number;
  enqueueReview?: (proposalId: number) => Promise<unknown>;
} = {}): Promise<CurationRunResult> {
  if (!promptsCurationEnabled()) {
    return { mode: "refresh", skipped: "disabled", scanned: 0, proposed: 0, deduped: 0, proposalIds: [] };
  }

  const now = opts.now ?? new Date();
  const staleDays = opts.staleDays ?? 90;
  const recentDays = opts.recentDays ?? 14;
  const staleCutoffMs = now.getTime() - staleDays * 86_400_000;
  const recentCutoff = new Date(now.getTime() - recentDays * 86_400_000);
  const periodKey = `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, "0")}`;

  const [published, recentArticles, pendingTargets] = await Promise.all([
    listPublishedPrompts({ sort: "featured" }),
    sql<CandidateArticle[]>`
      SELECT article_id, title, summary, reason, category, tags, score, url, timeline_at
      FROM publications
      WHERE selected = true
        AND visibility <> 'withdrawn'
        AND timeline_at >= ${recentCutoff}
      ORDER BY score DESC NULLS LAST, timeline_at DESC
      LIMIT 40
    `,
    sql<{ target_slug: string }[]>`
      SELECT DISTINCT target_slug FROM prompt_proposals
      WHERE status = 'pending' AND proposal_kind = 'update' AND target_slug IS NOT NULL
    `,
  ]);

  if (!published.length) {
    return { mode: "refresh", scanned: 0, proposed: 0, deduped: 0, proposalIds: [] };
  }

  const pendingTargetSet = new Set(pendingTargets.map((r) => r.target_slug));
  const { model, fallbackModel } = await modelRoute("prompts_curate");

  let scanned = 0;
  let proposed = 0;
  let deduped = 0;
  const proposalIds: number[] = [];
  let stoppedEarly: string | undefined;

  for (const tpl of published) {
    if (shutdownSignal.signal.aborted) {
      stoppedEarly = "shutdown";
      break;
    }
    if (pendingTargetSet.has(tpl.slug)) {
      deduped++;
      continue;
    }

    const reviewedMs = tpl.reviewedAt ? Date.parse(tpl.reviewedAt) : 0;
    const isStale = !reviewedMs || reviewedMs < staleCutoffMs;
    const topicSet = new Set(tpl.relatedTopics.map((s) => s.toLowerCase()));
    const relatedRecent = recentArticles.filter((a) => {
      const hay = [a.title, a.summary ?? "", ...(a.tags ?? [])].join(" ").toLowerCase();
      for (const topic of topicSet) {
        if (hay.includes(topic.replaceAll("-", " ")) || hay.includes(topic)) return true;
      }
      return false;
    }).slice(0, 5);

    if (!isStale && relatedRecent.length === 0) continue;

    const recentIds = relatedRecent.map((a) => a.article_id).sort();
    const fingerprint = sha256(`refresh:${tpl.slug}:${periodKey}:${recentIds.join(",")}`);
    const [existingFp] = await sql<{ id: string }[]>`
      SELECT id FROM prompt_proposals WHERE fingerprint = ${fingerprint} LIMIT 1
    `;
    if (existingFp) {
      deduped++;
      continue;
    }

    scanned++;

    try {
      const result = await chatJson({
        model,
        fallbackModel,
        purpose: "prompts_refresh",
        subject: tpl.slug,
        promptVersion: "prompts-refresh-v1",
        system: REFRESH_SYSTEM_PROMPT,
        user: [
          `Current template (${tpl.slug}, reviewedAt=${tpl.reviewedAt ?? "never"}, modelEra=${tpl.modelEra ?? "unset"}):`,
          JSON.stringify({
            slug: tpl.slug,
            kind: tpl.kind,
            audience: tpl.audience,
            title: tpl.title,
            summary: tpl.summary,
            scenarios: tpl.scenarios.map((s) => s.key),
            modelFit: tpl.modelFit,
            modelEra: tpl.modelEra ?? "",
            filename: tpl.filename,
            variables: tpl.variables,
            body: tpl.body,
            tips: tpl.tips,
            relatedTopics: tpl.relatedTopics,
            sortOrder: tpl.sortOrder ?? 100,
          }),
          "",
          `Recent related articles (${relatedRecent.length}):`,
          relatedRecent.map((a) => `- [${a.article_id}] ${a.title} (${a.url}): ${a.summary ?? ""}`).join("\n") || "(none; triggered by >90 days since last review)",
        ].join("\n"),
        schema: refreshModelSchema,
        deferPaid: true,
        maxTokens: 3500,
      });

      const insertedId = await sql.begin(async (tx) => {
        let newId: number | null = null;
        if (result.data.needsUpdate && result.data.template) {
          const draft = { ...result.data.template, slug: tpl.slug };
          const inserted = await tx<{ id: string | number }[]>`
            INSERT INTO prompt_proposals (
              proposal_kind, target_slug, status, fingerprint, draft,
              rationale_zh, rationale_en, source_article_ids, source_urls, model_used
            ) VALUES (
              'update', ${tpl.slug}, 'pending', ${fingerprint}, ${tx.json(draft as never)},
              ${result.data.rationaleZh}, ${result.data.rationaleEn},
              ${recentIds}, ${relatedRecent.map((a) => a.url)}, ${result.model}
            )
            ON CONFLICT (fingerprint) DO NOTHING
            RETURNING id
          `;
          if (inserted.length > 0) newId = Number(inserted[0]!.id);
        }
        await completeReceipt(tx, result.receiptId);
        return newId;
      });

      if (insertedId !== null) {
        proposed++;
        proposalIds.push(insertedId);
        if (opts.enqueueReview) {
          await opts.enqueueReview(insertedId).catch(() => {});
        }
      }
    } catch (error) {
      if (stopsBatchRun(error)) {
        stoppedEarly = (error as Error).message.slice(0, 120);
        break;
      }
    }
  }

  return { mode: "refresh", scanned, proposed, deduped, proposalIds, ...(stoppedEarly ? { stoppedEarly } : {}) };
}
