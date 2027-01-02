// Admin HTTP routes for modules/prompts: /api/admin/prompts*
// Enforces sessionPrincipal authentication, timingSafeEqual x-csrf-token on all writes, Cache-Control: no-store, and audit logging.
import { timingSafeEqual } from "node:crypto";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { ZodError, z } from "zod";
import { actorOf, sessionPrincipal, type AdminPrincipal } from "@aihot/backend/admin/auth";
import { audit, Conflict } from "@aihot/backend/audit";
import { sql } from "@aihot/backend/db";
import { enqueueOn } from "@aihot/backend/jobs/queue";
import type { ModuleQueue } from "@aihot/backend/modules";
import { promptsCurationEnabled } from "../backend/curation.ts";
import { promptsAutoPublishEnabled, promptsAutoReviewEnabled } from "../backend/review.ts";
import {
  approvePromptProposal,
  createPromptTemplate,
  getAutoPublishQuota,
  importPromptTemplates,
  listAdminPrompts,
  listAdminProposals,
  rejectPromptProposal,
  rollbackPromptTemplate,
  seedPromptTemplates,
  transitionPromptStatus,
  updatePromptTemplate,
} from "../backend/store.ts";
import {
  INDUSTRY_TOPICS,
  PROMPT_STATUSES,
  PROPOSAL_KINDS,
  PROPOSAL_STATUSES,
  type AdminPromptsPayload,
  type AdminProposalsPayload,
} from "../schema.ts";

export interface CurateJobPayload {
  mode: "discover" | "refresh";
  trigger: "schedule" | "manual";
}

export interface ReviewJobPayload {
  proposalId: number;
  trigger: "curate" | "schedule" | "manual";
}

