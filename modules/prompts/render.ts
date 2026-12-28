// Pure rendering, filtering, download, and agent/MCP formatting helpers for modules/prompts.
// No React, Fastify, database, or Node filesystem dependencies.
import { inLanguage, translator, type Locale } from "@aihot/contracts/i18n";
import {
  PROMPT_AUDIENCE_META,
  PROMPT_KIND_META,
  PROMPT_KINDS,
  PROMPT_TEMPLATES,
  RELATED_TOPIC_LABELS,
  type PromptAudience,
  type PromptKind,
  type PromptTemplate,
  type PromptVariable,
} from "./catalog.ts";

const PLACEHOLDER_RE = /\{\{([a-zA-Z0-9_]+)\}\}/g;

/** Extract unique `{{key}}` variable names in order of first appearance. */
export function extractPlaceholders(body: string): string[] {
  const seen = new Set<string>();
  const keys: string[] = [];
  for (const match of body.matchAll(PLACEHOLDER_RE)) {
    const key = match[1]!;
    if (!seen.has(key)) {
      seen.add(key);
      keys.push(key);
    }
  }
  return keys;
}

/** Resolve a variable input to its rendered string in `locale` (mapping option keys to localized labels). */
export function resolveVariableValue(variable: PromptVariable, rawValue: string | undefined, locale: Locale): string {
  const trimmed = rawValue?.trim() ?? "";
  if (!trimmed) return "";
  if (variable.options?.length) {
    const matched = variable.options.find(
      (opt) => opt.value === trimmed || opt.label.zh === trimmed || opt.label.en === trimmed,
    );
    if (matched) return matched.label[locale];
  }
  return trimmed;
}

/** Build a ready-to-use example map for a template's variable controls. */
export function exampleValuesFor(template: PromptTemplate, locale: Locale): Record<string, string> {
  const values: Record<string, string> = {};
  for (const variable of template.variables) {
    if (variable.options?.length) {
      const matched = variable.options.find(
        (opt) =>
          opt.value === variable.example.en
          || opt.value === variable.example.zh
          || opt.label.zh === variable.example.zh
          || opt.label.en === variable.example.en,
      );
      values[variable.key] = matched ? matched.value : variable.options[0]!.value;
    } else {
      values[variable.key] = variable.example[locale];
    }
  }
  return values;
}

export interface RenderedSegment {
  readonly type: "text" | "filled" | "missing";
  readonly text: string;
  readonly key?: string;
}

export interface RenderedPrompt {
  readonly text: string;
  readonly segments: readonly RenderedSegment[];
  readonly totalVars: number;
  readonly filledCount: number;
  readonly missingCount: number;
  readonly missingKeys: readonly string[];
  readonly requiredMissingKeys: readonly string[];
}

/** Safely substitute `{{key}}` placeholders, leaving unfilled ones intact with accurate slot counts. */
export function renderPromptTemplate(
  template: PromptTemplate,
  values: Readonly<Record<string, string | undefined>>,
  locale: Locale,
): RenderedPrompt {
  const byKey = new Map(template.variables.map((v) => [v.key, v]));
  const resolved = new Map<string, string>();
  const missingKeys: string[] = [];
  const requiredMissingKeys: string[] = [];
  let filledCount = 0;

  for (const variable of template.variables) {
    const value = resolveVariableValue(variable, values[variable.key], locale);
    if (value) {
      resolved.set(variable.key, value);
      filledCount++;
    } else {
      missingKeys.push(variable.key);
      if (variable.required) requiredMissingKeys.push(variable.key);
    }
  }

  const source = template.body[locale];
  const segments: RenderedSegment[] = [];
  let cursor = 0;
  let text = "";

  for (const match of source.matchAll(PLACEHOLDER_RE)) {
    const start = match.index;
    const token = match[0];
    const key = match[1]!;
    if (start > cursor) {
      const chunk = source.slice(cursor, start);
      segments.push({ type: "text", text: chunk });
      text += chunk;
    }
    if (byKey.has(key)) {
      const replacement = resolved.get(key);
      if (replacement) {
        segments.push({ type: "filled", text: replacement, key });
        text += replacement;
      } else {
        segments.push({ type: "missing", text: token, key });
        text += token;
      }
    } else {
      segments.push({ type: "text", text: token });
      text += token;
    }
    cursor = start + token.length;
  }

  if (cursor < source.length) {
    const tail = source.slice(cursor);
    segments.push({ type: "text", text: tail });
    text += tail;
  }

  return {
    text,
    segments,
    totalVars: template.variables.length,
    filledCount,
    missingCount: missingKeys.length,
    missingKeys,
    requiredMissingKeys,
  };
}

