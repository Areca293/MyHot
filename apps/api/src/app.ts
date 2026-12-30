import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { timingSafeEqual } from "node:crypto";
import { monitorEventLoopDelay } from "node:perf_hooks";
import { config } from "@aihot/backend/config";
import { sql } from "@aihot/backend/db";
import { serverModules } from "@aihot/backend/modules";
import { ADMIN } from "@aihot/site";
import { registerSite } from "./routes/site.ts";
import { registerFeedback } from "./routes/feedback.ts";
import { registerOg } from "./routes/og.ts";
import { registerAdminAuth } from "./routes/admin-auth.ts";
import { registerAdmin } from "./routes/admin.ts";
import { registerIngest } from "./routes/ingest.ts";
import { registerV1, registerV1Fallbacks } from "./routes/v1.ts";
import { registerAgent } from "./routes/agent.ts";
import { registerMedia } from "./routes/media.ts";
import { registerFeeds } from "./routes/feeds.ts";
import { registerStatic } from "./routes/static.ts";
import { registerMcp } from "./routes/mcp.ts";
import { attachL0Snapshots, isInternalL0Warmup, type L0SnapshotsOptions } from "./http/l0-snapshots.ts";
import { attachOriginCache, isInternalPrefresh, isLoopbackDirect, type OriginCacheOptions } from "./http/origin-cache.ts";
import { createHttpServer, registerFallback } from "./http/server.ts";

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

export async function buildApp(options: { originCache?: boolean | OriginCacheOptions; l0Snapshots?: boolean | L0SnapshotsOptions } = {}): Promise<FastifyInstance> {
  const { app } = createHttpServer("api", req => isInternalPrefresh(req) || isInternalL0Warmup(req));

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
  registerFeedback(app);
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

  registerFallback(app);
  return app;
}
