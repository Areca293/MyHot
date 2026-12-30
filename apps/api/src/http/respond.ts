// Shared HTTP helpers: Problem JSON, public API headers, ETag / 304, strict query parsing.
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { POLICY } from "@aihot/site";
import { etagMatches, NO_STORE, PUBLIC_API_CORS, type ProblemDetails } from "@aihot/contracts/http-policy";
import { weakEtag } from "@aihot/backend/lib/ids";
import { siteUrl } from "@aihot/backend/publication/links";
import type { JsonNotice } from "@aihot/backend/modules";

export { etagMatches, weakEtag };

/** Bound the per-process client table as well as each client's burst. */
export function limitPublicReads(app: FastifyInstance) {
  const clients = new Map<string, { tokens: number; at: number }>();
  app.addHook("onRequest", async (req, reply) => {
    const path = req.routeOptions.url ?? "";
    if (!/^\/(?:api\/(?:v1\/|mcp$|site\/(?:(?:zh|en)\/)?items\/availability$)|og\/)/.test(path)) return;
    const now = performance.now();
    const bucket = clients.get(req.ip) ?? { tokens: 120, at: now };
    bucket.tokens = Math.min(120, bucket.tokens + (now - bucket.at) / 50);
    bucket.at = now;
    clients.delete(req.ip);
    clients.set(req.ip, bucket);
    if (clients.size > 10_000) clients.delete(clients.keys().next().value!);
    if (bucket.tokens < 1) return sendProblem(req, reply, { status: 429, code: "rate_limited", detail: "Too many requests.", retryAfter: 1 });
    bucket.tokens--;
  });
}

const IF_NONE_MATCH = "if-none-match" as const;

/** Captures and clears a request's If-None-Match header, exposing only etagMatches() comparison. */
export function takeIfNoneMatch(req: FastifyRequest): (etag: string) => boolean {
  const raw = req.headers[IF_NONE_MATCH];
  if (raw !== undefined) delete req.headers[IF_NONE_MATCH];
  const value = Array.isArray(raw) ? raw.join(", ") : raw;
  return (etag) => etagMatches(value, etag);
}

const PROBLEM_TITLES: Record<number, string> = {
  400: "Bad request",
  403: "Forbidden",
  404: "Not found",
  405: "Method not allowed",
  409: "Conflict",
  410: "Gone",
  429: "Too many requests",
  500: "Internal error",
  503: "Temporarily unavailable",
};

export interface ProblemInit extends Pick<ProblemDetails, "status" | "code" | "detail" | "retryAfter">, Partial<Pick<ProblemDetails, "type" | "title">> {
  cacheControl?: string;
  extensions?: Record<string, unknown> & { [Field in keyof ProblemDetails]?: never };
}

export function sendProblem(req: FastifyRequest, reply: FastifyReply, p: ProblemInit) {
  return reply.send(problemPayload(req, reply, p));
}

/** Also usable from onSend, where Fastify expects a replacement payload rather than a second send(). */
export function problemPayload(req: FastifyRequest, reply: FastifyReply, p: ProblemInit) {
  const body: ProblemDetails = {
    type: p.type ?? `/problems/${p.code.replace(/_/g, "-")}`,
    title: p.title ?? PROBLEM_TITLES[p.status] ?? "Error",
    status: p.status,
    detail: p.detail,
    code: p.code,
    requestId: req.id,
    retryAfter: p.retryAfter,
    ...p.extensions,
  };
  if (p.retryAfter !== undefined) {
    reply.header("Retry-After", String(p.retryAfter));
  }
  reply
    .code(p.status)
    .header("Content-Type", "application/problem+json")
    .header("X-Request-Id", req.id)
    .header("Cache-Control", p.cacheControl ?? NO_STORE);
  return Buffer.from(JSON.stringify(body));
}

export interface PublicHeadersOptions {
  cors?: boolean;
}

/** CORS for public machine endpoints, and the site's usage-policy headers (POLICY.terms.headers). */
export function applyPublicHeaders(reply: FastifyReply, opts: PublicHeadersOptions = {}) {
  if (opts.cors !== false) for (const [k, v] of Object.entries(PUBLIC_API_CORS)) reply.header(k, v);
  if (POLICY.terms.headers) {
    for (const [k, v] of Object.entries(POLICY.terms.headers)) reply.header(k, v);
    reply.header("Link", `<${siteUrl("/terms")}>; rel="terms-of-service"`);
  }
}

/** Appends a Link header entry without ever producing `"undefined, …"` when none was set yet. */
export function appendLink(reply: FastifyReply, value: string): void {
  const existing = reply.getHeader("Link");
  if (!existing) {
    reply.header("Link", value);
  } else if (Array.isArray(existing)) {
    reply.header("Link", [...existing, value].join(", "));
  } else {
    reply.header("Link", `${existing}, ${value}`);
  }
}

