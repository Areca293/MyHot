// Database persistence, idempotent seeding, admin mutations, proposal review, and retention for modules/prompts.
import { L } from "@aihot/contracts/i18n";
import { audit, Conflict } from "@aihot/backend/audit";
import { sql, type Db } from "@aihot/backend/db";
import { emit } from "@aihot/backend/modules";
import {
  AUTO_NEW_MIN_SORT_ORDER,
  AUTO_PUBLISH_7D_NEW_LIMIT,
  AUTO_PUBLISH_7D_UPDATE_LIMIT,
  AUTO_PUBLISH_WINDOW_DAYS,
  AUTO_UPDATE_COOLDOWN_DAYS,
} from "./guard.ts";
import { PROMPT_TEMPLATES } from "../catalog.ts";
import {
  catalogTemplateToInput,
  promptRevisionSnapshotSchema,
  promptTemplateInputSchema,
  validatePromptTemplateInput,
  type AdminPromptProposal,
  type AdminPromptTemplate,
  type PromptAutoPublishQuota,
  type PromptImportItemResult,
  type PromptImportResponse,
  type PromptProposalSourceArticle,
  type PromptReviewDetail,
  type PromptReviewState,
  type PromptRiskLevel,
  type PromptStatus,
  type PromptTemplateInput,
  type PromptTemplateRevisionSnapshot,
  type ProposalKind,
  type ProposalStatus,
} from "../schema.ts";
import { rowToPublicPrompt, type PromptTemplateRow } from "./read.ts";

export interface AdminPromptTemplateRow extends PromptTemplateRow {
  previous_revision: PromptTemplateRevisionSnapshot | null;
}

export interface PromptProposalRow {
  id: string | number;
  proposal_kind: ProposalKind;
  target_slug: string | null;
  status: ProposalStatus;
  fingerprint: string;
  draft: PromptTemplateInput;
  rationale_zh: string;
  rationale_en: string;
  source_article_ids: string[];
  source_urls: string[];
  model_used: string | null;
  review_state: PromptReviewState;
  review_score: number | null;
  review_risk_level: PromptRiskLevel | null;
  review_detail: PromptReviewDetail | null;
  reviewed_by: string | null;
  reviewed_at: Date | null;
  created_at: Date;
}

export function buildRevisionSnapshot(
  row: PromptTemplateRow,
  opts: { savedBy: string; proposalId?: number | null; now?: Date },
): PromptTemplateRevisionSnapshot {
  const pub = rowToPublicPrompt(row);
  return promptRevisionSnapshotSchema.parse({
    version: row.version,
    status: row.status,
    kind: row.kind,
    audience: row.audience,
    title: pub.title,
    summary: pub.summary,
    scenarios: row.scenarios ?? [],
    modelFit: pub.modelFit,
    modelEra: row.model_era ?? "",
    filename: row.filename,
    variables: pub.variables,
    body: pub.body,
    tips: pub.tips,
    relatedTopics: row.related_topics ?? [],
    sourceUrls: row.source_urls ?? [],
    sortOrder: row.sort_order,
    reviewedAt: row.reviewed_at ? row.reviewed_at.toISOString() : null,
    publishedAt: row.published_at ? row.published_at.toISOString() : null,
    savedAt: (opts.now ?? new Date()).toISOString(),
    savedBy: opts.savedBy,
    proposalId: opts.proposalId ?? null,
  });
}

export function rowToAdminPrompt(row: AdminPromptTemplateRow): AdminPromptTemplate {
  const pub = rowToPublicPrompt(row);
  return {
    ...pub,
    status: row.status,
    modelEra: row.model_era,
    sourceUrls: row.source_urls ?? [],
    sortOrder: row.sort_order,
    version: row.version,
    reviewedAt: row.reviewed_at ? row.reviewed_at.toISOString() : null,
    publishedAt: row.published_at ? row.published_at.toISOString() : null,
    previousSnapshot: row.previous_revision ?? null,
    createdAt: row.created_at.toISOString(),
    updatedAt: row.updated_at.toISOString(),
  };
}

export function rowToAdminProposal(
  row: PromptProposalRow,
  sourceArticles?: readonly PromptProposalSourceArticle[],
  targetCurrent?: AdminPromptTemplate | null,
): AdminPromptProposal {
  return {
    id: Number(row.id),
    proposalKind: row.proposal_kind,
    targetSlug: row.target_slug,
    status: row.status,
    fingerprint: row.fingerprint,
    draft: row.draft,
    rationale: L(row.rationale_zh, row.rationale_en),
    sourceArticleIds: row.source_article_ids ?? [],
    sourceUrls: row.source_urls ?? [],
    ...(sourceArticles ? { sourceArticles } : {}),
    ...(targetCurrent !== undefined ? { targetCurrent } : {}),
    modelUsed: row.model_used,
    reviewState: row.review_state ?? "unreviewed",
    reviewScore: row.review_score === null || row.review_score === undefined ? null : Number(row.review_score),
    reviewRiskLevel: row.review_risk_level ?? null,
    reviewDetail: row.review_detail ?? null,
    reviewedBy: row.reviewed_by,
    reviewedAt: row.reviewed_at ? row.reviewed_at.toISOString() : null,
    createdAt: row.created_at.toISOString(),
  };
}

async function notifyPromptsChanged(reason: string, tx: Db, slug?: string): Promise<void> {
  await emit(
    "moduleChanged",
    {
      module: "prompts",
      ...(slug ? { target: slug } : {}),
      prefixes: ["/prompts", "/zh/prompts", "/api/v1/prompts", "/api/v1/agent/prompts"],
      reason,
    },
    tx,
  );
}

