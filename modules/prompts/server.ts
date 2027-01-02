// Server integration for modules/prompts:
// - Public & Admin HTTP routes
// - /api/v1/agent/prompts, MCP get_prompts, sitemap, and llms.txt reading from backend/read.ts
// - Phase 2 Worker model step, queue, Europe/Dublin DST-aware schedules, and bounded table retention
import { z } from "zod";
import type { Locale } from "@aihot/contracts/i18n";
import { mcpToolName } from "@aihot/contracts/mcp";
import { SITE } from "@aihot/site";
import { config } from "@aihot/backend/config";
import { enqueueOn, MIN_QUEUE_DELETE_AFTER_SECONDS } from "@aihot/backend/jobs/queue";
import { defineQueue, defineServerModule, type ServerModule } from "@aihot/backend/modules";
import { siteUrl } from "@aihot/backend/publication/links";
import { registerAdminPromptRoutes, type CurateJobPayload, type ReviewJobPayload } from "./api/admin.ts";
import { registerPublicPromptRoutes } from "./api/public.ts";
import {
  discoverPromptProposals,
  isDublinSlot,
  promptsCurationEnabled,
  refreshPromptProposals,
} from "./backend/curation.ts";
import {
  getPublishedPromptBySlug,
  listPublishedPrompts,
  revisionForPrompt,
  revisionForPrompts,
} from "./backend/read.ts";
import {
  listUnreviewedPendingProposalIds,
  promoteDeferredProposals,
  promptsAutoPublishEnabled,
  promptsAutoReviewEnabled,
  reviewPromptProposal,
} from "./backend/review.ts";
import { countPendingPromptProposals, prunePromptProposals } from "./backend/store.ts";
import { PROMPT_KINDS, type PromptKind } from "./catalog.ts";
import {
  formatPromptDetailMarkdown,
  formatPromptDetailStructured,
  formatPromptNotFound,
  formatPromptsIndexMarkdown,
  formatPromptsIndexStructured,
} from "./render.ts";

const TOOL = "get_prompts";
const TOOL_NAME = mcpToolName(TOOL);
const CJK_RE = /[\u3400-\u9fff\uf900-\ufaff]/;

export const GET_PROMPTS_INPUT = z.strictObject({
  kind: z.enum(PROMPT_KINDS).optional().describe("Optional template kind: prompt, system, agent-config, or workflow."),
  audience: z.enum(["general", "builder"]).optional().describe("Optional audience: general (everyday & productivity) or builder (developers & agents). Templates tagged both match either audience."),
  q: z.string().max(120).optional().describe("Optional keyword search across titles, summaries, scenarios, filenames, and bodies (Chinese or English)."),
  slug: z.string().max(80).optional().describe("Optional exact template slug to retrieve the full prompt body, variable definitions, and usage tips."),
  lang: z.enum(["en", "zh"]).optional().describe("Optional response language: en or zh. Defaults to en (or zh when q contains Chinese)."),
});

function resolveLang(args: { lang?: unknown; q?: unknown }): Locale {
  if (args.lang === "zh" || args.lang === "en") return args.lang;
  if (typeof args.q === "string" && CJK_RE.test(args.q)) return "zh";
  return "en";
}

export const promptsReviewQueue = defineQueue<ReviewJobPayload>({
  name: "prompts.review",
  options: {
    notify: true,
    policy: "short",
    retryLimit: 2,
    retryDelay: 60,
    retryBackoff: true,
    expireInSeconds: 600,
    deleteAfterSeconds: MIN_QUEUE_DELETE_AFTER_SECONDS,
  },
  worker: { batchSize: 1, pollingIntervalSeconds: 5 },
  run: async (jobs) => {
    const results = [];
    for (const job of jobs) {
      results.push(await reviewPromptProposal(job.proposalId));
    }
    return results;
  },
});