export function applyEtagHeaders(reply: FastifyReply, etag: string, cacheControl: string) {
  reply.header("ETag", etag).header("Cache-Control", cacheControl).header("Vary", "Accept-Encoding");
}

export function applyPageMarkdownHeaders(reply: FastifyReply, path: string) {
  reply.header("X-Robots-Tag", "noindex").header("Link", `<${siteUrl(path)}>; rel="canonical"`);
}

/**
 * Sends JSON with a weak ETag; answers 304 with an empty body when If-None-Match matches.
 * `etagOf` names the content the tag stands for when the body also carries per-request values
 * (a snapshot's `asOf`), so unchanged content still answers 304.
 */
export function sendJsonWithEtag(req: FastifyRequest, reply: FastifyReply, body: unknown, opts: { etagPrefix: string; cacheControl: string; etagOf?: unknown }) {
  const text = opts.etagOf === undefined ? JSON.stringify(body) : undefined;
  const etag = weakEtag(opts.etagPrefix, text ?? JSON.stringify(opts.etagOf));
  applyEtagHeaders(reply, etag, opts.cacheControl);
  if (etagMatches(req.headers[IF_NONE_MATCH], etag)) return reply.code(304).send();
  return reply.header("Content-Type", "application/json; charset=utf-8").send(text ?? JSON.stringify(body));
}

/**
 * JSON with a reminder for the person behind the request on top (JsonNotice), or as it is without one.
 * The reminder is part of the ETag; one the shared caches cannot tell apart is never kept in them.
 */
export function sendJsonWithNotice(req: FastifyRequest, reply: FastifyReply, body: object, notice: JsonNotice | null, opts: Parameters<typeof sendJsonWithEtag>[3]) {
  if (!notice) return sendJsonWithEtag(req, reply, body, opts);
  return sendJsonWithEtag(req, reply, { ...body, notice: notice.notice }, {
    ...opts,
    ...(notice.private ? { cacheControl: "private, no-store" } : {}),
    etagOf: opts.etagOf === undefined ? undefined : { content: opts.etagOf, notice: notice.notice },
  });
}

export function sendTextWithEtag(req: FastifyRequest, reply: FastifyReply, text: string, opts: { etagPrefix: string; cacheControl: string; contentType: string }) {
  const etag = weakEtag(opts.etagPrefix, text);
  applyEtagHeaders(reply, etag, opts.cacheControl);
  if (etagMatches(req.headers[IF_NONE_MATCH], etag)) return reply.code(304).send();
  return reply.header("Content-Type", opts.contentType).send(text);
}

/** A readable alternative for machine readers; search engines index its canonical web page. */
export function sendPageMarkdown(req: FastifyRequest, reply: FastifyReply, text: string, opts: { path: string; etagPrefix: string; cacheControl: string }) {
  applyPageMarkdownHeaders(reply, opts.path);
  return sendTextWithEtag(req, reply, text, { ...opts, contentType: "text/markdown; charset=utf-8" });
}

export class QueryError extends Error {}

/**
 * Strict query parsing for public APIs: only declared parameters, each at most once.
 * Unknown parameters (including cache busters like `_`) and duplicates are 400.
 */
export function strictQuery(req: FastifyRequest, allowed: readonly string[]): Record<string, string> {
  const raw = req.raw.url ?? "";
  const qIndex = raw.indexOf("?");
  const params = new URLSearchParams(qIndex >= 0 ? raw.slice(qIndex + 1) : "");
  const out: Record<string, string> = {};
  for (const [key, value] of params) {
    if (!allowed.includes(key)) throw new QueryError(`Unknown query parameter: ${key}.`);
    if (key in out) throw new QueryError(`Query parameter must not be repeated: ${key}.`);
    if (value.includes("\0")) throw new QueryError("Query parameters must not contain NUL.");
    out[key] = value;
  }
  return out;
}

/** Fastify applies the configured trusted proxy hop count. */
export function clientIp(req: FastifyRequest): string {
  return req.ip;
}

/** Lenient integer parser for internal/site endpoints: rejects floats/NaN and clamps to [min, max]. */
export function clampedInt(raw: string | undefined, min: number, max: number, fallback: number): number {
  if (raw === undefined || raw === "") return fallback;
  const n = Number(raw);
  if (!Number.isInteger(n)) return fallback;
  return Math.min(Math.max(n, min), max);
}

/** Lenient parsing for site endpoints: first value wins, unknown keys ignored. */
export function looseQuery(req: FastifyRequest): Record<string, string> {
  const raw = req.raw.url ?? "";
  const qIndex = raw.indexOf("?");
  const params = new URLSearchParams(qIndex >= 0 ? raw.slice(qIndex + 1) : "");
  const out: Record<string, string> = {};
  for (const [k, v] of params) if (!(k in out)) {
    if (v.includes("\0")) throw new QueryError("Query parameters must not contain NUL.");
    out[k] = v;
  }
  return out;
}
