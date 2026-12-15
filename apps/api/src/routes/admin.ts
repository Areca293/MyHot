// /api/admin/*: queries are GET, creation POST, edits PATCH, business commands POST.
// Every route goes through adminHandler (session + CSRF); manual changes are audited in the modules.
import { readFile } from "node:fs/promises";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import { OPERATOR_IDS, SOURCE_WINDOWS, type AdminMe, type AdminSourceUpdate } from "@aihot/contracts/admin";
import { actorOf } from "@aihot/backend/admin/auth";
import { navCounts } from "@aihot/backend/admin/navigation";
import { listAudit } from "@aihot/backend/audit";
import { importSelectBenchRun, listSelectBenchRuns, selectBenchRun } from "@aihot/backend/admin/selectbench";
import { modelsOverview, switchModel } from "@aihot/backend/admin/models";
import { providersOverview, syncAdminProviders, updateProviderPrice } from "@aihot/backend/admin/providers";
import { contentChain, overrideFields, rerun, searchContent, setSeoIndexed, setVisibility } from "@aihot/backend/admin/content";
import { detachFromFact, mergeStories } from "@aihot/backend/events/corrections";
import { banFeedbackEmail, banSource, eraseFeedback, feedbackScreenshot, listFeedback, unbanSource, updateFeedback } from "@aihot/backend/admin/feedback";
import { requeueFailedArticles, runsOverview } from "@aihot/backend/admin/runs";
import { resolveDelivery } from "@aihot/backend/notify/deliver";
import { releaseReceipt } from "@aihot/backend/operations/recover";
import { replaceContactQr, setTargetEnabled, settingsOverview, updateBudget } from "@aihot/backend/admin/settings";
import { batchSourceUpdate, createSource, fetchNow, listSources, previewSource, previewStoredSource, sourceDetail, updateSource, type SourceListFilters } from "@aihot/backend/admin/sources";
import { cachedByKey } from "@aihot/backend/lib/cache";
import { clampedInt, sendProblem } from "../http/respond.ts";
import { adminHandler } from "./admin-auth.ts";

type Q = Record<string, string | undefined>;
const q = (req: FastifyRequest) => req.query as Q;
const body = <T = Record<string, unknown>>(req: FastifyRequest) => (req.body ?? {}) as T;
const param = (req: FastifyRequest, name: string) => (req.params as Record<string, string>)[name]!;
const notFound = (req: FastifyRequest, reply: FastifyReply) => sendProblem(req, reply, { status: 404, code: "not_found", detail: "Not found." });
const orNotFound = <T>(req: FastifyRequest, reply: FastifyReply, value: T | null) => (value === null || value === undefined ? notFound(req, reply) : value);
const page = (req: FastifyRequest) => clampedInt(q(req).page, 1, 10_000, 1);
const positiveInt = z.number().int().positive();
const requiredReason = z.string().trim().min(1);
const sourceWindow = z.enum(SOURCE_WINDOWS).default("7d");
const sourceList = cachedByKey((filters: SourceListFilters) => JSON.stringify(filters), listSources,
  { freshMs: 40_000, maxStaleMs: 45_000, maxKeys: 40 });

function positiveIntParam(req: FastifyRequest): number {
  return z.string().regex(/^[0-9]+$/).transform(Number).pipe(positiveInt).parse(param(req, "id"));
}

function decodeImage(dataUrl: unknown): Buffer {
  const m = /^data:image\/(png|jpeg|webp);base64,(.+)$/s.exec(String(dataUrl ?? ""));
  if (!m) throw Object.assign(new Error("image must be a PNG, JPEG or WebP data URL"), { statusCode: 400 });
  return Buffer.from(m[2]!, "base64");
}

