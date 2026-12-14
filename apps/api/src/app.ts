import Fastify, { LogController, type FastifyInstance, type FastifyReply, type FastifyRequest } from "fastify";
import { config } from "@aihot/backend/config";
import { randomUUID, timingSafeEqual } from "node:crypto";
import type { IncomingMessage } from "node:http";
import { isApiOwned, OAUTH_PROBE_PATHS, resolveRedirect } from "@aihot/contracts/http-policy";
import { sql } from "@aihot/backend/db";
import { errorSignature, logError } from "@aihot/backend/lib/log-error";
import { notifyServerError, serverModules } from "@aihot/backend/modules";
import { registerSite } from "./routes/site.ts";
import { registerOg } from "./routes/og.ts";
import { registerAdminAuth } from "./routes/admin-auth.ts";
import { registerIngest } from "./routes/ingest.ts";
import { registerV1, registerV1Fallbacks } from "./routes/v1.ts";
import { registerAgent } from "./routes/agent.ts";
import { registerMedia } from "./routes/media.ts";
import { registerFeeds } from "./routes/feeds.ts";
import { registerStatic } from "./routes/static.ts";
import { registerMcp } from "./routes/mcp.ts";
import { attachL0Snapshots, isInternalL0Warmup, type L0SnapshotsOptions } from "./http/l0-snapshots.ts";
import { monitorEventLoopDelay } from "node:perf_hooks";
import { attachOriginCache, isInternalPrefresh, isLoopbackDirect, type OriginCacheOptions } from "./http/origin-cache.ts";
import { limitPublicReads, sendProblem } from "./http/respond.ts";
import { ADMIN } from "@aihot/site";
import { registerAdmin } from "./routes/admin.ts";

const oauthProbes = new Set(OAUTH_PROBE_PATHS);

const BOT_READS_PATH = "/api/internal/bot-reads";

function internal(req: FastifyRequest) {
  if (isLoopbackDirect(req)) return true;
  if ("x-forwarded-for" in req.headers || "x-real-ip" in req.headers) return false;
  const secret = config.internalApiSecret;
  const token = req.headers["x-internal-api-secret"];
  return !!secret && typeof token === "string" && Buffer.byteLength(token) === Buffer.byteLength(secret)
    && timingSafeEqual(Buffer.from(token), Buffer.from(secret));
}

interface BotRead {
  headers: Record<string, string>;
  status: number;
  count: number;
}

function validBotRead(item: unknown): item is BotRead {
  if (!item || typeof item !== "object") return false;
  const { headers, status, count } = item as Partial<BotRead>;
  return typeof status === "number" && Number.isInteger(status) && status >= 100 && status <= 599
    && typeof count === "number" && Number.isInteger(count) && count >= 1 && count <= 100_000
    && !!headers && typeof headers === "object" && !Array.isArray(headers)
    && Object.values(headers).every((value) => typeof value === "string");
}

/** Quiet ordinary access logs, while keeping errors that happen after the route has returned. */
class RequestLogs extends LogController {
  readonly failures = new WeakSet<IncomingMessage>();
  override incomingRequest() {}
  override routeNotFound() {}
  override requestCompleted(error: Error | null | undefined, request: FastifyRequest, reply: FastifyReply) {
    if (error && !this.failures.has(request.raw)) super.requestCompleted(error, request, reply);
  }
}

