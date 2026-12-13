// Compose entrypoint. The parent owns signals and leaves process restart policy to Docker.
import cluster from "node:cluster";

const role = process.argv[2];
if (role !== "api" && role !== "web") throw new Error("Expected api or web");
const count = Number((role === "api" ? process.env.API_WORKERS : process.env.WEB_WORKERS) || 1);
if (!Number.isInteger(count) || count < 1 || count > 16) throw new Error("Worker count must be 1–16");
cluster.setupPrimary({ exec: role === "api" ? "apps/api/src/main.ts" : "apps/web/server.ts", args: [] });
let stopping = false;
function shutdown() {
  if (stopping) return;
  stopping = true;
  for (const worker of Object.values(cluster.workers ?? {})) worker?.process.kill("SIGTERM");
}
process.on("SIGTERM", shutdown);
process.on("SIGINT", shutdown);
cluster.on("exit", (_worker, code) => {
  if (!stopping || code) process.exitCode = 1;
  shutdown();
});
for (let i = 0; i < count; i++) cluster.fork();