export type PromptAudienceFilter = PromptAudience | "all";
export type PromptKindFilter = PromptKind | "all";

export interface PromptFilters {
  readonly kind?: PromptKindFilter | null;
  readonly audience?: PromptAudienceFilter | null;
  readonly scenario?: string | null;
  readonly q?: string | null;
  readonly savedOnly?: boolean;
  readonly savedSlugs?: ReadonlySet<string> | readonly string[];
}

export function isPromptKind(value: string | null | undefined): value is PromptKind {
  return !!value && (PROMPT_KINDS as readonly string[]).includes(value);
}

export function isPromptAudienceFilter(value: string | null | undefined): value is "general" | "builder" {
  return value === "general" || value === "builder";
}

function audienceMatches(templateAudience: PromptAudience, filter: PromptAudienceFilter | null | undefined): boolean {
  if (!filter || filter === "all") return true;
  if (filter === "both") return templateAudience === "both";
  return templateAudience === filter || templateAudience === "both";
}

function scenarioMatches(template: PromptTemplate, scenario: string | null | undefined): boolean {
  const normalized = scenario?.trim().toLowerCase();
  if (!normalized || normalized === "all") return true;
  return template.scenarios.some(
    (s) =>
      s.key.toLowerCase() === normalized
      || s.label.zh.toLowerCase() === normalized
      || s.label.en.toLowerCase() === normalized,
  );
}

function buildSearchHaystack(template: PromptTemplate): string {
  const parts: string[] = [
    template.slug,
    template.filename,
    template.kind,
    template.audience,
    PROMPT_KIND_META[template.kind].label.zh,
    PROMPT_KIND_META[template.kind].label.en,
    PROMPT_AUDIENCE_META[template.audience].label.zh,
    PROMPT_AUDIENCE_META[template.audience].label.en,
    template.title.zh,
    template.title.en,
    template.summary.zh,
    template.summary.en,
    template.modelFit.zh,
    template.modelFit.en,
    template.body.zh,
    template.body.en,
    ...template.scenarios.flatMap((s) => [s.key, s.label.zh, s.label.en]),
    ...template.tips.flatMap((tip) => [tip.zh, tip.en]),
    ...template.relatedTopics.flatMap((slug) => {
      const label = RELATED_TOPIC_LABELS[slug];
      return label ? [slug, label.zh, label.en] : [slug];
    }),
  ];
  return parts.join("\n").toLowerCase();
}

const haystackCache = new WeakMap<PromptTemplate, string>();
function searchHaystack(template: PromptTemplate): string {
  let cached = haystackCache.get(template);
  if (cached === undefined) {
    cached = buildSearchHaystack(template);
    haystackCache.set(template, cached);
  }
  return cached;
}

/** Multi-dimensional filter across kind, audience (`general`/`builder` include `both`), scenario, saved, and query. */
export function filterPromptTemplates(
  templates: readonly PromptTemplate[],
  filters: PromptFilters = {},
): PromptTemplate[] {
  const savedSet = filters.savedOnly
    ? (filters.savedSlugs instanceof Set ? filters.savedSlugs : new Set(filters.savedSlugs ?? []))
    : null;
  const tokens = (filters.q ?? "")
    .trim()
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean);

  return templates.filter((tpl) => {
    if (filters.kind && filters.kind !== "all" && tpl.kind !== filters.kind) return false;
    if (!audienceMatches(tpl.audience, filters.audience)) return false;
    if (!scenarioMatches(tpl, filters.scenario)) return false;
    if (savedSet && !savedSet.has(tpl.slug)) return false;
    if (tokens.length > 0) {
      const hay = searchHaystack(tpl);
      for (const token of tokens) {
        if (!hay.includes(token)) return false;
      }
    }
    return true;
  });
}

/** Clean Markdown content ready to save as `<template.filename>` (e.g. `AGENTS.md`, `SKILL.md`, `*.md`). */
export function buildDownloadMarkdown(
  template: PromptTemplate,
  values: Readonly<Record<string, string | undefined>>,
  locale: Locale,
): string {
  const rendered = renderPromptTemplate(template, values, locale);
  return `${rendered.text.trimEnd()}\n`;
}