export async function buildApp(options: { originCache?: boolean | OriginCacheOptions; l0Snapshots?: boolean | L0SnapshotsOptions } = {}): Promise<FastifyInstance> {
  const logs = new RequestLogs();
  const skipAnalytics = new WeakSet<IncomingMessage>();
  const app = Fastify({
    // Access logs never record query strings (tokens).
    logger: {
      level: process.env.LOG_LEVEL || "info",
      base: { svc: "api", release: process.env.AIHOT_RELEASE ?? "dev" },
      redact: ["req.headers.authorization", "req.headers.cookie"],
      serializers: { err: logError, req: (req) => ({ method: req.method, path: req.url.split("?")[0] }) },
    },
    logController: logs,
    trustProxy: process.env.TRUST_PROXY === "true" ? (_address, index) => index === 0 : false,
    keepAliveTimeout: 65_000,
    requestTimeout: 65_000,
    genReqId: (req) => {
      const incoming = req.headers["x-request-id"];
      return typeof incoming === "string" && /^[A-Za-z0-9._-]{8,64}$/.test(incoming) ? incoming : randomUUID();
    },
    bodyLimit: 256 * 1024,
    routerOptions: { ignoreTrailingSlash: false, maxParamLength: 300 },
  });

  app.server.headersTimeout = 66_000;
  limitPublicReads(app);

  app.setChildLoggerFactory((logger, bindings, options, request) => {
    const child = logger.child({ ...bindings, method: request.method, path: (request.url ?? "/").split("?")[0] }, options);
    // A route's root-cause error already explains this request; the completion hook need not repeat it.
    for (const level of ["warn", "error", "fatal"] as const) {
      const write = child[level];
      child[level] = function (this: typeof child, ...args: unknown[]) {
        if (args[0] && typeof args[0] === "object" && "err" in args[0]) logs.failures.add(request);
        return Reflect.apply(write, this, args);
      } as typeof write;
    }
    return child;
  });

  app.addHook("onResponse", async (req, reply) => {
    const path = (req.raw.url ?? "").split("?")[0] ?? "/";
    // The reverse proxy logs every request; the process only notes the slow and the failed.
    const ms = Math.round(reply.elapsedTime);
    if (!logs.failures.has(req.raw) && (reply.statusCode >= 500 || (ms >= 1000 && path !== "/api/mcp" && !path.startsWith("/api/img-proxy")))) {
      req.log.warn({ reqId: req.id, route: req.routeOptions.url, method: req.method, path, status: reply.statusCode, ms }, "request");
    }
    if (skipAnalytics.has(req.raw) || isInternalPrefresh(req) || isInternalL0Warmup(req)) return;
    for (const m of serverModules()) {
      try {
        m.on?.requestAnswered?.(req, reply, path);
      } catch (error) {
        req.log.warn({ err: error, module: m.name }, "requestAnswered hook failed");
      }
    }
  });

  // Central redirect table (shared across API and embedded Web SSR).
  app.addHook("onRequest", async (req, reply) => {
    const raw = req.raw.url ?? "/";
    const qi = raw.indexOf("?");
    const pathname = qi >= 0 ? raw.slice(0, qi) : raw;
    const search = qi >= 0 ? raw.slice(qi) : "";
    if (oauthProbes.has(pathname)) {
      return reply.code(404).header("Cache-Control", "public, max-age=3600").type("application/json").send('{"error":"not_found"}');
    }
    const decision = resolveRedirect(pathname, search);
    if (decision) {
      if (!isApiOwned(pathname)) skipAnalytics.add(req.raw);
      for (const [k, v] of Object.entries(decision.headers)) reply.header(k, v);
      if (pathname.endsWith(".data")) reply.header("X-Robots-Tag", "noindex");
      if (decision.location) return reply.code(decision.status).header("Location", decision.location).send();
      return reply.code(decision.status).type("text/plain; charset=utf-8").send(decision.status === 410 ? "Gone" : "Not found");
    }
  });

  let listening = !options.originCache || (options.originCache !== true && options.originCache.listenDb === false);
  let probe: Promise<boolean> | undefined;
  let probeUntil = 0;
  app.get("/api/readyz", async (_req, reply) => {
    if (!probe || Date.now() >= probeUntil) {
      probeUntil = Date.now() + 5_000;
      probe = sql`SELECT 1`.then(() => true, () => false);
    }
    const ok = await probe && listening;
    return reply.header("Cache-Control", "no-store").code(ok ? 200 : 503).send({ ok, listening });
  });

  app.get("/api/healthz", async (_req, reply) => reply.header("Cache-Control", "no-store").send({ ok: true }));

  app.get("/api/health", async (_req, reply) => {
    const started = performance.now();
    await sql`SELECT 1`;
    return reply.header("Cache-Control", "no-store").send({ ok: true, db: "ok", ms: Math.round(performance.now() - started), release: process.env.AIHOT_RELEASE ?? "dev" });
  });

  app.post<{ Body: { items?: unknown } }>(BOT_READS_PATH, {
    onRequest: async (req, reply) => {
      reply.header("Cache-Control", "no-store");
      if (!internal(req)) return reply.code(404).send();
    },
  }, async (req, reply) => {
    const items = req.body?.items;
    if (!Array.isArray(items) || items.length > 500 || !items.every(validBotRead)) return reply.code(400).send();
    const answered = serverModules().flatMap((m) => m.on?.requestAnswered ? [m.on.requestAnswered] : []);
    const result = { statusCode: 200 } as FastifyReply;
    for (const item of items) {
      const read = {
        method: "GET", socket: { remoteAddress: "127.0.0.1" },
        headers: { "user-agent": "node", "x-aihot-ssr": "1", ...item.headers, "x-aihot-ssr-status": String(item.status) },
      } as unknown as FastifyRequest;
      for (const hook of answered) hook(read, result, "/api/site/meta", item.count);
    }
    return reply.code(204).send();
  });

  registerSite(app);
  registerOg(app);
  registerAdminAuth(app);
  if (ADMIN) registerAdmin(app);
  registerIngest(app);
  registerV1(app);
  registerAgent(app);
  registerMedia(app);
  registerFeeds(app);
  registerStatic(app);
  registerMcp(app);
  for (const m of serverModules()) m.http?.(app);
  registerV1Fallbacks(app);
  const cacheOpts = options.originCache ? (options.originCache === true ? {} : options.originCache) : null;
  const waitsForDbListen = Boolean(cacheOpts && cacheOpts.listenDb !== false);
  const l0 = options.l0Snapshots
    ? attachL0Snapshots(app, {
      ...(waitsForDbListen ? { initialDbAvailable: false, warmup: false } : {}),
      ...(options.l0Snapshots === true ? {} : options.l0Snapshots),
    })
    : null;
  if (cacheOpts) {
    const streams = new Set<FastifyReply["raw"]>();
    const broadcast = (event: string, data = "") => {
      for (const stream of streams) {
        if (!stream.write('event: ' + event + '\ndata: ' + data + '\n\n')) stream.destroy();
      }
    };
    const heartbeat = setInterval(() => {
      for (const stream of streams) if (!stream.write(": heartbeat\n\n")) stream.destroy();
    }, 15_000).unref();
    app.addHook("preClose", async () => {
      clearInterval(heartbeat);
      for (const stream of streams) stream.end();
    });
    app.get("/api/internal/cache-events", { exposeHeadRoute: false }, async (req, reply) => {
      if (!internal(req)) return reply.code(404).send();
      reply.hijack();
      const stream = reply.raw;
      stream.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-store" });
      streams.add(stream);
      stream.once("close", () => streams.delete(stream));
      stream.write("event: " + (listening ? "ready" : "paused") + "\ndata: \n\n");
    });
    const origin = attachOriginCache(app, {
      ...cacheOpts,
      onSnapshot: scope => {
        cacheOpts.onSnapshot?.(scope);
        broadcast("snapshot", scope);
      },
      onInvalidate: (scope) => {
        broadcast("invalidate", scope);
        cacheOpts.onInvalidate?.(scope);
        l0?.invalidate(scope);
      },
      onActiveChange: (activeNow, reconnected) => {
        listening = activeNow;
        broadcast(activeNow ? "ready" : "paused");
        cacheOpts.onActiveChange?.(activeNow, reconnected);
        l0?.setDbAvailable(activeNow, activeNow && (reconnected || waitsForDbListen));
      },
    });
    const loop = monitorEventLoopDelay({ resolution: 20 });
    loop.enable();
    app.addHook("onClose", async () => { loop.disable(); });
    let sampling: Promise<number> | undefined;
    app.get("/api/internal/metrics", async (req, reply) => {
      reply.header("Cache-Control", "no-store");
      if (!internal(req)) return reply.code(404).send();
      const start = performance.now();
      sampling ??= sql.reserve().then(session => {
        session.release();
        return performance.now() - start;
      }).finally(() => { sampling = undefined; });
      return { ...origin.metrics(), listening, pg_checkout_ms: await sampling, loop_p95_ms: loop.percentile(95) / 1e6 };
    });
  }

  app.setNotFoundHandler((req, reply) => {
    if ((req.raw.url ?? "").startsWith("/api/")) {
      return sendProblem(req, reply, { status: 404, code: "not_found", detail: "No such endpoint." });
    }
    return reply.code(404).type("text/plain; charset=utf-8").header("Cache-Control", "public, max-age=60").send("Not found");
  });

  app.setErrorHandler((error, req, reply) => {
    const status = (error as { statusCode?: number }).statusCode ?? 500;
    if (status === 400 || status === 413 || status === 415) {
      // A malformed or oversized request is the client's: one line, no stack trace in the error log.
      req.log.info({ status, code: (error as { code?: string }).code }, "request refused");
      return sendProblem(req, reply, { status: status === 400 ? 400 : status, code: "invalid_request", detail: "The request could not be processed." });
    }
    const path = (req.raw.url ?? "").split("?")[0] ?? "/";
    const ms = Math.round(reply.elapsedTime);
    const logged = logError(error);
    const sig = errorSignature({ scope: "api", type: logged.type, message: logged.message, top: logged.top });
    logs.failures.add(req.raw);
    req.log.error({ route: req.routeOptions.url, status: 503, ms, sig, err: error }, "unhandled");
    notifyServerError({
      source: "api",
      phase: "request",
      msg: "unhandled",
      error,
      reqId: req.id,
      method: req.method,
      path,
      route: req.routeOptions.url,
      status: 503,
      ms,
      ua: String(req.headers["user-agent"] ?? ""),
    });
    return sendProblem(req, reply, { status: 503, code: "temporarily_unavailable", detail: "Temporarily unavailable.", retryAfter: 30 });
  });

  return app;
}
