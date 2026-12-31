// Public read-only HTTP routes for modules/prompts: GET /api/v1/prompts and GET /api/v1/prompts/:slug.
// Never imports admin/auth or paid providers; sets public CORS, ETag/304, and Cache-Control.
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { etagMatches, NO_STORE, PUBLIC_API_CORS } from "@aihot/contracts/http-policy";
import { POLICY } from "@aihot/site";
import { weakEtag } from "@aihot/backend/lib/ids";
import { siteUrl } from "@aihot/backend/publication/links";
import {
  getPublishedPromptBySlug,
  listPublishedPrompts,
  pickRelatedPrompts,
  revisionForPrompt,
  revisionForPrompts,
  type PublicPromptsSort,
} from "../backend/read.ts";
import { isPromptAudienceFilter, isPromptKind } from "../render.ts";
import type { PublicPromptDetailResponse, PublicPromptsListResponse } from "../schema.ts";

const LIST_CACHE_CONTROL = "public, max-age=300, s-maxage=3600, must-revalidate";
const DETAIL_CACHE_CONTROL = "public, max-age=300, s-maxage=3600, must-revalidate";

function applyPublicApiHeaders(reply: FastifyReply) {
  for (const [k, v] of Object.entries(PUBLIC_API_CORS)) reply.header(k, v);
  if (POLICY.terms.headers) {
    for (const [k, v] of Object.entries(POLICY.terms.headers)) reply.header(k, v);
    reply.header("Link", `<${siteUrl("/terms")}>; rel="terms-of-service"`);
  }
}

function sendPublicProblem(req: FastifyRequest, reply: FastifyReply, status: number, code: string, detail: string) {
  return reply
    .code(status)
    .header("Content-Type", "application/problem+json")
    .header("Cache-Control", NO_STORE)
    .header("X-Request-Id", req.id)
    .send({
      type: `/problems/${code.replace(/_/g, "-")}`,
      title: status === 404 ? "Not found" : "Bad request",
      status,
      detail,
      code,
      requestId: req.id,
    });
}

function sendJsonCached(
  req: FastifyRequest,
  reply: FastifyReply,
  payload: unknown,
  etagPrefix: string,
  cacheControl: string,
) {
  const text = JSON.stringify(payload);
  const etag = weakEtag(etagPrefix, text);
  applyPublicApiHeaders(reply);
  reply.header("ETag", etag).header("Cache-Control", cacheControl).header("Vary", "Accept-Encoding");
  if (etagMatches(Array.isArray(req.headers["if-none-match"]) ? req.headers["if-none-match"].join(", ") : req.headers["if-none-match"], etag)) {
    return reply.code(304).send();
  }
  return reply.header("Content-Type", "application/json; charset=utf-8").send(text);
}

export function registerPublicPromptRoutes(app: FastifyInstance) {
  app.get("/api/v1/prompts", async (req, reply) => {
    const query = (req.query ?? {}) as Record<string, string | undefined>;
    const rawKind = query.kind?.trim();
    const rawAudience = query.audience?.trim();
    const rawScenario = query.scenario?.trim();
    const rawQ = query.q?.trim().slice(0, 120);
    const rawSort = query.sort?.trim();

    if (rawKind && rawKind !== "all" && !isPromptKind(rawKind)) {
      return sendPublicProblem(req, reply, 400, "invalid_query", `Invalid kind: ${rawKind}`);
    }
    if (rawAudience && rawAudience !== "all" && rawAudience !== "both" && !isPromptAudienceFilter(rawAudience)) {
      return sendPublicProblem(req, reply, 400, "invalid_query", `Invalid audience: ${rawAudience}`);
    }
    if (rawSort && rawSort !== "featured" && rawSort !== "updated") {
      return sendPublicProblem(req, reply, 400, "invalid_query", `Invalid sort: ${rawSort}`);
    }

    const sort: PublicPromptsSort = rawSort === "updated" ? "updated" : "featured";
    const items = await listPublishedPrompts({
      kind: rawKind && isPromptKind(rawKind) ? rawKind : undefined,
      audience: rawAudience === "both" ? "both" : isPromptAudienceFilter(rawAudience) ? rawAudience : undefined,
      scenario: rawScenario || undefined,
      q: rawQ || undefined,
      sort,
    });

    const body: PublicPromptsListResponse = {
      items,
      total: items.length,
      revision: revisionForPrompts(items),
    };
    return sendJsonCached(req, reply, body, "v1-prompts", LIST_CACHE_CONTROL);
  });

  app.get<{ Params: { slug: string } }>("/api/v1/prompts/:slug", async (req, reply) => {
    const slug = req.params.slug?.trim() ?? "";
    const item = await getPublishedPromptBySlug(slug);
    if (!item) {
      return sendPublicProblem(req, reply, 404, "not_found", `Prompt template "${slug}" not found.`);
    }
    const all = await listPublishedPrompts({ sort: "featured" });
    const related = pickRelatedPrompts(item, all, 4);
    const body: PublicPromptDetailResponse = {
      item,
      related,
      revision: revisionForPrompt(item),
    };
    return sendJsonCached(req, reply, body, `v1-prompt-${item.slug}`, DETAIL_CACHE_CONTROL);
  });
}