/** Idempotently insert the 15 built-in V1 catalog templates (never overwrites existing rows). */
export async function seedPromptTemplates(
  opts: { actor?: string; requestId?: string; db?: Db } = {},
): Promise<{ inserted: number; skipped: number }> {
  const run = async (tx: Db) => {
    let inserted = 0;
    let skipped = 0;
    for (let i = 0; i < PROMPT_TEMPLATES.length; i++) {
      const input = promptTemplateInputSchema.parse(catalogTemplateToInput(PROMPT_TEMPLATES[i]!, (i + 1) * 10));
      const tipsZh = input.tips.map((t) => t.zh);
      const tipsEn = input.tips.map((t) => t.en);
      const rows = await tx<{ slug: string }[]>`
        INSERT INTO prompt_templates (
          slug, kind, audience, status,
          title_zh, title_en, summary_zh, summary_en,
          scenarios, model_fit_zh, model_fit_en, model_era, filename,
          variables, body_zh, body_en, tips_zh, tips_en,
          related_topics, source_urls, sort_order, version,
          reviewed_at, published_at
        ) VALUES (
          ${input.slug}, ${input.kind}, ${input.audience}, 'published',
          ${input.title.zh}, ${input.title.en}, ${input.summary.zh}, ${input.summary.en},
          ${input.scenarios}, ${input.modelFit.zh}, ${input.modelFit.en}, ${input.modelEra}, ${input.filename},
          ${tx.json(input.variables as never)}, ${input.body.zh}, ${input.body.en}, ${tipsZh}, ${tipsEn},
          ${input.relatedTopics}, ${input.sourceUrls}, ${input.sortOrder}, 1,
          now(), now()
        )
        ON CONFLICT (slug) DO NOTHING
        RETURNING slug
      `;
      if (rows.length > 0) inserted++;
      else skipped++;
    }
    if (inserted > 0) {
      if (opts.actor) {
        await audit(opts.actor, "prompt.seed", "prompts", "Seed built-in prompt templates", null, { inserted, skipped }, { db: tx, requestId: opts.requestId });
      }
      await notifyPromptsChanged("seed", tx);
    }
    return { inserted, skipped };
  };
  return opts.db ? run(opts.db) : sql.begin(run);
}

export async function listAdminPrompts(filters: {
  status?: PromptStatus | "all";
  kind?: string;
  q?: string;
} = {}): Promise<{
  templates: AdminPromptTemplate[];
  counts: { all: number; published: number; draft: number; archived: number };
  pendingProposalCount: number;
}> {
  const [rows, countRows, proposalRows] = await Promise.all([
    sql<AdminPromptTemplateRow[]>`
      SELECT slug, kind, audience, status, title_zh, title_en, summary_zh, summary_en,
             scenarios, model_fit_zh, model_fit_en, model_era, filename, variables,
             body_zh, body_en, tips_zh, tips_en, related_topics, source_urls,
             sort_order, version, reviewed_at, published_at, previous_revision, created_at, updated_at
      FROM prompt_templates
      ORDER BY sort_order ASC, updated_at DESC, slug ASC
    `,
    sql<{ status: PromptStatus; count: number }[]>`
      SELECT status, count(*)::int AS count FROM prompt_templates GROUP BY status
    `,
    sql<{ count: number }[]>`
      SELECT count(*)::int AS count FROM prompt_proposals WHERE status = 'pending'
    `,
  ]);

  const counts = { all: 0, published: 0, draft: 0, archived: 0 };
  for (const r of countRows) {
    counts[r.status] = r.count;
    counts.all += r.count;
  }

  let templates = rows.map(rowToAdminPrompt);
  if (filters.status && filters.status !== "all") {
    templates = templates.filter((t) => t.status === filters.status);
  }
  if (filters.kind && filters.kind !== "all") {
    templates = templates.filter((t) => t.kind === filters.kind);
  }
  const q = filters.q?.trim().toLowerCase();
  if (q) {
    templates = templates.filter(
      (t) =>
        t.slug.toLowerCase().includes(q)
        || t.title.zh.toLowerCase().includes(q)
        || t.title.en.toLowerCase().includes(q)
        || t.summary.zh.toLowerCase().includes(q)
        || t.summary.en.toLowerCase().includes(q)
        || t.filename.toLowerCase().includes(q),
    );
  }

  return {
    templates,
    counts,
    pendingProposalCount: proposalRows[0]?.count ?? 0,
  };
}

export async function createPromptTemplate(
  rawInput: unknown,
  actor: string,
  opts: { reason?: string | null; requestId?: string } = {},
): Promise<AdminPromptTemplate> {
  const input = promptTemplateInputSchema.parse(rawInput);
  const status: PromptStatus = input.status ?? "draft";
  const tipsZh = input.tips.map((t) => t.zh);
  const tipsEn = input.tips.map((t) => t.en);

  return sql.begin(async (tx) => {
    const [existing] = await tx<{ slug: string }[]>`SELECT slug FROM prompt_templates WHERE slug = ${input.slug}`;
    if (existing) throw new Conflict(`模板 slug "${input.slug}" 已存在`, "slug_exists");

    const [row] = await tx<AdminPromptTemplateRow[]>`
      INSERT INTO prompt_templates (
        slug, kind, audience, status,
        title_zh, title_en, summary_zh, summary_en,
        scenarios, model_fit_zh, model_fit_en, model_era, filename,
        variables, body_zh, body_en, tips_zh, tips_en,
        related_topics, source_urls, sort_order, version,
        reviewed_at, published_at
      ) VALUES (
        ${input.slug}, ${input.kind}, ${input.audience}, ${status},
        ${input.title.zh}, ${input.title.en}, ${input.summary.zh}, ${input.summary.en},
        ${input.scenarios}, ${input.modelFit.zh}, ${input.modelFit.en}, ${input.modelEra}, ${input.filename},
        ${tx.json(input.variables as never)}, ${input.body.zh}, ${input.body.en}, ${tipsZh}, ${tipsEn},
        ${input.relatedTopics}, ${input.sourceUrls}, ${input.sortOrder}, 1,
        now(), ${status === "published" ? sql`now()` : null}
      )
      RETURNING slug, kind, audience, status, title_zh, title_en, summary_zh, summary_en,
                scenarios, model_fit_zh, model_fit_en, model_era, filename, variables,
                body_zh, body_en, tips_zh, tips_en, related_topics, source_urls,
                sort_order, version, reviewed_at, published_at, previous_revision, created_at, updated_at
    `;
    const created = rowToAdminPrompt(row!);
    await audit(actor, "prompt.create", `prompt:${created.slug}`, opts.reason ?? null, null, { slug: created.slug, status: created.status, version: created.version }, { db: tx, requestId: opts.requestId });
    if (created.status === "published") {
      await notifyPromptsChanged("create-published", tx, created.slug);
    }
    return created;
  });
}

