// Server integration for modules/prompts: /api/v1/agent/prompts, MCP get_prompts tool, sitemap entries, and llms.txt.
import { z } from "zod";
import type { Locale } from "@aihot/contracts/i18n";
import { mcpToolName } from "@aihot/contracts/mcp";
import { SITE } from "@aihot/site";
import { config } from "@aihot/backend/config";
import { sha256, stableJson } from "@aihot/backend/lib/ids";
import { defineServerModule, type ServerModule } from "@aihot/backend/modules";
import { siteUrl } from "@aihot/backend/publication/links";
import { findPromptTemplate, PROMPT_KINDS, PROMPT_TEMPLATES, type PromptKind } from "./catalog.ts";
import {
  filterPromptTemplates,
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

export const promptsServer: ServerModule = defineServerModule({
  name: "prompts",
  agent: {
    abilities: [
      {
        path: "/prompts",
        title: "提示词与 Agent 模板库",
        ask: "实用的提示词、系统指令、AGENTS.md / SKILL.md 配置与多步工作流模板",
        etagPrefix: "agent-prompts",
        cacheControl: "public, max-age=300, s-maxage=3600, must-revalidate",
        answer: async () =>
          formatPromptsIndexMarkdown(PROMPT_TEMPLATES, {
            siteName: SITE.name,
            baseUrl: config.siteUrl,
            lang: "zh",
            toolName: TOOL_NAME,
          }),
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
              const template = findPromptTemplate(slug);
              if (!template) return formatPromptNotFound(slug, opts);
              return {
                text: formatPromptDetailMarkdown(template, opts),
                structured: formatPromptDetailStructured(template, opts),
              };
            }

            const q = parsed.q?.trim() || undefined;
            const kind: PromptKind | undefined = parsed.kind;
            const audience = parsed.audience;
            const matched = filterPromptTemplates(PROMPT_TEMPLATES, { kind, audience, q });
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
  llms: () => ({
    pages: [
      `- [提示词与 Agent 模板库](${siteUrl("/prompts", "zh")}): 精选 ${PROMPT_TEMPLATES.length} 套中英文提示词、系统指令、AGENTS.md / SKILL.md 配置与多步工作流，支持在线变量填槽、一键复制与 Markdown 下载（英文版：${siteUrl("/prompts", "en")}）；也可通过 /api/v1/agent/prompts 或 MCP 工具 ${TOOL_NAME} 读取`,
    ],
  }),
  sitemap: {
    entries: async (withRevisions) => {
      const indexRevision = withRevisions
        ? sha256(stableJson(PROMPT_TEMPLATES.map((tpl) => [tpl.slug, tpl.title, tpl.summary, tpl.body])))
        : undefined;
      return [
        {
          loc: "/prompts",
          english: true,
          ...(indexRevision ? { revision: indexRevision } : {}),
        },
        ...PROMPT_TEMPLATES.map((tpl) => ({
          loc: `/prompts/${tpl.slug}`,
          english: true,
          ...(withRevisions
            ? { revision: sha256(stableJson([tpl.slug, tpl.title, tpl.summary, tpl.body, tpl.variables, tpl.tips])) }
            : {}),
        })),
      ];
    },
  },
});
