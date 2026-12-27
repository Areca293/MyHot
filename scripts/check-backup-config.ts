import { existsSync } from "node:fs";
import { parseArgs } from "node:util";

if (existsSync(".env")) process.loadEnvFile();
const { values } = parseArgs({ options: { "check-db": { type: "boolean" }, "probe-store": { type: "boolean" } } });

async function main() {
  const { backupStore, lastBackupStatus, probeStore } = await import("@aihot/backend/operations/backup");
  const missing = ["SECRET_ID", "SECRET_KEY", "BUCKET", "REGION", "DOMAIN"].filter(key => !process.env[`DB_BACKUP_STORE_${key}`]?.trim());
  const store = backupStore();
  if (!store || missing.length) throw new Error(`请填写 DB_BACKUP_STORE_${missing.join(", DB_BACKUP_STORE_")}。R2 使用 REGION=auto 和含桶名的 DOMAIN`);
  const url = new URL(store.endpoint);
  const r2 = url.hostname.endsWith(".r2.cloudflarestorage.com");
  if (url.username || url.password || url.search || url.hash || url.protocol !== "https:" || !/^[a-z0-9.-]+$/i.test(url.hostname)) {
    throw new Error("DOMAIN 应为桶地址，不含凭据或查询串");
  }
  if (r2 && (store.region !== "auto" || !(url.pathname === "/" + store.bucket ||
    (url.pathname === "/" && url.hostname.startsWith(store.bucket + "."))))) {
    throw new Error("R2 需 REGION=auto，DOMAIN=<账户>.r2.cloudflarestorage.com/<桶名>");
  }
  console.log(r2 ? "R2 https://***.r2.cloudflarestorage.com/*** region=auto" : "S3 https://***/*** 配置完整");
  if (values["probe-store"]) {
    await probeStore(store).catch(() => { throw new Error("对象探测失败，请核对读写删除权限及 daily/probe- 前缀残留"); });
    console.log("PASS 上传、读回和删除");
  }
  if (values["check-db"]) {
    const { sql, closeDb } = await import("@aihot/backend/db");
    try {
      const last = await lastBackupStatus();
      const runs = await sql`SELECT started_at, finished_at, status FROM job_runs WHERE job='ops.backup' ORDER BY started_at DESC LIMIT 5`;
      const [recent] = await sql`SELECT EXISTS(SELECT 1 FROM job_runs WHERE job='ops.backup' AND status='ok'
        AND finished_at BETWEEN now() - interval '26 hours' AND now()) AS ok`;
      const age = last?.uploaded ? Date.now() - Date.parse(last.at) : Infinity;
      console.log({ uploaded: last?.uploaded === true, lastAt: last?.at, runs: [...runs] });
      if (!recent.ok && !(age >= 0 && age <= 26 * 3600_000)) throw new Error("26 小时内未发现成功上传");
      console.log("PASS 最近 26 小时内已上传");
    } finally { await closeDb(); }
  }
}

main().catch(error => {
  console.error(error instanceof Error && /^(请填写|DOMAIN |R2 |对象探测|26 小时)/.test(error.message) ? error.message : "检查失败，请核对配置和数据库连接");
  process.exitCode = 1;
});
