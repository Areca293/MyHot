// Worker process: queues and schedules for collection, processing, events, reports and ops, and the site's
// modules (site/modules/server.ts).
import { detectReaderReadyIndex } from "@aihot/backend/publication/reader-copy";
import { assertProductionSecrets, collectionEnabled } from "@aihot/backend/config";
import { setHotImageCacheLimit } from "@aihot/backend/media/images";
import { setOriginConcurrencyLimit } from "@aihot/backend/lib/http-fetch";
import { dispatchLocalCacheInvalidation, listenPublicCache } from "@aihot/backend/lib/cache-notify";
import { closeDb, setDbSessionTimeouts } from "@aihot/backend/db";
import { getBoss, stopBoss, workModuleQueues, STOP_TIMEOUT_MS } from "@aihot/backend/jobs/queue";
import { stopScheduler } from "@aihot/backend/jobs/scheduler";
import { installModules, startModules, stopModules } from "@aihot/backend/modules";
import { SERVER_MODULES } from "@aihot/site/modules/server";
import { registerContentJobs } from "@aihot/backend/jobs/content";
import { registerSourceJobs } from "@aihot/backend/jobs/sources";
import { flushSkippedOkCounts } from "@aihot/backend/sources/collect";
import { registerEventJobs } from "@aihot/backend/jobs/events";
import { registerMediaJobs } from "@aihot/backend/jobs/media";
import { registerPublicationJobs } from "@aihot/backend/jobs/publication";
import { logError } from "@aihot/backend/lib/log-error";
import { startSearchIndexMaintainer } from "@aihot/backend/publication/search-index";
import { registerSchedules } from "./schedules.ts";
import { startHeartbeat } from "@aihot/backend/operations/heartbeat";
import { closeInterruptedRuns } from "@aihot/backend/jobs/runs";
import { checkOpenRouterPrice } from "@aihot/backend/providers/openrouter";
import { openRouterConfigured, openRouterKey } from "@aihot/backend/providers/openrouter-policy";
import { prepareFortytwoPrice } from "@aihot/backend/providers/fortytwo";
import { fortytwoAccount, fortytwoBlockReason, fortytwoEnabled, fortytwoKey } from "@aihot/backend/providers/fortytwo-policy";
import { validateProviderConfig } from "@aihot/backend/providers/config-validation";
import { syncEnvBudgets } from "@aihot/backend/providers/budgets";

setDbSessionTimeouts({ statementTimeoutMs: 120_000, idleInTransactionTimeoutMs: 60_000 });
setHotImageCacheLimit(0);
setOriginConcurrencyLimit(4);
installModules(SERVER_MODULES);
assertProductionSecrets([["auth", "IMG_PROXY_SIGN_SECRET"]]);

for (const issue of validateProviderConfig()) {
  const log = issue.severity === "error" ? console.error : console.warn;
  log(JSON.stringify({ level: issue.severity === "error" ? "error" : "warn", svc: "worker", event: "ai.config_issue", ...issue }));
}

if (openRouterConfigured() && openRouterKey()) {
  try { await checkOpenRouterPrice(); }
  catch { console.warn(JSON.stringify({ level: "warn", event: "ai.openrouter_price_unverified" })); }
}
if (fortytwoEnabled() && !fortytwoBlockReason() && fortytwoAccount() && fortytwoKey()) {
  try { await prepareFortytwoPrice(fortytwoAccount()!, fortytwoKey()!); }
  catch (error) {
    console.warn(JSON.stringify({
      level: "warn", svc: "worker", event: "ai.fortytwo_price_unverified",
      reason: error instanceof Error ? error.message : String(error),
    }));
  }
}

await syncEnvBudgets();
await closeInterruptedRuns();
const boss = await getBoss({ supervise: true });
const clearLocalCaches = () => dispatchLocalCacheInvalidation("all");
const stopCacheListener = await listenPublicCache(dispatchLocalCacheInvalidation, { onConnect: clearLocalCaches, onDisconnect: clearLocalCaches });
await registerContentJobs(boss);
if (collectionEnabled()) await registerSourceJobs(boss);
await registerEventJobs(boss);
await registerMediaJobs(boss);
await registerPublicationJobs(boss);
await workModuleQueues(boss);
await registerSchedules(boss);
void detectReaderReadyIndex().catch(error => {
  console.warn(JSON.stringify({ level: "warn", msg: "reader index check failed", err: logError(error) }));
});
const heartbeat = startHeartbeat("worker");
await startModules();
const release = process.env.AIHOT_RELEASE ?? "dev";
const stopSearchIndex = startSearchIndexMaintainer((err) => {
  console.error(JSON.stringify({ level: "error", svc: "worker", release, msg: "search index refresh failed", err: logError(err) }));
});
console.log(JSON.stringify({ level: "info", svc: "worker", release, msg: "worker started", pid: process.pid }));

process.on("unhandledRejection", error => {
  console.error(JSON.stringify({ level: "error", svc: "worker", release, msg: "unhandled rejection", err: logError(error) }));
  void shutdown(1);
});

let stopping = false;
const shutdown = async (code = 0) => {
  if (stopping) return;
  stopping = true;
  const started = performance.now();
  console.log(JSON.stringify({ level: "info", svc: "worker", release, msg: "worker stopping" }));
  clearInterval(heartbeat);
  const deadline = setTimeout(() => process.exit(1), STOP_TIMEOUT_MS + 35_000).unref();
  const failed = (error: unknown) => {
    code = 1;
    console.error(JSON.stringify({ level: "error", svc: "worker", release, msg: "shutdown failed", err: logError(error) }));
  };
  try {
    const searchIndexStopped = stopSearchIndex().catch(failed);
    await Promise.all([stopScheduler().catch(failed), stopBoss().catch(failed)]);
    await flushSkippedOkCounts().catch(failed);
    await stopCacheListener().catch(failed);
    await searchIndexStopped;
    await stopModules().catch(failed);
  } catch (error) {
    failed(error);
  } finally {
    const closing = performance.now();
    await closeDb().catch(failed);
    clearTimeout(deadline);
    console.log(JSON.stringify({ level: "info", svc: "worker", release, msg: "worker stopped", elapsedMs: Math.round(performance.now() - started),
      databaseCloseMs: Math.round(performance.now() - closing) }));
    process.exit(code);
  }
};
process.on("SIGTERM", () => void shutdown());
process.on("SIGINT", () => void shutdown());