export async function updatePromptTemplate(
  slug: string,
  rawInput: unknown,
  actor: string,
  opts: { reason?: string | null; requestId?: string } = {},
): Promise<AdminPromptTemplate | null> {
  const input = promptTemplateInputSchema.parse({ ...(typeof rawInput === "object" && rawInput ? rawInput : {}), slug });
  const tipsZh = input.tips.map((t) => t.zh);
  const tipsEn = input.tips.map((t) => t.en);

  return sql.begin(async (tx) => {
    const [before] = await tx<AdminPromptTemplateRow[]>`
      SELECT slug, kind, audience, status, title_zh, title_en, summary_zh, summary_en,
             scenarios, model_fit_zh, model_fit_en, model_era, filename, variables,
             body_zh, body_en, tips_zh, tips_en, related_topics, source_urls,
             sort_order, version, reviewed_at, published_at, previous_revision, created_at, updated_at
      FROM prompt_templates WHERE slug = ${slug} FOR UPDATE
    `;
    if (!before) return null;

    const snapshot = buildRevisionSnapshot(before, { savedBy: actor });
    const nextStatus: PromptStatus = input.status ?? before.status;
    const publishedAtExpr = nextStatus === "published"
      ? (before.published_at ? before.published_at : new Date())
      : before.published_at;

    const [row] = await tx<AdminPromptTemplateRow[]>`
      UPDATE prompt_templates SET
        kind = ${input.kind},
        audience = ${input.audience},
        status = ${nextStatus},
        title_zh = ${input.title.zh},
        title_en = ${input.title.en},
        summary_zh = ${input.summary.zh},
        summary_en = ${input.summary.en},
        scenarios = ${input.scenarios},
        model_fit_zh = ${input.modelFit.zh},
        model_fit_en = ${input.modelFit.en},
        model_era = ${input.modelEra},
        filename = ${input.filename},
        variables = ${tx.json(input.variables as never)},
        body_zh = ${input.body.zh},
        body_en = ${input.body.en},
        tips_zh = ${tipsZh},
        tips_en = ${tipsEn},
        related_topics = ${input.relatedTopics},
        source_urls = ${input.sourceUrls},
        sort_order = ${input.sortOrder},
        version = version + 1,
        reviewed_at = now(),
        published_at = ${publishedAtExpr},
        previous_revision = ${tx.json(snapshot as never)},
        updated_at = now()
      WHERE slug = ${slug}
      RETURNING slug, kind, audience, status, title_zh, title_en, summary_zh, summary_en,
                scenarios, model_fit_zh, model_fit_en, model_era, filename, variables,
                body_zh, body_en, tips_zh, tips_en, related_topics, source_urls,
                sort_order, version, reviewed_at, published_at, previous_revision, created_at, updated_at
    `;
    const updated = rowToAdminPrompt(row!);
    await audit(
      actor,
      "prompt.update",
      `prompt:${slug}`,
      opts.reason ?? null,
      { status: before.status, version: before.version, title: before.title_zh },
      { status: updated.status, version: updated.version, title: updated.title.zh },
      { db: tx, requestId: opts.requestId },
    );
    if (before.status === "published" || updated.status === "published") {
      await notifyPromptsChanged("update", tx, slug);
    }
    return updated;
  });
}

export type PromptStatusAction = "publish" | "draft" | "archive" | "review";

export async function transitionPromptStatus(
  slug: string,
  action: PromptStatusAction,
  actor: string,
  opts: { reason?: string | null; requestId?: string } = {},
): Promise<AdminPromptTemplate | null> {
  return sql.begin(async (tx) => {
    const [before] = await tx<AdminPromptTemplateRow[]>`
      SELECT slug, kind, audience, status, title_zh, title_en, summary_zh, summary_en,
             scenarios, model_fit_zh, model_fit_en, model_era, filename, variables,
             body_zh, body_en, tips_zh, tips_en, related_topics, source_urls,
             sort_order, version, reviewed_at, published_at, previous_revision, created_at, updated_at
      FROM prompt_templates WHERE slug = ${slug} FOR UPDATE
    `;
    if (!before) return null;

    const nextStatus: PromptStatus =
      action === "publish" ? "published" : action === "draft" ? "draft" : action === "archive" ? "archived" : before.status;
    const nextPublishedAt = action === "publish" ? (before.published_at ?? new Date()) : before.published_at;
    const nextReviewedAt = action === "review" || action === "publish" ? new Date() : before.reviewed_at;

    const [row] = await tx<AdminPromptTemplateRow[]>`
      UPDATE prompt_templates SET
        status = ${nextStatus},
        published_at = ${nextPublishedAt},
        reviewed_at = ${nextReviewedAt},
        updated_at = now()
      WHERE slug = ${slug}
      RETURNING slug, kind, audience, status, title_zh, title_en, summary_zh, summary_en,
                scenarios, model_fit_zh, model_fit_en, model_era, filename, variables,
                body_zh, body_en, tips_zh, tips_en, related_topics, source_urls,
                sort_order, version, reviewed_at, published_at, previous_revision, created_at, updated_at
    `;
    const updated = rowToAdminPrompt(row!);
    await audit(
      actor,
      `prompt.${action}`,
      `prompt:${slug}`,
      opts.reason ?? null,
      { status: before.status, reviewedAt: before.reviewed_at?.toISOString() ?? null },
      { status: updated.status, reviewedAt: updated.reviewedAt },
      { db: tx, requestId: opts.requestId },
    );
    if (before.status === "published" || updated.status === "published") {
      await notifyPromptsChanged(`status:${action}`, tx, slug);
    }
    return updated;
  });
}

