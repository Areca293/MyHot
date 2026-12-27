import { collectionEnabled, modelCallsEnabled } from "@aihot/backend/config";
import { sql } from "@aihot/backend/db";
import type { Finding } from "@aihot/backend/lib/alerts";
import type { ServerModule } from "@aihot/backend/modules";
import { backupConfigured } from "@aihot/backend/operations/backup";

export async function workerFindings(now: number): Promise<Finding[]> {
  const schedules = ["reports.compose", "content.sweep"];
  const queues: string[] = [];
  if (collectionEnabled()) {
    schedules.push("sources.schedule");
    queues.push("sources.fetch");
  }
  if (modelCallsEnabled()) queues.push("content.prefilter", "content.analyze", "events.group");
  if (backupConfigured()) schedules.push("ops.backup");
  // Idle ticks may be suppressed. The scheduler always records failures and the first recovery.
  const failed = await sql<{ job: string; since: Date }[]>`
    SELECT job, min(started_at) AS since FROM unnest(${sql.array(schedules)}::text[]) AS names(job)
    CROSS JOIN LATERAL (
      SELECT started_at, status FROM job_runs WHERE job=names.job AND finished_at <= ${new Date(now)}
      AND finished_at >= ${new Date(now - 50 * 3600_000)}
      ORDER BY started_at DESC LIMIT 2
    ) AS runs GROUP BY job HAVING count(*)=2 AND bool_and(status='failed')`;
  const waiting = queues.length ? await sql<{ name: string; since: Date }[]>`
    SELECT name, min(start_after) AS since FROM pgboss.job
    WHERE state IN ('created','retry') AND name IN ${sql(queues)}
      AND start_after < ${new Date(now - 2 * 3600_000)} GROUP BY name` : [];
  return [
    ...failed.map(({ job, since }): Finding => ({
      key: `schedule.failed.${job}`, level: "now", since, title: `定时任务连续两次失败（${job}）`,
      action: "检查后台运行记录和 Worker 日志，确认下一次执行成功",
    })),
    ...waiting.map(({ name, since }): Finding => ({
      key: `queue.stalled.${name}`, level: "now", since, title: `关键任务已等待超过两小时（${name}）`,
      action: "核对 Worker 消费、配额和任务重试，保持队列数据",
    })),
  ];
}

export const workerAlerts: ServerModule = { name: "worker-alerts", alerts: workerFindings };
