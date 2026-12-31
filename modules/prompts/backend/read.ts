// Single public read layer for modules/prompts.
// Strictly read-only, never imports paid providers or admin internals.
// All public surfaces (/prompts, /prompts/:slug, /api/v1/prompts*, /api/v1/agent/prompts, MCP get_prompts, sitemap, llms.txt)
// read exclusively from here. Returns empty arrays cleanly on an empty database.
import { L, type Phrase } from "@aihot/contracts/i18n";
import { sql } from "@aihot/backend/db";
import { sha256, stableJson } from "@aihot/backend/lib/ids";
import type { PromptAudience, PromptKind, PromptVariable } from "../catalog.ts";
import { filterPromptTemplates, type PromptFilters } from "../render.ts";
import { resolvePromptScenarios, type PublicPromptTemplate } from "../schema.ts";

export interface PromptTemplateRow {
  slug: string;
  kind: PromptKind;
  audience: PromptAudience;
  status: "draft" | "published" | "archived";
  title_zh: string;
  title_en: string;
  summary_zh: string;
  summary_en: string;
  scenarios: string[];
  model_fit_zh: string;
  model_fit_en: string;
  model_era: string;
  filename: string;
  variables: PromptVariable[];
  body_zh: string;
  body_en: string;
  tips_zh: string[];
  tips_en: string[];
  related_topics: string[];
  source_urls: string[];
  sort_order: number;
  version: number;
  reviewed_at: Date | null;
  published_at: Date | null;
  created_at: Date;
  updated_at: Date;
}

function zipTips(zh: readonly string[], en: readonly string[]): Phrase[] {
  const len = Math.max(zh.length, en.length);
  const out: Phrase[] = [];
  for (let i = 0; i < len; i++) {
    const z = zh[i] ?? en[i] ?? "";
    const e = en[i] ?? zh[i] ?? "";
    if (z || e) out.push(L(z, e));
  }
  return out;
}

export function rowToPublicPrompt(row: PromptTemplateRow): PublicPromptTemplate {
  return {
    slug: row.slug,
    kind: row.kind,
    audience: row.audience,
    title: L(row.title_zh, row.title_en),
    summary: L(row.summary_zh, row.summary_en),
    scenarios: resolvePromptScenarios(row.scenarios ?? []),
    modelFit: L(row.model_fit_zh, row.model_fit_en),
    modelEra: row.model_era || undefined,
    filename: row.filename,
    variables: Array.isArray(row.variables) ? row.variables : [],
    body: L(row.body_zh, row.body_en),
    tips: zipTips(row.tips_zh ?? [], row.tips_en ?? []),
    relatedTopics: row.related_topics ?? [],
    sourceUrls: row.source_urls ?? [],
    sortOrder: row.sort_order,
    version: row.version,
    reviewedAt: row.reviewed_at ? row.reviewed_at.toISOString() : null,
    publishedAt: row.published_at ? row.published_at.toISOString() : null,
    updatedAt: row.updated_at ? row.updated_at.toISOString() : null,
  };
}

export type PublicPromptsSort = "featured" | "updated";

export async function listPublishedPrompts(
  opts: PromptFilters & { sort?: PublicPromptsSort } = {},
): Promise<PublicPromptTemplate[]> {
  const orderBy = opts.sort === "updated"
    ? sql`updated_at DESC, sort_order ASC, slug ASC`
    : sql`sort_order ASC, published_at DESC NULLS LAST, slug ASC`;

  const rows = await sql<PromptTemplateRow[]>`
    SELECT slug, kind, audience, status, title_zh, title_en, summary_zh, summary_en,
           scenarios, model_fit_zh, model_fit_en, model_era, filename, variables,
           body_zh, body_en, tips_zh, tips_en, related_topics, source_urls,
           sort_order, version, reviewed_at, published_at, created_at, updated_at
    FROM prompt_templates
    WHERE status = 'published'
    ORDER BY ${orderBy}
  `;

  const items = rows.map(rowToPublicPrompt);
  if (!opts.kind && !opts.audience && !opts.scenario && !opts.q && !opts.savedOnly) {
    return items;
  }
  return filterPromptTemplates(items, opts) as PublicPromptTemplate[];
}

export async function getPublishedPromptBySlug(slug: string): Promise<PublicPromptTemplate | null> {
  const trimmed = slug.trim();
  if (!trimmed) return null;
  const [row] = await sql<PromptTemplateRow[]>`
    SELECT slug, kind, audience, status, title_zh, title_en, summary_zh, summary_en,
           scenarios, model_fit_zh, model_fit_en, model_era, filename, variables,
           body_zh, body_en, tips_zh, tips_en, related_topics, source_urls,
           sort_order, version, reviewed_at, published_at, created_at, updated_at
    FROM prompt_templates
    WHERE slug = ${trimmed} AND status = 'published'
    LIMIT 1
  `;
  return row ? rowToPublicPrompt(row) : null;
}

export function pickRelatedPrompts(
  current: PublicPromptTemplate,
  all: readonly PublicPromptTemplate[],
  limit = 4,
): PublicPromptTemplate[] {
  const sameKind = all.filter((item) => item.slug !== current.slug && item.kind === current.kind);
  const sameAudience = all.filter(
    (item) =>
      item.slug !== current.slug
      && item.kind !== current.kind
      && (item.audience === current.audience || item.audience === "both" || current.audience === "both"),
  );
  return [...sameKind, ...sameAudience].slice(0, limit);
}

export function revisionForPrompt(tpl: PublicPromptTemplate): string {
  return sha256(
    stableJson([
      tpl.slug,
      tpl.kind,
      tpl.audience,
      tpl.title,
      tpl.summary,
      tpl.modelFit,
      tpl.modelEra ?? "",
      tpl.filename,
      tpl.variables,
      tpl.body,
      tpl.tips,
      tpl.relatedTopics,
      tpl.version ?? 1,
    ]),
  );
}

export function revisionForPrompts(items: readonly PublicPromptTemplate[]): string {
  return sha256(stableJson(items.map((item) => [item.slug, item.version ?? 1, item.updatedAt ?? "", item.title])));
}
