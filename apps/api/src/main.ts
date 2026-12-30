import cluster from "node:cluster";
import { detectReaderReadyIndex } from "@aihot/backend/publication/reader-copy";
import { config } from "@aihot/backend/config";
import { stopBoss } from "@aihot/backend/jobs/queue";
import { logError } from "@aihot/backend/lib/log-error";
import { stopModules } from "@aihot/backend/modules";
import { ADMIN } from "@aihot/site";
import { startHeartbeat } from "@aihot/backend/operations/heartbeat";
import { startWorkerWatchdog } from "@aihot/backend/operations/watch";
import { closeSearchIndex } from "@aihot/backend/publication/search-index";
import { buildApp } from "./app.ts";
import { handleHttpShutdown, prepareHttpProcess } from "./http/lifecycle.ts";

// Bound request queries and abandoned transactions so a slow query cannot wedge the API pool.
const listener = prepareHttpProcess({ statementTimeoutMs: 5_000, idleInTransactionTimeoutMs: 60_000 });

// A site with admin pages needs a usable password.
if (config.environmentName === "production" && ADMIN && !(config.adminPassword && config.adminPassword.length >= 12)) {
  throw new Error("Refusing to start in production: set ADMIN_PASSWORD (at least 12 characters)");
}

const app = await buildApp({ originCache: true, l0Snapshots: cluster.worker ? { slot: `slot-${listener.port}-${cluster.worker.id}` } : true });
const address = await app.listen(listener);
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
const stopHeartbeat = startHeartbeat(`api:${listener.port}`);
const watchdog = !cluster.worker || cluster.worker.id === 1 ? startWorkerWatchdog() : undefined;

handleHttpShutdown(async () => {
  clearInterval(watchdog);
  app.server.closeIdleConnections();
  await app.close();
  await stopHeartbeat();
  await stopModules();
  await stopBoss();
  closeSearchIndex();
});