export const promptsCurateQueue = defineQueue<CurateJobPayload>({
  name: "prompts.curate",
  options: {
    notify: true,
    policy: "short",
    retryLimit: 1,
    retryDelay: 60,
    expireInSeconds: 1800,
    deleteAfterSeconds: MIN_QUEUE_DELETE_AFTER_SECONDS,
  },
  worker: { batchSize: 1, pollingIntervalSeconds: 5 },
  run: async (jobs) => {
    const enqueueReview = promptsAutoReviewEnabled()
      ? (proposalId: number) =>
          enqueueOn(
            promptsReviewQueue,
            { proposalId, trigger: "curate" },
            { singletonKey: `prompts-review:${proposalId}` },
          )
      : undefined;
    const results = [];
    for (const job of jobs) {
      if (job.mode === "discover") results.push(await discoverPromptProposals({ enqueueReview }));
      else results.push(await refreshPromptProposals({ enqueueReview }));
    }
    return results;
  },
});

export const promptsServer: ServerModule = defineServerModule({
  name: "prompts",
  adminNavCounts: async () => ({
    "prompts-proposals": await countPendingPromptProposals(),
  }),
  tables: {
    prompt_templates: "core",
    prompt_proposals: "bounded",
  },
  models: {
    prompts_curate: {
      label: "提示词提案与保鲜（从精选文章发现新模板、复核旧模板时效）",
      env: "PROMPTS_CURATE_MODEL",
      purposes: ["prompts_discover", "prompts_refresh"],
    },
    prompts_review: {
      label: "提示词自动风险评审（独立裁判打分与自动发布把关）",
      env: "PROMPTS_REVIEW_MODEL",
      purposes: ["prompts_review"],
    },
  },
  queues: [promptsCurateQueue, promptsReviewQueue],
  schedules: [
    {
      // Ireland (Europe/Dublin) Wednesday & Saturday 05:30 -> Beijing 12:30 (IST) / 13:30 (GMT).
      name: "prompts.discover",
      cron: "30 12,13 * * 3,6",
      when: () => promptsCurationEnabled(),
      hasWork: (result) => Boolean(result && typeof result === "object" && (result as { queued?: boolean }).queued),
      run: async () => {
        if (!isDublinSlot(new Date(), 5, 30)) return { skipped: "dst-slot" };
        const jobId = await enqueueOn(promptsCurateQueue, { mode: "discover", trigger: "schedule" });
        return { queued: true, jobId };
      },
    },
    {
      // Ireland (Europe/Dublin) Sunday 06:00 -> Beijing 13:00 (IST) / 14:00 (GMT).
      name: "prompts.refresh",
      cron: "0 13,14 * * 0",
      when: () => promptsCurationEnabled(),
      hasWork: (result) => Boolean(result && typeof result === "object" && (result as { queued?: boolean }).queued),
      run: async () => {
        if (!isDublinSlot(new Date(), 6, 0)) return { skipped: "dst-slot" };
        const jobId = await enqueueOn(promptsCurateQueue, { mode: "refresh", trigger: "schedule" });
        return { queued: true, jobId };
      },
    },
    {
      // Ireland (Europe/Dublin) daily 07:00 -> Beijing 14:00 (IST) / 15:00 (GMT).
      // Promotes highest-scoring deferred proposals when rolling 7-day quota opens and queues any unreviewed pending proposals.
      name: "prompts.review-sweep",
      cron: "0 14,15 * * *",
      when: () => promptsAutoReviewEnabled(),
      hasWork: (result) => {
        if (!result || typeof result !== "object") return false;
        const r = result as { promoted?: number; queued?: number; rejected?: number };
        return Boolean((r.promoted ?? 0) > 0 || (r.queued ?? 0) > 0 || (r.rejected ?? 0) > 0);
      },
      run: async () => {
        if (!isDublinSlot(new Date(), 7, 0)) return { skipped: "dst-slot" };
        const deferred = promptsAutoPublishEnabled()
          ? await promoteDeferredProposals()
          : { checked: 0, promoted: 0, rejected: 0, reQueued: 0, stillDeferred: 0 };
        const unreviewed = await listUnreviewedPendingProposalIds(20);
        for (const proposalId of unreviewed) {
          await enqueueOn(
            promptsReviewQueue,
            { proposalId, trigger: "schedule" },
            { singletonKey: `prompts-review:${proposalId}` },
          );
        }
        return {
          promoted: deferred.promoted,
          rejected: deferred.rejected,
          reQueued: deferred.reQueued,
          stillDeferred: deferred.stillDeferred,
          queued: unreviewed.length,
        };
      },
    },
  ],
  retention: async (now) => prunePromptProposals(now, 90),
  http: (app) => {
    registerPublicPromptRoutes(app);
    registerAdminPromptRoutes(app, promptsCurateQueue, promptsReviewQueue);
  },
  agent: {
    abilities: [
      {
        path: "/prompts",
        title: "提示词与 Agent 模板库",
        ask: "实用的提示词、系统指令、AGENTS.md / SKILL.md 配置与多步工作流模板",
        etagPrefix: "agent-prompts",
        cacheControl: "public, max-age=300, s-maxage=3600, must-revalidate",
        answer: async () => {
          const templates = await listPublishedPrompts({ sort: "featured" });
          return formatPromptsIndexMarkdown(templates, {
            siteName: SITE.name,
            baseUrl: config.siteUrl,
            lang: "zh",
            toolName: TOOL_NAME,
          });
        },
        mcp: {
          tool: TOOL,
          use: "for curated prompt templates, system prompts, AGENTS.md/SKILL.md configs and workflows",
          description: `Browse, filter, or fetch curated bilingual prompt templates, system prompts, agent configs (AGENTS.md, SKILL.md, subagent delegation), and multi-step workflows from ${SITE.name}. Call with {} for the full catalog index, filter by kind/audience/q, or pass slug to fetch the full template body and variable definitions.`,
          input: GET_PROMPTS_INPUT,
          run: async (rawArgs) => {
            const parsed = GET_PROMPTS_INPUT.parse(rawArgs);
            const lang = resolveLang(parsed);
            const opts = {
              siteName: SITE.name,
              baseUrl: config.siteUrl,
              lang,
              toolName: TOOL_NAME,
            };

            const slug = parsed.slug?.trim();
            if (slug) {
              const template = await getPublishedPromptBySlug(slug);
              if (!template) return formatPromptNotFound(slug, opts);
              return {
                text: formatPromptDetailMarkdown(template, opts),
                structured: formatPromptDetailStructured(template, opts),
              };
            }

            const q = parsed.q?.trim() || undefined;
            const kind: PromptKind | undefined = parsed.kind;
            const audience = parsed.audience;
            const matched = await listPublishedPrompts({ kind, audience, q, sort: "featured" });
            const indexOpts = {
              ...opts,
              filters: { kind, audience, q },
            };
            return {
              text: formatPromptsIndexMarkdown(matched, indexOpts),
              structured: formatPromptsIndexStructured(matched, indexOpts),
            };
          },
        },
      },
    ],
  },
  llms: async () => {
    const templates = await listPublishedPrompts({ sort: "featured" });
    return {
      pages: [
        `- [提示词与 Agent 模板库](${siteUrl("/prompts", "zh")}): 精选 ${templates.length} 套中英文提示词、系统指令、AGENTS.md / SKILL.md 配置与多步工作流，支持在线变量填槽、一键复制与 Markdown 下载（英文版：${siteUrl("/prompts", "en")}）；也可通过 /api/v1/agent/prompts 或 MCP 工具 ${TOOL_NAME} 读取`,
      ],
    };
  },
  sitemap: {
    entries: async (withRevisions) => {
      const templates = await listPublishedPrompts({ sort: "featured" });
      const indexRevision = withRevisions ? revisionForPrompts(templates) : undefined;
      const latestUpdate = templates.reduce<Date | null>((acc, tpl) => {
        if (!tpl.updatedAt) return acc;
        const d = new Date(tpl.updatedAt);
        return !acc || d > acc ? d : acc;
      }, null);
      return [
        {
          loc: "/prompts",
          english: true,
          ...(latestUpdate ? { lastmod: latestUpdate } : {}),
          ...(indexRevision ? { revision: indexRevision } : {}),
        },
        ...templates.map((tpl) => ({
          loc: `/prompts/${tpl.slug}`,
          english: true,
          ...(tpl.updatedAt ? { lastmod: new Date(tpl.updatedAt) } : {}),
          ...(withRevisions ? { revision: revisionForPrompt(tpl) } : {}),
        })),
      ];
    },
  },
});