export function registerAdmin(app: FastifyInstance) {
  // Who is signed in, and the CSRF token the admin pages send with their writes.
  app.get("/api/admin/me", adminHandler(async (_req, _reply, admin): Promise<AdminMe> => ({ name: admin.name, csrf: admin.csrf, dev: admin.dev })));

  // Sources
  app.get("/api/admin/sources", adminHandler(async (req) => {
    const f = q(req);
    return sourceList({ q: f.q, kind: f.kind, health: f.health, mode: f.mode, use: f.use,
      enabled: f.enabled as "true" | "false" | undefined, page: page(req), window: sourceWindow.parse(f.window),
      sort: f.sort, dir: f.dir, preset: f.preset });
  }));
  app.post("/api/admin/sources", adminHandler(async (req, _reply, admin) => {
    const result = await createSource(body(req), actorOf(admin));
    sourceList.clear();
    return result;
  }));
  app.post("/api/admin/sources/batch", adminHandler(async (req, _reply, admin) => {
    const result = await batchSourceUpdate(req.body, actorOf(admin));
    sourceList.clear();
    return result;
  }));
  app.post("/api/admin/sources/preview", adminHandler(async (req) => previewSource(body(req) as never)));
  app.get("/api/admin/sources/:id", adminHandler(async (req, reply) => orNotFound(req, reply,
    await sourceDetail(param(req, "id"), sourceWindow.parse(q(req).window)))));
  app.patch("/api/admin/sources/:id", adminHandler(async (req, reply, admin) => {
    const b = body<AdminSourceUpdate>(req);
    const updated = await updateSource(param(req, "id"), b, actorOf(admin));
    if (updated) sourceList.clear();
    return orNotFound(req, reply, updated);
  }));
  app.post("/api/admin/sources/:id/preview", adminHandler(async (req, reply) => orNotFound(req, reply, await previewStoredSource(param(req, "id")))));
  app.post("/api/admin/sources/:id/fetch", adminHandler(async (req, reply, admin) => orNotFound(req, reply, await fetchNow(param(req, "id"), actorOf(admin)))));

  // Content and events
  app.get("/api/admin/content", adminHandler(async (req) => ({ rows: await searchContent(q(req).q ?? "") })));
  app.get("/api/admin/content/:id", adminHandler(async (req, reply) => orNotFound(req, reply, await contentChain(param(req, "id")))));
  app.post("/api/admin/content/:id/visibility", adminHandler(async (req, _reply, admin) => setVisibility(param(req, "id"), body(req) as never, actorOf(admin))));
  app.post("/api/admin/content/:id/seo", adminHandler(async (req, reply, admin) => orNotFound(req, reply, await setSeoIndexed(param(req, "id"), body(req) as never, actorOf(admin)))));
  app.post("/api/admin/content/:id/override", adminHandler(async (req, _reply, admin) => overrideFields(param(req, "id"), body(req) as never, actorOf(admin))));
  app.post("/api/admin/content/:id/rerun", adminHandler(async (req, reply, admin) => {
    const b = body<import("@aihot/contracts/admin").AdminRerun>(req);
    const requestId = String(req.headers["idempotency-key"] ?? "");
    return orNotFound(req, reply, await rerun(param(req, "id"), b.step, requestId, actorOf(admin), { preview: b.preview, version: b.version }));
  }));
  app.post("/api/admin/content/:id/detach", adminHandler(async (req, _reply, admin) => detachFromFact(param(req, "id"), String(body(req).reason ?? ""), actorOf(admin))));
  app.post("/api/admin/stories/merge", adminHandler(async (req, reply, admin) => {
    const b = z.object({ from: positiveInt, into: positiveInt, reason: requiredReason })
      .refine(({ from, into }) => from !== into, { path: ["into"], message: "Choose a different story" }).parse(req.body);
    return orNotFound(req, reply, await mergeStories(b.from, b.into, b.reason, actorOf(admin)));
  }));

  // Feedback
  app.get("/api/admin/feedback", adminHandler(async (req) => {
    const f = q(req);
    return listFeedback({ status: f.status, kind: f.kind, idea: f.idea, q: f.q, page: page(req) });
  }));
  app.patch("/api/admin/feedback/:id", adminHandler(async (req, reply, admin) => orNotFound(req, reply, await updateFeedback(positiveIntParam(req), body(req) as never, actorOf(admin)))));
  app.post("/api/admin/feedback/:id/erase", adminHandler(async (req, reply, admin) => orNotFound(req, reply, await eraseFeedback(positiveIntParam(req), requiredReason.parse(body(req).reason), actorOf(admin)))));
  app.get("/api/admin/feedback/:id/screenshot", adminHandler(async (req, reply) => {
    const file = await feedbackScreenshot(positiveIntParam(req));
    const data = file ? await readFile(file).catch(() => null) : null;
    if (!data) return notFound(req, reply);
    const ext = file!.split(".").pop();
    return reply
      .header("X-Content-Type-Options", "nosniff")
      .header("Content-Security-Policy", "default-src 'none'; sandbox")
      .type(ext === "jpeg" || ext === "jpg" ? "image/jpeg" : `image/${ext}`)
      .send(data);
  }));
  app.post("/api/admin/feedback-bans", adminHandler(async (req, reply, admin) => {
    const b = z.union([
      z.strictObject({ feedbackId: positiveInt, reason: requiredReason }),
      z.strictObject({ sourceHash: z.string().trim().min(1), reason: requiredReason }),
    ]).parse(req.body);
    if ("feedbackId" in b) await banFeedbackEmail(b.feedbackId, b.reason, actorOf(admin));
    else await banSource(b.sourceHash, b.reason, actorOf(admin));
    return reply.code(204).send();
  }));
  app.delete("/api/admin/feedback-bans/:hash", adminHandler(async (req, reply, admin) => {
    await unbanSource(param(req, "hash"), actorOf(admin));
    return reply.code(204).send();
  }));

  // Runs
  app.get("/api/admin/runs", adminHandler(async () => runsOverview()));
  app.post("/api/admin/receipts/:id/release", adminHandler(async (req, reply, admin) => orNotFound(req, reply, await releaseReceipt(positiveIntParam(req), body(req) as never, actorOf(admin)))));
  app.post("/api/admin/deliveries/:id/resolve", adminHandler(async (req, reply, admin) => orNotFound(req, reply, await resolveDelivery(positiveIntParam(req), body(req) as never, actorOf(admin)))));
  app.post("/api/admin/processing/requeue", adminHandler(async (req, _reply, admin) => requeueFailedArticles(body(req) as never, actorOf(admin))));

  // Settings
  app.get("/api/admin/settings", adminHandler(async () => settingsOverview()));
  app.post("/api/admin/settings/contact-qr", { bodyLimit: 10 * 1024 * 1024 }, adminHandler(async (req, _reply, admin) => {
    const b = z.object({ slot: z.enum(["wechatQr", "feishuQr"]), image: z.string().nullable() }).parse(req.body);
    return replaceContactQr({ slot: b.slot, data: b.image === null ? null : decodeImage(b.image) }, actorOf(admin));
  }));
  app.post("/api/admin/notify-targets/:key", adminHandler(async (req, reply, admin) => {
    const b = body<{ enabled: boolean; reason: string }>(req);
    return orNotFound(req, reply, await setTargetEnabled(param(req, "key"), !!b.enabled, b.reason, actorOf(admin)));
  }));
  app.put("/api/admin/budgets/:service", adminHandler(async (req, _reply, admin) => updateBudget(param(req, "service"), body(req) as never, actorOf(admin))));


  // Models and evaluation
  app.get("/api/admin/providers", adminHandler(async (req) => providersOverview(
    clampedInt(q(req).days, 1, 30, 7), q(req).includeUnconfigured === "true",
  )));
  app.post("/api/admin/providers/sync", adminHandler(async () => syncAdminProviders()));
  app.post("/api/admin/providers/:id/sync", adminHandler(async req => syncAdminProviders(z.enum(OPERATOR_IDS).parse(param(req, "id")))));
  app.put("/api/admin/prices/:service", adminHandler(async (req, _reply, admin) => updateProviderPrice(param(req, "service"), req.body, actorOf(admin))));
  app.get("/api/admin/models", adminHandler(async (req) => modelsOverview(clampedInt(q(req).days, 1, 90, 7))));
  app.post("/api/admin/models/:capability", adminHandler(async (req, _reply, admin) => {
    const b = body<{ model: string | null; reason: string }>(req);
    return switchModel(param(req, "capability"), b.model ?? null, String(b.reason ?? ""), actorOf(admin));
  }));

  // SelectBench
  app.get("/api/admin/selectbench", adminHandler(async () => ({ runs: await listSelectBenchRuns() })));
  app.get("/api/admin/selectbench/:id", adminHandler(async (req, reply) => {
    const f = q(req);
    return orNotFound(req, reply, await selectBenchRun(param(req, "id"), { model: f.model, outcome: f.outcome, stratum: f.stratum, disagree: f.disagree === "1" }));
  }));
  app.post("/api/admin/selectbench/import", { bodyLimit: 10 * 1024 * 1024 }, adminHandler(async (req, _reply, admin) => {
    const b = body<{ label: string; report: unknown }>(req);
    return importSelectBenchRun(b.report, String(b.label || "导入的对比运行"), actorOf(admin));
  }));

  // Attention counts for the navigation, and the audit trail.
  app.get("/api/admin/nav-counts", adminHandler(async () => navCounts()));
  app.get("/api/admin/audit", adminHandler(async (req) => listAudit({ subject: q(req).subject, action: q(req).action, page: page(req) })));
}