export async function importPromptTemplates(
  items: readonly unknown[],
  actor: string,
  opts: { dryRun?: boolean; mode?: "upsert" | "insert-only"; reason?: string | null; requestId?: string } = {},
): Promise<PromptImportResponse> {
  const dryRun = opts.dryRun === true;
  const mode = opts.mode ?? "upsert";
  const validated: Array<{ index: number; slug: string; data?: PromptTemplateInput; errors?: string[] }> = [];

  for (let i = 0; i < items.length; i++) {
    const raw = items[i];
    const fallbackSlug = typeof raw === "object" && raw !== null && typeof (raw as { slug?: unknown }).slug === "string"
      ? (raw as { slug: string }).slug
      : `#${i + 1}`;
    const check = validatePromptTemplateInput(raw);
    if (check.ok) {
      validated.push({ index: i, slug: check.data.slug, data: check.data });
    } else {
      validated.push({ index: i, slug: fallbackSlug, errors: check.errors });
    }
  }

  const validCount = validated.filter((v) => v.data).length;
  const invalidCount = validated.length - validCount;

  if (dryRun || validCount === 0) {
    return {
      dryRun,
      total: validated.length,
      validCount,
      invalidCount,
      inserted: 0,
      updated: 0,
      skipped: 0,
      results: validated.map((v): PromptImportItemResult =>
        v.data
          ? { index: v.index, slug: v.slug, ok: true, action: "valid" }
          : { index: v.index, slug: v.slug, ok: false, errors: v.errors },
      ),
    };
  }

  return sql.begin(async (tx) => {
    let inserted = 0;
    let updated = 0;
    let skipped = 0;
    let touchedPublic = false;
    const results: PromptImportItemResult[] = [];

    for (const item of validated) {
      if (!item.data) {
        results.push({ index: item.index, slug: item.slug, ok: false, errors: item.errors });
        continue;
      }
      const d = item.data;
      const status: PromptStatus = d.status ?? "draft";
      const tipsZh = d.tips.map((t) => t.zh);
      const tipsEn = d.tips.map((t) => t.en);

      const [existing] = await tx<{ status: PromptStatus }[]>`SELECT status FROM prompt_templates WHERE slug = ${d.slug} FOR UPDATE`;
      if (existing) {
        if (mode === "insert-only") {
          skipped++;
          results.push({ index: item.index, slug: d.slug, ok: true, action: "skipped" });
          continue;
        }
        await tx`
          UPDATE prompt_templates SET
            kind = ${d.kind},
            audience = ${d.audience},
            status = ${status},
            title_zh = ${d.title.zh},
            title_en = ${d.title.en},
            summary_zh = ${d.summary.zh},
            summary_en = ${d.summary.en},
            scenarios = ${d.scenarios},
            model_fit_zh = ${d.modelFit.zh},
            model_fit_en = ${d.modelFit.en},
            model_era = ${d.modelEra},
            filename = ${d.filename},
            variables = ${tx.json(d.variables as never)},
            body_zh = ${d.body.zh},
            body_en = ${d.body.en},
            tips_zh = ${tipsZh},
            tips_en = ${tipsEn},
            related_topics = ${d.relatedTopics},
            source_urls = ${d.sourceUrls},
            sort_order = ${d.sortOrder},
            version = version + 1,
            reviewed_at = now(),
            published_at = CASE WHEN ${status} = 'published' THEN coalesce(published_at, now()) ELSE published_at END,
            updated_at = now()
          WHERE slug = ${d.slug}
        `;
        updated++;
        if (existing.status === "published" || status === "published") touchedPublic = true;
        results.push({ index: item.index, slug: d.slug, ok: true, action: "updated" });
      } else {
        await tx`
          INSERT INTO prompt_templates (
            slug, kind, audience, status,
            title_zh, title_en, summary_zh, summary_en,
            scenarios, model_fit_zh, model_fit_en, model_era, filename,
            variables, body_zh, body_en, tips_zh, tips_en,
            related_topics, source_urls, sort_order, version,
            reviewed_at, published_at
          ) VALUES (
            ${d.slug}, ${d.kind}, ${d.audience}, ${status},
            ${d.title.zh}, ${d.title.en}, ${d.summary.zh}, ${d.summary.en},
            ${d.scenarios}, ${d.modelFit.zh}, ${d.modelFit.en}, ${d.modelEra}, ${d.filename},
            ${tx.json(d.variables as never)}, ${d.body.zh}, ${d.body.en}, ${tipsZh}, ${tipsEn},
            ${d.relatedTopics}, ${d.sourceUrls}, ${d.sortOrder}, 1,
            now(), ${status === "published" ? sql`now()` : null}
          )
        `;
        inserted++;
        if (status === "published") touchedPublic = true;
        results.push({ index: item.index, slug: d.slug, ok: true, action: "inserted" });
      }
    }

    await audit(
      actor,
      "prompt.import",
      "prompts",
      opts.reason ?? null,
      null,
      { total: validated.length, inserted, updated, skipped, invalidCount, mode },
      { db: tx, requestId: opts.requestId },
    );
    if (touchedPublic) await notifyPromptsChanged("import", tx);

    return { dryRun: false, total: validated.length, validCount, invalidCount, inserted, updated, skipped, results };
  });
}

export async function listAdminProposals(filters: {
  status?: ProposalStatus | "all";
  kind?: ProposalKind | "all";
} = {}): Promise<{
  items: AdminPromptProposal[];
  counts: { pending: number; approved: number; rejected: number };
}> {
  const statusFilter = filters.status && filters.status !== "all" ? filters.status : null;
  const kindFilter = filters.kind && filters.kind !== "all" ? filters.kind : null;

  const [rows, countRows] = await Promise.all([
    sql<PromptProposalRow[]>`
      SELECT id, proposal_kind, target_slug, status, fingerprint, draft,
             rationale_zh, rationale_en, source_article_ids, source_urls,
             model_used, review_state, review_score, review_risk_level, review_detail,
             reviewed_by, reviewed_at, created_at
      FROM prompt_proposals
      WHERE (${statusFilter}::text IS NULL OR status = ${statusFilter})
        AND (${kindFilter}::text IS NULL OR proposal_kind = ${kindFilter})
      ORDER BY created_at DESC, id DESC
      LIMIT 200
    `,
    sql<{ status: ProposalStatus; count: number }[]>`
      SELECT status, count(*)::int AS count FROM prompt_proposals GROUP BY status
    `,
  ]);

  const counts = { pending: 0, approved: 0, rejected: 0 };
  for (const r of countRows) counts[r.status] = r.count;

  const articleIds = [...new Set(rows.flatMap((r) => r.source_article_ids ?? []))];
  const targetSlugs = [...new Set(rows.map((r) => r.target_slug).filter((s): s is string => !!s))];

  const [articleRows, targetRows] = await Promise.all([
    articleIds.length
      ? sql<{ article_id: string; title: string; url: string }[]>`
          SELECT article_id, title, url FROM publications WHERE article_id = ANY(${articleIds})
        `
      : Promise.resolve([]),
    targetSlugs.length
      ? sql<AdminPromptTemplateRow[]>`
          SELECT slug, kind, audience, status, title_zh, title_en, summary_zh, summary_en,
                 scenarios, model_fit_zh, model_fit_en, model_era, filename, variables,
                 body_zh, body_en, tips_zh, tips_en, related_topics, source_urls,
                 sort_order, version, reviewed_at, published_at, previous_revision, created_at, updated_at
          FROM prompt_templates WHERE slug = ANY(${targetSlugs})
        `
      : Promise.resolve([]),
  ]);

  const articleMap = new Map(articleRows.map((a) => [a.article_id, { id: a.article_id, title: a.title, url: a.url }]));
  const targetMap = new Map(targetRows.map((t) => [t.slug, rowToAdminPrompt(t)]));

  const items = rows.map((row) => {
    const articles = (row.source_article_ids ?? [])
      .map((id) => articleMap.get(id))
      .filter((a): a is PromptProposalSourceArticle => !!a);
    const targetCurrent = row.target_slug ? (targetMap.get(row.target_slug) ?? null) : null;
    return rowToAdminProposal(row, articles, targetCurrent);
  });

  return { items, counts };
}