function csrfMatches(header: unknown, expected: string): boolean {
  if (typeof header !== "string") return false;
  const a = Buffer.from(header);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

function sendAdminProblem(req: FastifyRequest, reply: FastifyReply, status: number, code: string, detail: string) {
  return reply
    .code(status)
    .header("Content-Type", "application/problem+json")
    .header("Cache-Control", "no-store")
    .header("X-Request-Id", req.id)
    .send({
      type: `/problems/${code.replace(/_/g, "-")}`,
      title: status === 401 ? "Unauthorized" : status === 403 ? "Forbidden" : status === 404 ? "Not found" : status === 409 ? "Conflict" : "Bad request",
      status,
      detail,
      code,
      requestId: req.id,
    });
}

function withAdmin(fn: (req: FastifyRequest, reply: FastifyReply, admin: AdminPrincipal) => Promise<unknown>) {
  return async (req: FastifyRequest, reply: FastifyReply) => {
    reply.header("Cache-Control", "no-store");
    const admin = await sessionPrincipal(req.headers.cookie);
    if (!admin) return sendAdminProblem(req, reply, 401, "unauthorized", "Sign in to the admin first.");
    if (req.method !== "GET" && req.method !== "HEAD" && !csrfMatches(req.headers["x-csrf-token"], admin.csrf)) {
      return sendAdminProblem(req, reply, 403, "forbidden", "Missing or stale CSRF token.");
    }
    try {
      return await fn(req, reply, admin);
    } catch (error) {
      if (error instanceof ZodError) {
        const detail = error.issues.map((issue) => `${issue.path.join(".") || "请求"}: ${issue.message}`).join("; ").slice(0, 400);
        return sendAdminProblem(req, reply, 400, "invalid_request", detail);
      }
      if (error instanceof Conflict) {
        return sendAdminProblem(req, reply, 409, error.code, error.message);
      }
      req.log.error({ err: error, path: req.url.split("?")[0] }, "prompts admin api error");
      return sendAdminProblem(req, reply, 500, "internal_error", (error as Error).message.slice(0, 300));
    }
  };
}

const statusBodySchema = z.object({
  action: z.enum(["publish", "draft", "archive", "review"]),
  reason: z.string().trim().max(500).optional(),
});

const importBodySchema = z.object({
  items: z.array(z.unknown()).min(1, "导入数组不能为空").max(200),
  dryRun: z.boolean().optional(),
  mode: z.enum(["upsert", "insert-only"]).optional(),
  reason: z.string().trim().max(500).optional(),
});

const approveBodySchema = z.object({
  draft: z.unknown().optional(),
  publish: z.boolean().optional(),
  reason: z.string().trim().max(500).optional(),
});

const rejectBodySchema = z.object({
  reason: z.string().trim().max(500).optional(),
});

const curateBodySchema = z.object({
  mode: z.enum(["discover", "refresh"]),
});

const rollbackBodySchema = z.object({
  reason: z.string().trim().max(500).optional(),
});

export function registerAdminPromptRoutes(
  app: FastifyInstance,
  curateQueue: ModuleQueue<CurateJobPayload>,
  reviewQueue?: ModuleQueue<ReviewJobPayload>,
) {
  app.get("/api/admin/prompts", withAdmin(async (req, _reply, admin) => {
    const query = (req.query ?? {}) as Record<string, string | undefined>;
    const rawStatus = query.status?.trim();
    const status = rawStatus && (PROMPT_STATUSES as readonly string[]).includes(rawStatus)
      ? (rawStatus as (typeof PROMPT_STATUSES)[number])
      : "all";
    const [data, autoPublishQuota] = await Promise.all([
      listAdminPrompts({
        status,
        kind: query.kind?.trim() || undefined,
        q: query.q?.trim() || undefined,
      }),
      getAutoPublishQuota(),
    ]);
    const payload: AdminPromptsPayload = {
      csrf: admin.csrf,
      templates: data.templates,
      counts: data.counts,
      pendingProposalCount: data.pendingProposalCount,
      curationEnabled: promptsCurationEnabled(),
      autoReviewEnabled: promptsAutoReviewEnabled(),
      autoPublishEnabled: promptsAutoPublishEnabled(),
      autoPublishQuota,
      topics: INDUSTRY_TOPICS,
    };
    return payload;
  }));

  app.post("/api/admin/prompts", withAdmin(async (req, reply, admin) => {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const reason = typeof body.reason === "string" ? body.reason.trim().slice(0, 500) : null;
    const created = await createPromptTemplate(body, actorOf(admin), { reason, requestId: req.id });
    return reply.code(201).send({ item: created });
  }));

  app.put("/api/admin/prompts/:slug", withAdmin(async (req, reply, admin) => {
    const slug = ((req.params as { slug?: string }).slug ?? "").trim();
    const body = (req.body ?? {}) as Record<string, unknown>;
    const reason = typeof body.reason === "string" ? body.reason.trim().slice(0, 500) : null;
    const updated = await updatePromptTemplate(slug, body, actorOf(admin), { reason, requestId: req.id });
    if (!updated) return sendAdminProblem(req, reply, 404, "not_found", `Template "${slug}" not found.`);
    return { item: updated };
  }));

  app.post("/api/admin/prompts/:slug/status", withAdmin(async (req, reply, admin) => {
    const slug = ((req.params as { slug?: string }).slug ?? "").trim();
    const parsed = statusBodySchema.parse(req.body ?? {});
    const updated = await transitionPromptStatus(slug, parsed.action, actorOf(admin), {
      reason: parsed.reason ?? null,
      requestId: req.id,
    });
    if (!updated) return sendAdminProblem(req, reply, 404, "not_found", `Template "${slug}" not found.`);
    return { item: updated };
  }));

  app.post("/api/admin/prompts/:slug/rollback", withAdmin(async (req, reply, admin) => {
    const slug = ((req.params as { slug?: string }).slug ?? "").trim();
    const parsed = rollbackBodySchema.parse(req.body ?? {});
    const result = await rollbackPromptTemplate(slug, actorOf(admin), {
      reason: parsed.reason ?? null,
      requestId: req.id,
    });
    if (!result) return sendAdminProblem(req, reply, 404, "not_found", `Template "${slug}" not found.`);
    return result;
  }));

  app.post("/api/admin/prompts/seed", withAdmin(async (req, _reply, admin) => {
    const result = await seedPromptTemplates({ actor: actorOf(admin), requestId: req.id });
    return result;
  }));

  app.post("/api/admin/prompts/import", withAdmin(async (req, _reply, admin) => {
    const parsed = importBodySchema.parse(req.body ?? {});
    return importPromptTemplates(parsed.items, actorOf(admin), {
      dryRun: parsed.dryRun,
      mode: parsed.mode,
      reason: parsed.reason ?? null,
      requestId: req.id,
    });
  }));

  app.get("/api/admin/prompts/proposals", withAdmin(async (req) => {
    const query = (req.query ?? {}) as Record<string, string | undefined>;
    const rawStatus = query.status?.trim();
    const rawKind = query.kind?.trim();
    const status = rawStatus && (PROPOSAL_STATUSES as readonly string[]).includes(rawStatus)
      ? (rawStatus as (typeof PROPOSAL_STATUSES)[number])
      : "all";
    const kind = rawKind && (PROPOSAL_KINDS as readonly string[]).includes(rawKind)
      ? (rawKind as (typeof PROPOSAL_KINDS)[number])
      : "all";
    const payload: AdminProposalsPayload = await listAdminProposals({ status, kind });
    return payload;
  }));

  app.post("/api/admin/prompts/proposals/:id/approve", withAdmin(async (req, reply, admin) => {
    const id = Number((req.params as { id?: string }).id);
    if (!Number.isInteger(id) || id <= 0) return sendAdminProblem(req, reply, 400, "invalid_request", "Invalid proposal id.");
    const parsed = approveBodySchema.parse(req.body ?? {});
    const result = await approvePromptProposal(id, actorOf(admin), {
      draft: parsed.draft,
      publish: parsed.publish === true,
      reason: parsed.reason ?? null,
      requestId: req.id,
    });
    if (!result) return sendAdminProblem(req, reply, 404, "not_found", `Proposal #${id} not found.`);
    return result;
  }));

  app.post("/api/admin/prompts/proposals/:id/reject", withAdmin(async (req, reply, admin) => {
    const id = Number((req.params as { id?: string }).id);
    if (!Number.isInteger(id) || id <= 0) return sendAdminProblem(req, reply, 400, "invalid_request", "Invalid proposal id.");
    const parsed = rejectBodySchema.parse(req.body ?? {});
    const proposal = await rejectPromptProposal(id, actorOf(admin), {
      reason: parsed.reason ?? null,
      requestId: req.id,
    });
    if (!proposal) return sendAdminProblem(req, reply, 404, "not_found", `Proposal #${id} not found.`);
    return { proposal };
  }));

  app.post("/api/admin/prompts/proposals/:id/review", withAdmin(async (req, reply, admin) => {
    if (!promptsAutoReviewEnabled() || !reviewQueue) {
      return sendAdminProblem(
        req,
        reply,
        409,
        "review_disabled",
        "PROMPTS_AUTO_REVIEW_ENABLED=true and MODEL_CALLS_ENABLED=true are required before running automated review.",
      );
    }
    const id = Number((req.params as { id?: string }).id);
    if (!Number.isInteger(id) || id <= 0) return sendAdminProblem(req, reply, 400, "invalid_request", "Invalid proposal id.");
    const [existing] = await sql<{ id: string | number; status: string }[]>`
      SELECT id, status FROM prompt_proposals WHERE id = ${id} LIMIT 1
    `;
    if (!existing) return sendAdminProblem(req, reply, 404, "not_found", `Proposal #${id} not found.`);
    if (existing.status !== "pending") {
      return sendAdminProblem(req, reply, 409, "proposal_not_pending", `Proposal #${id} is already ${existing.status}.`);
    }
    const jobId = await enqueueOn(
      reviewQueue,
      { proposalId: id, trigger: "manual" },
      { singletonKey: `prompts-review:${id}` },
    );
    await audit(
      actorOf(admin),
      "prompt.proposal.review_trigger",
      `prompt_proposal:${id}`,
      "Manual auto-review trigger",
      null,
      { proposalId: id, jobId },
      { requestId: req.id },
    );
    return { queued: true, proposalId: id, jobId };
  }));

  app.post("/api/admin/prompts/curate", withAdmin(async (req, reply, admin) => {
    if (!promptsCurationEnabled()) {
      return sendAdminProblem(
        req,
        reply,
        409,
        "curation_disabled",
        "PROMPTS_CURATION_ENABLED=true and MODEL_CALLS_ENABLED=true are required before running curation scans.",
      );
    }
    const parsed = curateBodySchema.parse(req.body ?? {});
    const jobId = await enqueueOn(curateQueue, { mode: parsed.mode, trigger: "manual" });
    await audit(
      actorOf(admin),
      "prompt.curate.trigger",
      `prompts:${parsed.mode}`,
      "Manual curation scan",
      null,
      { mode: parsed.mode, jobId },
      { requestId: req.id },
    );
    return { queued: true, mode: parsed.mode, jobId };
  }));
}
