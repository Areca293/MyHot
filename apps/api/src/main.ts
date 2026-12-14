import cluster from "node:cluster";
import { detectReaderReadyIndex } from "@aihot/backend/publication/reader-copy";
import { assertProductionSecrets, config } from "@aihot/backend/config";
import { stopBoss } from "@aihot/backend/jobs/queue";
import { closeDb, setDbSessionTimeouts } from "@aihot/backend/db";
import { logError } from "@aihot/backend/lib/log-error";
import { installModules, stopModules } from "@aihot/backend/modules";
import { SERVER_MODULES } from "@aihot/site/modules/server";
import { ADMIN, DEPLOYMENT } from "@aihot/site";
import { startHeartbeat } from "@aihot/backend/operations/heartbeat";
import { startWorkerWatchdog } from "@aihot/backend/operations/watch";
import { closeSearchIndex } from "@aihot/backend/publication/search-index";
import { buildApp } from "./app.ts";

// Bound request queries and abandoned transactions so a slow query cannot wedge the API pool.
setDbSessionTimeouts({ statementTimeoutMs: 5_000, idleInTransactionTimeoutMs: 60_000 });
installModules(SERVER_MODULES);
assertProductionSecrets([
  ["auth", "SESSION_SECRET"],
  ["auth", "IMG_PROXY_SIGN_SECRET"],
  ...DEPLOYMENT.requiredSecrets,
]);

// A site with admin pages needs a usable password.
if (config.environmentName === "production" && ADMIN && !(config.adminPassword && config.adminPassword.length >= 12)) {
  throw new Error("Refusing to start in production: set ADMIN_PASSWORD (at least 12 characters)");
}

const app = await buildApp({ originCache: true, l0Snapshots: cluster.worker ? { slot: `slot-${config.apiPort}-${cluster.worker.id}` } : true });
const address = await app.listen({ port: config.apiPort, host: process.env.API_HOST || "127.0.0.1" });
// An ephemeral local server learns its canonical origin only after the listener owns the port.
if (process.env.SITE_URL) {
  const site = new URL(process.env.SITE_URL);
  if (site.port === "0") {
    site.port = new URL(address).port;
    process.env.SITE_URL = site.origin;
  }
}
void detectReaderReadyIndex().catch(error => {
  console.warn(JSON.stringify({ level: "warn", msg: "reader index check failed", err: logError(error) }));
});
const heartbeat = startHeartbeat(`api:${config.apiPort}`);
const watchdog = !cluster.worker || cluster.worker.id === 1 ? startWorkerWatchdog() : undefined;

process.on("unhandledRejection", (reason) => {
  console.error(JSON.stringify({ level: "error", msg: "unhandled rejection", err: logError(reason) }));
});

let stopping = false;
const shutdown = async () => {
  if (stopping) return;
  stopping = true;
  setTimeout(() => process.exit(1), 10_000).unref();
  clearInterval(heartbeat);
  clearInterval(watchdog);
  app.server.closeIdleConnections();
  await app.close();
  await stopModules();
  await stopBoss();
  closeSearchIndex();
  await closeDb();
  process.exit(0);
};
process.on("SIGTERM", shutdown);
process.on("SIGINT", shutdown);