export async function insertPromptProposal(input: {
  proposalKind: ProposalKind;
  targetSlug?: string | null;
  fingerprint: string;
  draft: PromptTemplateInput;
  rationaleZh: string;
  rationaleEn: string;
  sourceArticleIds?: readonly string[];
  sourceUrls?: readonly string[];
  modelUsed?: string | null;
}): Promise<{ inserted: boolean; id: number | null }> {
  const validatedDraft = promptTemplateInputSchema.parse(input.draft);
  const rows = await sql<{ id: string | number }[]>`
    INSERT INTO prompt_proposals (
      proposal_kind, target_slug, status, fingerprint, draft,
      rationale_zh, rationale_en, source_article_ids, source_urls, model_used
    ) VALUES (
      ${input.proposalKind}, ${input.targetSlug ?? null}, 'pending', ${input.fingerprint},
      ${sql.json(validatedDraft as never)},
      ${input.rationaleZh}, ${input.rationaleEn},
      ${[...(input.sourceArticleIds ?? [])]}, ${[...(input.sourceUrls ?? [])]},
      ${input.modelUsed ?? null}
    )
    ON CONFLICT (fingerprint) DO NOTHING
    RETURNING id
  `;
  return rows.length > 0 ? { inserted: true, id: Number(rows[0]!.id) } : { inserted: false, id: null };
}

export async function approvePromptProposal(
  id: number,
  actor: string,
  opts: { draft?: unknown; publish?: boolean; reason?: string | null; requestId?: string } = {},
): Promise<{ proposal: AdminPromptProposal; template: AdminPromptTemplate } | null> {
  return sql.begin(async (tx) => {
    const [proposalRow] = await tx<PromptProposalRow[]>`
      SELECT id, proposal_kind, target_slug, status, fingerprint, draft,
             rationale_zh, rationale_en, source_article_ids, source_urls,
             model_used, review_state, review_score, review_risk_level, review_detail,
             reviewed_by, reviewed_at, created_at
      FROM prompt_proposals WHERE id = ${id} FOR UPDATE
    `;
    if (!proposalRow) return null;
    if (proposalRow.status !== "pending") {
      throw new Conflict(`提案 #${id} 已经处理过（当前状态：${proposalRow.status}）`, "proposal_not_pending");
    }

    const rawDraft = opts.draft ?? proposalRow.draft;
    const draft = promptTemplateInputSchema.parse(
      proposalRow.proposal_kind === "update" && proposalRow.target_slug && typeof rawDraft === "object" && rawDraft
        ? { ...rawDraft, slug: proposalRow.target_slug }
        : rawDraft,
    );
    const nextStatus: PromptStatus = opts.publish ? "published" : "draft";
    const tipsZh = draft.tips.map((t) => t.zh);
    const tipsEn = draft.tips.map((t) => t.en);

    const [existing] = await tx<AdminPromptTemplateRow[]>`
      SELECT slug, kind, audience, status, title_zh, title_en, summary_zh, summary_en,
             scenarios, model_fit_zh, model_fit_en, model_era, filename, variables,
             body_zh, body_en, tips_zh, tips_en, related_topics, source_urls,
             sort_order, version, reviewed_at, published_at, previous_revision, created_at, updated_at
      FROM prompt_templates WHERE slug = ${draft.slug} FOR UPDATE
    `;

    let templateRow: AdminPromptTemplateRow;
    if (existing) {
      const snapshot = buildRevisionSnapshot(existing, { savedBy: actor, proposalId: id });
      const [updated] = await tx<AdminPromptTemplateRow[]>`
        UPDATE prompt_templates SET
          kind = ${draft.kind},
          audience = ${draft.audience},
          status = ${opts.publish ? "published" : existing.status},
          title_zh = ${draft.title.zh},
          title_en = ${draft.title.en},
          summary_zh = ${draft.summary.zh},
          summary_en = ${draft.summary.en},
          scenarios = ${draft.scenarios},
          model_fit_zh = ${draft.modelFit.zh},
          model_fit_en = ${draft.modelFit.en},
          model_era = ${draft.modelEra},
          filename = ${draft.filename},
          variables = ${tx.json(draft.variables as never)},
          body_zh = ${draft.body.zh},
          body_en = ${draft.body.en},
          tips_zh = ${tipsZh},
          tips_en = ${tipsEn},
          related_topics = ${draft.relatedTopics},
          source_urls = ${draft.sourceUrls},
          sort_order = ${draft.sortOrder},
          version = version + 1,
          reviewed_at = now(),
          published_at = CASE WHEN ${opts.publish ? "published" : existing.status} = 'published' THEN coalesce(published_at, now()) ELSE published_at END,
          previous_revision = ${tx.json(snapshot as never)},
          updated_at = now()
        WHERE slug = ${draft.slug}
        RETURNING slug, kind, audience, status, title_zh, title_en, summary_zh, summary_en,
                  scenarios, model_fit_zh, model_fit_en, model_era, filename, variables,
                  body_zh, body_en, tips_zh, tips_en, related_topics, source_urls,
                  sort_order, version, reviewed_at, published_at, previous_revision, created_at, updated_at
      `;
      templateRow = updated!;
    } else {
      const [inserted] = await tx<AdminPromptTemplateRow[]>`
        INSERT INTO prompt_templates (
          slug, kind, audience, status,
          title_zh, title_en, summary_zh, summary_en,
          scenarios, model_fit_zh, model_fit_en, model_era, filename,
          variables, body_zh, body_en, tips_zh, tips_en,
          related_topics, source_urls, sort_order, version,
          reviewed_at, published_at
        ) VALUES (
          ${draft.slug}, ${draft.kind}, ${draft.audience}, ${nextStatus},
          ${draft.title.zh}, ${draft.title.en}, ${draft.summary.zh}, ${draft.summary.en},
          ${draft.scenarios}, ${draft.modelFit.zh}, ${draft.modelFit.en}, ${draft.modelEra}, ${draft.filename},
          ${tx.json(draft.variables as never)}, ${draft.body.zh}, ${draft.body.en}, ${tipsZh}, ${tipsEn},
          ${draft.relatedTopics}, ${draft.sourceUrls}, ${draft.sortOrder}, 1,
          now(), ${nextStatus === "published" ? sql`now()` : null}
        )
        RETURNING slug, kind, audience, status, title_zh, title_en, summary_zh, summary_en,
                  scenarios, model_fit_zh, model_fit_en, model_era, filename, variables,
                  body_zh, body_en, tips_zh, tips_en, related_topics, source_urls,
                  sort_order, version, reviewed_at, published_at, previous_revision, created_at, updated_at
      `;
      templateRow = inserted!;
    }

    const [updatedProposal] = await tx<PromptProposalRow[]>`
      UPDATE prompt_proposals SET
        status = 'approved',
        draft = ${tx.json(draft as never)},
        reviewed_by = ${actor},
        reviewed_at = now()
      WHERE id = ${id}
      RETURNING id, proposal_kind, target_slug, status, fingerprint, draft,
                rationale_zh, rationale_en, source_article_ids, source_urls,
                model_used, review_state, review_score, review_risk_level, review_detail,
                reviewed_by, reviewed_at, created_at
    `;

    const template = rowToAdminPrompt(templateRow);
    await audit(
      actor,
      "prompt.proposal.approve",
      `prompt_proposal:${id}`,
      opts.reason ?? null,
      { status: "pending", slug: draft.slug },
      { status: "approved", slug: template.slug, templateStatus: template.status, version: template.version },
      { db: tx, requestId: opts.requestId },
    );

    if (template.status === "published" || existing?.status === "published") {
      await notifyPromptsChanged("proposal-approved", tx, template.slug);
    }

    return { proposal: rowToAdminProposal(updatedProposal!), template };
  });
}