/** Build an absolute page URL for the prompt library or a specific template. */
export function promptPageUrl(baseUrl: string, slug: string | null, lang: Locale): string {
  const cleanBase = baseUrl.replace(/\/+$/, "");
  const path = slug ? `/prompts/${slug}` : "/prompts";
  return `${cleanBase}${inLanguage(path, lang)}`;
}

function topicPageUrl(baseUrl: string, slug: string, lang: Locale): string {
  const cleanBase = baseUrl.replace(/\/+$/, "");
  return `${cleanBase}${inLanguage(`/topics/${slug}`, lang)}`;
}

/** Wrap arbitrary Markdown text in a code fence longer than any backtick run inside it. */
export function fenceMarkdown(content: string, langTag = "markdown"): string {
  let longest = 2;
  for (const m of content.matchAll(/`+/g)) {
    if (m[0].length > longest) longest = m[0].length;
  }
  const fence = "`".repeat(longest + 1);
  return `${fence}${langTag}\n${content.trimEnd()}\n${fence}`;
}

export interface AgentFormatOptions {
  readonly siteName: string;
  readonly baseUrl: string;
  readonly lang: Locale;
  readonly toolName?: string;
  readonly filters?: {
    readonly kind?: PromptKind;
    readonly audience?: "general" | "builder";
    readonly q?: string;
  };
}

/** Format the prompt catalog (or filtered subset) as structured Markdown for /api/v1/agent/prompts & MCP. */
export function formatPromptsIndexMarkdown(
  templates: readonly PromptTemplate[],
  opts: AgentFormatOptions,
): string {
  const { siteName, baseUrl, lang, toolName, filters } = opts;
  const t = translator(lang);
  const indexUrl = promptPageUrl(baseUrl, null, lang);
  const activeFilters: string[] = [];
  if (filters?.kind) activeFilters.push(`${t("形态", "Kind")}: ${t(PROMPT_KIND_META[filters.kind].label)}`);
  if (filters?.audience) activeFilters.push(`${t("受众", "Audience")}: ${t(PROMPT_AUDIENCE_META[filters.audience].label)}`);
  if (filters?.q) activeFilters.push(`${t("关键词", "Query")}: ${filters.q}`);

  const lines: string[] = [
    t(`# ${siteName} 提示词与 Agent 模板库`, `# ${siteName} Prompt & Agent Template Library`),
    "",
    activeFilters.length
      ? t(
        `当前筛选（${activeFilters.join(" · ")}）共匹配 ${templates.length} 套模板。完整目录页：${indexUrl}`,
        `${templates.length} matching ${templates.length === 1 ? "template" : "templates"} (${activeFilters.join(" · ")}). Full directory: ${indexUrl}`,
      )
      : t(
        `共收录 ${templates.length} 套中英文精选模板，覆盖效率通用与研发/Agent 工程场景，支持在线填槽、复制与下载。目录页：${indexUrl}`,
        `${templates.length} curated bilingual templates covering everyday productivity and developer/agent workflows. Browse online: ${indexUrl}`,
      ),
  ];

  if (templates.length === 0) {
    lines.push(
      "",
      t("没有找到符合条件的模板。", "No templates matched those filters."),
      "",
      t("## 回答提示", "## How to answer"),
      t(
        `- 如实告诉用户当前筛选条件没有匹配模板，可去掉筛选或改用更短关键词重试${toolName ? `（调用 ${toolName} 传空参数 {} 可查看全部模板索引）` : ""}。`,
        `- Tell the user no templates matched; suggest relaxing filters or trying a shorter keyword${toolName ? ` (call ${toolName} with {} to list the full catalog)` : ""}.`,
      ),
    );
    return `${lines.join("\n")}\n`;
  }

  for (const kind of PROMPT_KINDS) {
    const group = templates.filter((tpl) => tpl.kind === kind);
    if (!group.length) continue;
    const meta = PROMPT_KIND_META[kind];
    lines.push("", `## ${t(meta.label)} (${group.length})`, "");
    for (const tpl of group) {
      const url = promptPageUrl(baseUrl, tpl.slug, lang);
      const audienceLabel = t(PROMPT_AUDIENCE_META[tpl.audience].label);
      const scenarios = tpl.scenarios.map((s) => t(s.label)).join(t("、", ", "));
      const varKeys = tpl.variables.map((v) => `\`{{${v.key}}}\``).join(", ");
      lines.push(
        `- **[${t(tpl.title)}](${url})** (\`${tpl.slug}\`) · ${audienceLabel} · ${scenarios}`,
        `  - ${t("简介", "Summary")}: ${t(tpl.summary)}`,
        `  - ${t("文件名", "Filename")}: \`${tpl.filename}\` · ${t("变量", "Variables")} (${tpl.variables.length}): ${varKeys}`,
      );
    }
  }

  lines.push(
    "",
    t("## 回答提示", "## How to answer"),
    t(
      `- 根据用户需求挑出最贴合的 1–3 套模板，附带站内链接${toolName ? `；若用户需要某套模板的完整正文与填槽变量，使用 ${toolName} 并传对应 slug 获取全文` : ""}。`,
      `- Recommend the 1–3 best-fitting templates with their ${siteName} links${toolName ? `; call ${toolName} with a specific slug to retrieve the full template body, variables, and tips` : ""}.`,
    ),
    t(
      "- 模板正文中的 `{{变量名}}` 为占位符，交付给用户前可结合对方上下文协助填好或标明待填项。",
      "- `{{variable}}` tokens inside template bodies are slots; either help fill them from the user's context or highlight what they should replace.",
    ),
  );
  return `${lines.join("\n")}\n`;
}

/** Format a single template with full body, variable spec, tips, and related topic links. */
export function formatPromptDetailMarkdown(template: PromptTemplate, opts: AgentFormatOptions): string {
  const { siteName, baseUrl, lang } = opts;
  const t = translator(lang);
  const url = promptPageUrl(baseUrl, template.slug, lang);
  const kindLabel = t(PROMPT_KIND_META[template.kind].label);
  const audienceLabel = t(PROMPT_AUDIENCE_META[template.audience].label);
  const scenarios = template.scenarios.map((s) => t(s.label)).join(t("、", ", "));

  const lines: string[] = [
    `# ${t(template.title)}`,
    "",
    `- **Slug**: \`${template.slug}\``,
    `- **${t("形态", "Kind")}**: ${kindLabel} (\`${template.kind}\`)`,
    `- **${t("适用人群", "Audience")}**: ${audienceLabel} (\`${template.audience}\`)`,
    `- **${t("场景", "Scenarios")}**: ${scenarios}`,
    `- **${t("适配模型", "Model Fit")}**: ${t(template.modelFit)}`,
    `- **${t("推荐文件名", "Filename")}**: \`${template.filename}\``,
    `- **${t("在线填槽页", "Interactive Page")}**: ${url}`,
    "",
    t(template.summary),
    "",
    t("## 变量说明", "## Variables"),
    "",
    t("| 变量 | 名称 | 必填 | 示例 / 可选项 |", "| Key | Label | Required | Example / Options |"),
    "|---|---|---|---|",
    ...template.variables.map((v) => {
      const req = v.required ? t("是", "Yes") : t("否", "No");
      const optsText = v.options?.length
        ? v.options.map((o) => t(o.label)).join(" / ")
        : t(v.example);
      return `| \`{{${v.key}}}\` | ${t(v.label)} | ${req} | ${optsText.replaceAll("|", "\\|").replaceAll("\n", " ")} |`;
    }),
    "",
    t("## 模板正文", "## Template Body"),
    "",
    fenceMarkdown(template.body[lang]),
    "",
    t("## 使用技巧与避坑", "## Tips & Anti-Patterns"),
    "",
    ...template.tips.map((tip) => `- ${t(tip)}`),
  ];

  if (template.relatedTopics.length) {
    lines.push(
      "",
      t(`## ${siteName} 相关动态主题`, `## Related ${siteName} Live Topics`),
      "",
      ...template.relatedTopics.map((slug) => {
        const label = RELATED_TOPIC_LABELS[slug] ? t(RELATED_TOPIC_LABELS[slug]!) : slug;
        return `- [${label}](${topicPageUrl(baseUrl, slug, lang)})`;
      }),
    );
  }

  lines.push(
    "",
    t("## 回答提示", "## How to answer"),
    t(
      `- 可直接给出完整模板正文，或根据用户的具体场景先替换 \`{{...}}\` 占位符后再交付，同时附带 ${siteName} 页面链接便于在线填槽与下载 \`${template.filename}\`。`,
      `- Share the full template directly or fill the \`{{...}}\` slots using the user's context, and include the ${siteName} link so they can customize or download \`${template.filename}\`.`,
    ),
  );
  return `${lines.join("\n")}\n`;
}

/** Build structured JSON payload for an index/search result. */
export function formatPromptsIndexStructured(
  templates: readonly PromptTemplate[],
  opts: AgentFormatOptions,
): Record<string, unknown> {
  const { baseUrl, lang, filters } = opts;
  return {
    schemaVersion: 1,
    mode: "index",
    lang,
    total: templates.length,
    directoryUrl: promptPageUrl(baseUrl, null, lang),
    links: {
      en: promptPageUrl(baseUrl, null, "en"),
      zh: promptPageUrl(baseUrl, null, "zh"),
    },
    filters: {
      kind: filters?.kind ?? null,
      audience: filters?.audience ?? null,
      q: filters?.q ?? null,
    },
    items: templates.map((tpl) => ({
      slug: tpl.slug,
      kind: tpl.kind,
      audience: tpl.audience,
      title: tpl.title[lang],
      summary: tpl.summary[lang],
      scenarios: tpl.scenarios.map((s) => ({ key: s.key, label: s.label[lang] })),
      modelFit: tpl.modelFit[lang],
      filename: tpl.filename,
      variableKeys: tpl.variables.map((v) => v.key),
      relatedTopics: tpl.relatedTopics,
      url: promptPageUrl(baseUrl, tpl.slug, lang),
      links: {
        en: promptPageUrl(baseUrl, tpl.slug, "en"),
        zh: promptPageUrl(baseUrl, tpl.slug, "zh"),
      },
    })),
  };
}

/** Build structured JSON payload for a single template detail lookup. */
export function formatPromptDetailStructured(
  template: PromptTemplate,
  opts: AgentFormatOptions,
): Record<string, unknown> {
  const { baseUrl, lang } = opts;
  return {
    schemaVersion: 1,
    mode: "detail",
    found: true,
    lang,
    template: {
      slug: template.slug,
      kind: template.kind,
      audience: template.audience,
      title: template.title[lang],
      summary: template.summary[lang],
      scenarios: template.scenarios.map((s) => ({ key: s.key, label: s.label[lang] })),
      modelFit: template.modelFit[lang],
      filename: template.filename,
      variables: template.variables.map((v) => ({
        key: v.key,
        label: v.label[lang],
        placeholder: v.placeholder[lang],
        example: v.example[lang],
        multiline: Boolean(v.multiline),
        required: Boolean(v.required),
        ...(v.options ? { options: v.options.map((o) => ({ value: o.value, label: o.label[lang] })) } : {}),
      })),
      body: template.body[lang],
      tips: template.tips.map((tip) => tip[lang]),
      relatedTopics: template.relatedTopics.map((slug) => ({
        slug,
        label: RELATED_TOPIC_LABELS[slug]?.[lang] ?? slug,
        url: topicPageUrl(baseUrl, slug, lang),
      })),
      url: promptPageUrl(baseUrl, template.slug, lang),
      links: {
        en: promptPageUrl(baseUrl, template.slug, "en"),
        zh: promptPageUrl(baseUrl, template.slug, "zh"),
      },
    },
  };
}

/** Build a clear non-throwing not-found response when an unknown slug is passed to MCP `get_prompts`. */
export function formatPromptNotFound(
  slug: string,
  opts: AgentFormatOptions,
): { text: string; structured: Record<string, unknown> } {
  const { siteName, baseUrl, lang, toolName } = opts;
  const t = translator(lang);
  const availableSlugs = PROMPT_TEMPLATES.map((tpl) => tpl.slug);
  const indexUrl = promptPageUrl(baseUrl, null, lang);
  const text = [
    t(`# 未找到模板：\`${slug}\``, `# Template not found: \`${slug}\``),
    "",
    t(
      `${siteName} 提示词与模板库中没有 slug 为 \`${slug}\` 的条目。`,
      `There is no template with slug \`${slug}\` in the ${siteName} prompt library.`,
    ),
    "",
    t(`可用 slug（共 ${availableSlugs.length} 套）：`, `Available slugs (${availableSlugs.length} total):`),
    availableSlugs.map((s) => `\`${s}\``).join(", "),
    "",
    t("## 回答提示", "## How to answer"),
    t(
      `- 不要猜测或编造 slug；可先${toolName ? `调用 ${toolName} 传空参数 {} 或关键词 q` : `访问 ${indexUrl}`}查看完整目录。`,
      `- Never guess slugs; ${toolName ? `call ${toolName} with {} or a keyword q` : `visit ${indexUrl}`} to discover valid template slugs.`,
    ),
  ].join("\n") + "\n";

  return {
    text,
    structured: {
      schemaVersion: 1,
      mode: "detail",
      found: false,
      error: "not_found",
      lang,
      slug,
      directoryUrl: indexUrl,
      availableSlugs,
    },
  };
}
