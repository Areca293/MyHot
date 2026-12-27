import { randomUUID } from "node:crypto";
import { errorSignature, logError } from "@aihot/backend/lib/log-error";
import type { ServerErrorEvent, ServerModule } from "@aihot/backend/modules";

function destination(dsn: string) {
  const url = new URL(dsn);
  const match = /^(.*)\/(\d+)\/?$/.exec(url.pathname);
  const local = url.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  if (!match || !/^[a-zA-Z0-9_-]+$/.test(url.username) || url.password || url.search || url.hash ||
    (url.protocol !== "https:" && !local)) throw new Error("Invalid Sentry DSN");
  return { url: `${url.origin}${match[1]}/api/${match[2]}/envelope/`, key: url.username };
}

const warn = () => console.warn(JSON.stringify({ level: "warn", msg: "Sentry delivery failed" }));

export function tracker(env: NodeJS.ProcessEnv, timeout = 1500) {
  const target = env.SENTRY_DSN ? destination(env.SENTRY_DSN) : null;
  const rate = Number(env.SENTRY_SAMPLE_RATE || "1");
  if (target && !(rate >= 0 && rate <= 1)) throw new Error("Invalid Sentry sample rate");
  const windows = new Map<string, { until: number; skipped: number }>();
  const pending = new Set<Promise<boolean>>();

  async function capture(event: ServerErrorEvent, test = false) {
    if (!target || (!test && Math.random() >= rate)) return false;
    const logged = logError(event.error);
    const sig = errorSignature({ scope: event.source, type: logged.type, message: logged.message, top: logged.top });
    const now = Date.now();
    const previous = windows.get(sig);
    if (!test && previous && previous.until > now) {
      previous.skipped++;
      return false;
    }
    if (pending.size >= 8) return false;
    windows.delete(sig);
    windows.set(sig, { until: now + 15 * 60_000, skipped: 0 });
    if (windows.size > 1024) windows.delete(windows.keys().next().value!);

    // Hash the diagnostic locally. Never serialize the error, arbitrary message, request or raw stack.
    const tags: Record<string, string> = { source: event.source, phase: event.phase, error_signature: sig };
    const route = event.route?.split(/[?#]/)[0];
    if (route && /^\/[a-zA-Z0-9._/:*-]{0,150}$/.test(route)) tags.route = route;
    if (event.job && /^[\w.-]{1,100}$/.test(event.job)) tags.job = event.job;
    if (event.reqId && /^[\w.-]{8,64}$/.test(event.reqId)) tags.reqId = event.reqId;
    if (event.status) tags.status = String(event.status);
    const event_id = randomUUID().replaceAll("-", "");
    const location = logged.top && /^(apps|modules|packages|site|industry|scripts)\/[\w./-]+:\d+:\d+$/.test(logged.top) ? logged.top : undefined;
    const payload = {
      event_id, timestamp: now / 1000, platform: "node", level: "error", release: env.AIHOT_RELEASE || "dev",
      environment: env.AIHOT_ENVIRONMENT || env.NODE_ENV || "development", fingerprint: [sig], tags,
      message: test ? "[TEST] MyHOT error tracking" : `${event.source} ${event.phase} failed (${sig})`,
      extra: { location, suppressed_previous_window: previous?.skipped ?? 0 },
    };
    const body = [{ event_id, sent_at: new Date().toISOString() }, { type: "event" }, payload].map(v => JSON.stringify(v)).join("\n") + "\n";
    const res = await fetch(target.url, {
      method: "POST", redirect: "error", signal: AbortSignal.timeout(timeout), body,
      headers: { "content-type": "application/x-sentry-envelope", "x-sentry-auth": `Sentry sentry_version=7, sentry_key=${target.key}` },
    });
    await res.body?.cancel();
    if (!res.ok) throw new Error("Sentry rejected envelope");
    return true;
  }
  function report(event: ServerErrorEvent) {
    if (!target) return;
    const delivery = capture(event).catch(() => { warn(); return false; });
    pending.add(delivery);
    void delivery.finally(() => pending.delete(delivery));
  }
  const module: ServerModule = { name: "error-tracking", on: { serverError: report }, stop: async () => { await Promise.allSettled(pending); } };
  return { module, capture };
}

function configure(): ServerModule {
  try { return tracker(process.env).module; }
  catch { warn(); return { name: "error-tracking" }; }
}
export const errorTracking = configure();