export async function rejectPromptProposal(
  id: number,
  actor: string,
  opts: { reason?: string | null; requestId?: string } = {},
): Promise<AdminPromptProposal | null> {
  return sql.begin(async (tx) => {
    const [existing] = await tx<{ id: string | number; status: ProposalStatus }[]>`
      SELECT id, status FROM prompt_proposals WHERE id = ${id} FOR UPDATE
    `;
    if (!existing) return null;
    if (existing.status !== "pending") {
      throw new Conflict(`提案 #${id} 已经处理过（当前状态：${existing.status}）`, "proposal_not_pending");
    }

    const [updated] = await tx<PromptProposalRow[]>`
      UPDATE prompt_proposals SET
        status = 'rejected',
        reviewed_by = ${actor},
        reviewed_at = now()
      WHERE id = ${id}
      RETURNING id, proposal_kind, target_slug, status, fingerprint, draft,
                rationale_zh, rationale_en, source_article_ids, source_urls,
                model_used, review_state, review_score, review_risk_level, review_detail,
                reviewed_by, reviewed_at, created_at
    `;
    await audit(
      actor,
      "prompt.proposal.reject",
      `prompt_proposal:${id}`,
      opts.reason ?? null,
      { status: "pending" },
      { status: "rejected" },
      { db: tx, requestId: opts.requestId },
    );
    return rowToAdminProposal(updated!);
  });
}

/** Roll back a template to its saved `previous_revision`, increment version, clear snapshot, audit, and invalidate cache. */
export async function rollbackPromptTemplate(
  slug: string,
  actor: string,
  opts: { reason?: string | null; requestId?: string } = {},
): Promise<{ item: AdminPromptTemplate; restoredFromVersion: number } | null> {
  return sql.begin(async (tx) => {
    const [before] = await tx<AdminPromptTemplateRow[]>`
      SELECT slug, kind, audience, status, title_zh, title_en, summary_zh, summary_en,
             scenarios, model_fit_zh, model_fit_en, model_era, filename, variables,
             body_zh, body_en, tips_zh, tips_en, related_topics, source_urls,
             sort_order, version, reviewed_at, published_at, previous_revision, created_at, updated_at
      FROM prompt_templates WHERE slug = ${slug} FOR UPDATE
    `;
    if (!before) return null;
    if (!before.previous_revision) {
      throw new Conflict(`模板 "${slug}" 没有可回滚的历史版本快照`, "no_previous_revision");
    }

    const prev = promptRevisionSnapshotSchema.parse(before.previous_revision);
    const tipsZh = prev.tips.map((t) => t.zh);
    const tipsEn = prev.tips.map((t) => t.en);
    const restoredPublishedAt = prev.status === "published"
      ? (prev.publishedAt ? new Date(prev.publishedAt) : (before.published_at ?? new Date()))
      : (prev.publishedAt ? new Date(prev.publishedAt) : before.published_at);

    const [row] = await tx<AdminPromptTemplateRow[]>`
      UPDATE prompt_templates SET
        kind = ${prev.kind},
        audience = ${prev.audience},
        status = ${prev.status},
        title_zh = ${prev.title.zh},
        title_en = ${prev.title.en},
        summary_zh = ${prev.summary.zh},
        summary_en = ${prev.summary.en},
        scenarios = ${prev.scenarios},
        model_fit_zh = ${prev.modelFit.zh},
        model_fit_en = ${prev.modelFit.en},
        model_era = ${prev.modelEra},
        filename = ${prev.filename},
        variables = ${tx.json(prev.variables as never)},
        body_zh = ${prev.body.zh},
        body_en = ${prev.body.en},
        tips_zh = ${tipsZh},
        tips_en = ${tipsEn},
        related_topics = ${prev.relatedTopics},
        source_urls = ${prev.sourceUrls},
        sort_order = ${prev.sortOrder},
        version = version + 1,
        reviewed_at = now(),
        published_at = ${restoredPublishedAt},
        previous_revision = NULL,
        updated_at = now()
      WHERE slug = ${slug}
      RETURNING slug, kind, audience, status, title_zh, title_en, summary_zh, summary_en,
                scenarios, model_fit_zh, model_fit_en, model_era, filename, variables,
                body_zh, body_en, tips_zh, tips_en, related_topics, source_urls,
                sort_order, version, reviewed_at, published_at, previous_revision, created_at, updated_at
    `;

    const restored = rowToAdminPrompt(row!);
    await audit(
      actor,
      "prompt.rollback",
      `prompt:${slug}`,
      opts.reason ?? null,
      { version: before.version, status: before.status, title: before.title_zh, modelEra: before.model_era },
      {
        version: restored.version,
        restoredFromVersion: prev.version,
        status: restored.status,
        title: restored.title.zh,
        modelEra: restored.modelEra,
        proposalId: prev.proposalId,
      },
      { db: tx, requestId: opts.requestId },
    );

    if (before.status === "published" || restored.status === "published") {
      await notifyPromptsChanged("rollback", tx, slug);
    }

    return { item: restored, restoredFromVersion: prev.version };
  });
}

/** Rolling 7-day auto-publish usage counts against configured per-kind caps. */
export async function getAutoPublishQuota(
  now = new Date(),
  opts: { newLimit?: number; updateLimit?: number; windowDays?: number } = {},
  db: Db = sql,
): Promise<PromptAutoPublishQuota> {
  const windowDays = opts.windowDays ?? AUTO_PUBLISH_WINDOW_DAYS;
  const newLimit = opts.newLimit ?? AUTO_PUBLISH_7D_NEW_LIMIT;
  const updateLimit = opts.updateLimit ?? AUTO_PUBLISH_7D_UPDATE_LIMIT;
  const cutoff = new Date(now.getTime() - windowDays * 86_400_000);
  const rows = await db<{ proposal_kind: ProposalKind; count: number }[]>`
    SELECT proposal_kind, count(*)::int AS count
    FROM prompt_proposals
    WHERE status = 'approved'
      AND reviewed_by = 'auto:llm-review'
      AND reviewed_at >= ${cutoff}
    GROUP BY proposal_kind
  `;
  let newUsed = 0;
  let updateUsed = 0;
  for (const r of rows) {
    if (r.proposal_kind === "new") newUsed = r.count;
    else if (r.proposal_kind === "update") updateUsed = r.count;
  }
  return { windowDays, newUsed, newLimit, updateUsed, updateLimit };
}

/** Check whether `targetSlug` was already auto-updated within the cooldown window. */
export async function hasRecentAutoUpdate(
  targetSlug: string,
  now = new Date(),
  cooldownDays = AUTO_UPDATE_COOLDOWN_DAYS,
  db: Db = sql,
): Promise<boolean> {
  const cutoff = new Date(now.getTime() - cooldownDays * 86_400_000);
  const [row] = await db<{ id: string }[]>`
    SELECT id FROM prompt_proposals
    WHERE proposal_kind = 'update'
      AND target_slug = ${targetSlug}
      AND status = 'approved'
      AND reviewed_by = 'auto:llm-review'
      AND reviewed_at >= ${cutoff}
    LIMIT 1
  `;
  return Boolean(row);
}

/** Atomically auto-publish a reviewed passing proposal (checking rolling 7d quota & live consistency under lock). */
export async function autoPublishProposalTx(
  tx: Db,
  params: {
    proposal: PromptProposalRow;
    draft: PromptTemplateInput;
    totalScore: number;
    riskLevel: PromptRiskLevel;
    detailBase: Omit<PromptReviewDetail, "decision">;
    now: Date;
    newLimit?: number;
    updateLimit?: number;
    cooldownDays?: number;
  },
): Promise<
  | { outcome: "published"; template: AdminPromptTemplate; proposal: AdminPromptProposal }
  | { outcome: "deferred"; proposal: AdminPromptProposal }
  | { outcome: "rejected_race"; proposal: AdminPromptProposal; reason: string }
> {
  const { proposal, draft, totalScore, riskLevel, detailBase, now } = params;
  const proposalId = Number(proposal.id);

  // Serialize quota & publication checks so concurrent review workers cannot overshoot 7-day caps.
  await tx`SELECT pg_advisory_xact_lock(hashtext('prompts:auto-publish'))`;

  const quota = await getAutoPublishQuota(
    now,
    { newLimit: params.newLimit, updateLimit: params.updateLimit },
    tx,
  );
  const overQuota = proposal.proposal_kind === "new"
    ? quota.newUsed >= quota.newLimit
    : quota.updateUsed >= quota.updateLimit;

  if (overQuota) {
    const deferredDetail: PromptReviewDetail = { ...detailBase, decision: "deferred_quota" };
    const [updated] = await tx<PromptProposalRow[]>`
      UPDATE prompt_proposals SET
        review_state = 'deferred',
        review_score = ${totalScore},
        review_risk_level = ${riskLevel},
        review_detail = ${tx.json(deferredDetail as never)}
      WHERE id = ${proposalId}
      RETURNING id, proposal_kind, target_slug, status, fingerprint, draft,
                rationale_zh, rationale_en, source_article_ids, source_urls,
                model_used, review_state, review_score, review_risk_level, review_detail,
                reviewed_by, reviewed_at, created_at
    `;
    return { outcome: "deferred", proposal: rowToAdminProposal(updated!) };
  }

  const tipsZh = draft.tips.map((t) => t.zh);
  const tipsEn = draft.tips.map((t) => t.en);
  const targetSlug = proposal.proposal_kind === "update" ? (proposal.target_slug ?? draft.slug) : draft.slug;

  const [existing] = await tx<AdminPromptTemplateRow[]>`
    SELECT slug, kind, audience, status, title_zh, title_en, summary_zh, summary_en,
           scenarios, model_fit_zh, model_fit_en, model_era, filename, variables,
           body_zh, body_en, tips_zh, tips_en, related_topics, source_urls,
           sort_order, version, reviewed_at, published_at, previous_revision, created_at, updated_at
    FROM prompt_templates WHERE slug = ${targetSlug} FOR UPDATE
  `;

  const rejectRace = async (code: string, zh: string, en: string) => {
    const raceDetail: PromptReviewDetail = {
      ...detailBase,
      guard: {
        ...detailBase.guard,
        passed: false,
        failures: [...detailBase.guard.failures, { code, message: L(zh, en) }],
      },
      riskFlags: [...new Set([...detailBase.riskFlags, code])],
      reason: L(zh, en),
      decision: "auto_rejected_guard",
    };
    const [rejected] = await tx<PromptProposalRow[]>`
      UPDATE prompt_proposals SET
        status = 'rejected',
        review_state = 'failed_guard',
        review_score = ${totalScore},
        review_risk_level = 'high',
        review_detail = ${tx.json(raceDetail as never)},
        reviewed_by = 'auto:guard',
        reviewed_at = ${now}
      WHERE id = ${proposalId}
      RETURNING id, proposal_kind, target_slug, status, fingerprint, draft,
                rationale_zh, rationale_en, source_article_ids, source_urls,
                model_used, review_state, review_score, review_risk_level, review_detail,
                reviewed_by, reviewed_at, created_at
    `;
    await audit(
      "auto:guard",
      "prompt.proposal.auto_reject",
      `prompt_proposal:${proposalId}`,
      en,
      { status: "pending", slug: targetSlug },
      { status: "rejected", code, score: totalScore },
      { db: tx },
    );
    return { outcome: "rejected_race" as const, proposal: rowToAdminProposal(rejected!), reason: en };
  };

  let templateRow: AdminPromptTemplateRow;
  if (proposal.proposal_kind === "new") {
    if (existing) {
      return rejectRace("duplicate_slug", `模板 slug "${targetSlug}" 已被占用`, `Template slug "${targetSlug}" already exists`);
    }
    const safeSortOrder = Math.max(draft.sortOrder, AUTO_NEW_MIN_SORT_ORDER);
    const [inserted] = await tx<AdminPromptTemplateRow[]>`
      INSERT INTO prompt_templates (
        slug, kind, audience, status,
        title_zh, title_en, summary_zh, summary_en,
        scenarios, model_fit_zh, model_fit_en, model_era, filename,
        variables, body_zh, body_en, tips_zh, tips_en,
        related_topics, source_urls, sort_order, version,
        reviewed_at, published_at, previous_revision
      ) VALUES (
        ${draft.slug}, ${draft.kind}, ${draft.audience}, 'published',
        ${draft.title.zh}, ${draft.title.en}, ${draft.summary.zh}, ${draft.summary.en},
        ${draft.scenarios}, ${draft.modelFit.zh}, ${draft.modelFit.en}, ${draft.modelEra}, ${draft.filename},
        ${tx.json(draft.variables as never)}, ${draft.body.zh}, ${draft.body.en}, ${tipsZh}, ${tipsEn},
        ${draft.relatedTopics}, ${draft.sourceUrls}, ${safeSortOrder}, 1,
        ${now}, ${now}, NULL
      )
      RETURNING slug, kind, audience, status, title_zh, title_en, summary_zh, summary_en,
                scenarios, model_fit_zh, model_fit_en, model_era, filename, variables,
                body_zh, body_en, tips_zh, tips_en, related_topics, source_urls,
                sort_order, version, reviewed_at, published_at, previous_revision, created_at, updated_at
    `;
    templateRow = inserted!;
  } else {
    if (!existing || existing.status !== "published") {
      return rejectRace(
        "update_target_missing",
        `目标模板 "${targetSlug}" 不存在或已下架`,
        `Target template "${targetSlug}" does not exist or is no longer published`,
      );
    }
    if (await hasRecentAutoUpdate(targetSlug, now, params.cooldownDays, tx)) {
      return rejectRace(
        "update_cooldown_active",
        `目标模板 "${targetSlug}" 处于自动更新冷却期内`,
        `Target template "${targetSlug}" is inside the auto-update cooldown window`,
      );
    }
    const snapshot = buildRevisionSnapshot(existing, { savedBy: "auto:llm-review", proposalId, now });
    const [updated] = await tx<AdminPromptTemplateRow[]>`
      UPDATE prompt_templates SET
        kind = ${existing.kind},
        audience = ${draft.audience},
        status = 'published',
        title_zh = ${draft.title.zh},
        title_en = ${draft.title.en},
        summary_zh = ${draft.summary.zh},
        summary_en = ${draft.summary.en},
        scenarios = ${draft.scenarios},
        model_fit_zh = ${draft.modelFit.zh},
        model_fit_en = ${draft.modelFit.en},
        model_era = ${draft.modelEra},
        filename = ${draft.filename},
        variables = ${tx.json(draft.variables as never)},
        body_zh = ${draft.body.zh},
        body_en = ${draft.body.en},
        tips_zh = ${tipsZh},
        tips_en = ${tipsEn},
        related_topics = ${draft.relatedTopics},
        source_urls = ${draft.sourceUrls},
        sort_order = ${existing.sort_order},
        version = version + 1,
        reviewed_at = ${now},
        published_at = coalesce(published_at, ${now}),
        previous_revision = ${tx.json(snapshot as never)},
        updated_at = ${now}
      WHERE slug = ${targetSlug}
      RETURNING slug, kind, audience, status, title_zh, title_en, summary_zh, summary_en,
                scenarios, model_fit_zh, model_fit_en, model_era, filename, variables,
                body_zh, body_en, tips_zh, tips_en, related_topics, source_urls,
                sort_order, version, reviewed_at, published_at, previous_revision, created_at, updated_at
    `;
    templateRow = updated!;
  }

  const publishedDetail: PromptReviewDetail = { ...detailBase, decision: "auto_published" };
  const [updatedProposal] = await tx<PromptProposalRow[]>`
    UPDATE prompt_proposals SET
      status = 'approved',
      draft = ${tx.json(draft as never)},
      review_state = 'passed',
      review_score = ${totalScore},
      review_risk_level = ${riskLevel},
      review_detail = ${tx.json(publishedDetail as never)},
      reviewed_by = 'auto:llm-review',
      reviewed_at = ${now}
    WHERE id = ${proposalId}
    RETURNING id, proposal_kind, target_slug, status, fingerprint, draft,
              rationale_zh, rationale_en, source_article_ids, source_urls,
              model_used, review_state, review_score, review_risk_level, review_detail,
              reviewed_by, reviewed_at, created_at
  `;

  const template = rowToAdminPrompt(templateRow);
  await audit(
    "auto:llm-review",
    "prompt.proposal.auto_publish",
    `prompt:${template.slug}`,
    detailBase.reason?.en ?? `Auto-published proposal #${proposalId} (score ${totalScore})`,
    existing ? { version: existing.version, status: existing.status, title: existing.title_zh } : null,
    {
      proposalId,
      proposalKind: proposal.proposal_kind,
      version: template.version,
      status: template.status,
      sortOrder: template.sortOrder,
      score: totalScore,
      scores: detailBase.scores ?? null,
      riskLevel,
    },
    { db: tx },
  );
  await notifyPromptsChanged("auto-publish", tx, template.slug);

  return {
    outcome: "published",
    template,
    proposal: rowToAdminProposal(updatedProposal!),
  };
}

/** Count pending AI prompt proposals for the admin navigation badge. */
export async function countPendingPromptProposals(): Promise<number> {
  const [row] = await sql<{ count: number }[]>`
    SELECT count(*)::int AS count FROM prompt_proposals WHERE status = 'pending'
  `;
  return row?.count ?? 0;
}

/** Daily retention cleanup for bounded table `prompt_proposals`: prune settled proposals older than 90 days. */
export async function prunePromptProposals(now: Date, retentionDays = 90): Promise<{ deletedProposals: number }> {
  const cutoff = new Date(now.getTime() - retentionDays * 86_400_000);
  const res = await sql`
    DELETE FROM prompt_proposals
    WHERE status IN ('approved', 'rejected')
      AND coalesce(reviewed_at, created_at) < ${cutoff}
  `;
  return { deletedProposals: res.count };
}
