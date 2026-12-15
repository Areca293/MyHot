import { useAdminT } from "../../features/admin/locale";
import { L, type Text } from "../../lib/i18n";
import { useState } from "react";
import { SITE } from "@aihot/site";
import { useFetcher } from "react-router";
import { useEffect } from "react";
import type { Route } from "./+types/runs";
import type { AdminDeliveryIssue, AdminReceiptIssue, AdminRuns, AdminTwitter } from "@aihot/contracts/admin";
import { adminGet } from "../../lib/admin.server";
import { useAdminAction } from "../../features/admin/action";
import { useAdminTime, duration, useAdminFormats } from "../../features/admin/format";
import { AdminPage, Badge, Button, Card, DataTable, Dot, Empty, Field, Json, ReasonDialog, Select, Stat, Time } from "../../features/admin/ui";
import { Link } from "../../lib/link";


export async function loader({ request }: Route.LoaderArgs) {
  return adminGet<AdminRuns>(request, "/api/admin/runs");
}

export const meta: Route.MetaFunction = () => [{ title: `Runs · ${SITE.name} Admin` }];

const STATE_LABEL: Record<string, Text> = { created: L("排队", "Queued"), retry: L("等待重试", "Waiting to retry"), active: L("执行中", "Running") };

export default function RunsAdmin({ loaderData }: Route.ComponentProps) {
  const { ago, num } = useAdminFormats();
  const tr = useAdminT();
  const stamp = useAdminTime();
  const refresh = useFetcher<typeof loader>();
  const r = refresh.data ?? loaderData;
  const { run, pending } = useAdminAction();
  const [receipt, setReceipt] = useState<AdminReceiptIssue | null>(null);
  const [billed, setBilled] = useState("false");
  const [delivery, setDelivery] = useState<AdminDeliveryIssue | null>(null);
  const [outcome, setOutcome] = useState<"sent" | "drop" | "resend">("sent");
  // Failure group to put back into processing ("" = every failure of the last 30 days).
  const [requeue, setRequeue] = useState<string | null>(null);

  // Live view: refresh every 20 s while visible.
  useEffect(() => {
    const t = setInterval(() => document.visibilityState === "visible" && refresh.state === "idle" && refresh.load("/admin/runs"), 20_000);
    return () => clearInterval(t);
  }, [refresh]);

  const backlog = new Map<string, Record<string, { n: number; oldest: string }>>();
  for (const q of r.queues) backlog.set(q.name, { ...(backlog.get(q.name) ?? {}), [q.state]: { n: q.n, oldest: q.oldest } });
  const queued = r.queues.filter((q) => q.state !== "active").reduce((a, q) => a + q.n, 0);
  const worker = r.processes.find((p) => p.role === "worker");
  const failing = r.jobs.filter((j) => j.status === "failed");

  return (
    <AdminPage title={tr("运行", "Runs")} subtitle={<>{tr("任务、队列、信源延迟与需要人工核对的回执和投递。每 20 秒自动刷新 · 最近检查", "Jobs, queues, source delays and receipts or deliveries that need a review. Refreshes every 20 seconds · Last checked")} {stamp(r.checkedAt)}</>}>
      <div className="mb-5 grid grid-cols-2 gap-3 lg:grid-cols-5">
        <Stat
          label="worker"
          value={<span className="inline-flex items-center gap-2 text-ui-heading-sm"><Dot tone={worker?.alive ? "ok" : "bad"} />{worker ? (worker.alive ? tr("运行中", "Running") : tr("心跳中断", "Heartbeat interrupted")) : tr("无心跳", "No heartbeat")}</span>}
          hint={worker ? tr(`${worker.host} · 心跳 ${ago(worker.at)}`, `${worker.host} · Heartbeat ${ago(worker.at)}`) : tr("worker 未上报心跳", "No heartbeat from worker")}
        />
        <Stat label={tr("队列积压", "Queue backlog")} value={num(queued)} tone={queued > 500 ? "warn" : undefined} hint={tr("排队与等待重试", "Queued and waiting for retry")} />
        <Stat label={tr("失败的定时任务", "Failed scheduled jobs")} value={num(failing.length)} tone={failing.length ? "bad" : "ok"} hint={tr("最近一次运行失败", "Most recent run failed")} />
        <Stat label={tr("回执结果未知", "Unknown receipt outcomes")} value={num(r.receipts.issues.filter((x) => x.status === "unknown").length)} tone={r.receipts.issues.some((x) => x.status === "unknown") ? "bad" : "ok"} hint={tr(`7 天 ${num(Object.values(r.receipts.counts).reduce((a, b) => a + b, 0))} 次付费请求`, `${num(Object.values(r.receipts.counts).reduce((a, b) => a + b, 0))} paid calls in 7 days`)} />
        <Stat label={tr("投递待核实", "Deliveries to verify")} value={num(r.deliveries.filter((d) => d.status === "unknown").length)} tone={r.deliveries.some((d) => d.status === "unknown") ? "bad" : "ok"} />
      </div>

      {r.twitter && (r.twitter.enabled || r.twitter.router || r.twitter.snapshot) && <TwitterStatus status={r.twitter} />}

      {r.grouping.waiting > 0 && (
        <Card className="mb-5" title={tr("等待去重确认的精选", "Top picks awaiting duplicate checks")} right={<span>{num(r.grouping.waiting)} {tr("条等待 ·", " waiting ·")} {num(r.grouping.needsAttention)} {tr("条超过 10 分钟", " waiting over 10 minutes")}</span>} pad={false} scrollable>
          <p className="px-4 py-3 text-ui-label text-ink-3">{tr("这些新闻已达到精选条件，确认是否重复后才会进入精选。最多展示等待最久的 30 条。", "These items qualify for selection and are waiting for duplicate checks. The oldest 30 appear first.")}</p>
          <DataTable dense rows={r.grouping.items} rowKey={(item) => item.articleId} columns={[
            { key: "title", label: tr("新闻", "Item"), render: (item) => <Link className="text-accent" to={`/admin/content/${item.articleId}`}>{item.title}</Link> },
            { key: "since", label: tr("开始等待", "Queued since"), render: (item) => <Time at={item.since} /> },
            { key: "recovery", label: tr("下一步", "Next step"), render: (item) => <Badge tone={item.recovery === "manual" ? "bad" : "warn"}>{item.recovery === "manual" ? tr("需处理后恢复", "Needs review to resume") : item.recovery === "receipt" ? tr("等待付费结果自动恢复", "Resumes after the billing outcome") : tr("自动处理中", "Processing automatically")}</Badge> },
            { key: "error", label: tr("原因", "Reason"), render: (item) => <span className="line-clamp-2 text-ui-caption text-ink-3">{item.receiptId ? tr(`回执 #${item.receiptId} · `, `Receipt #${item.receiptId} · `) : ""}{item.error ?? tr("等待身份确认", "Waiting for identity check")}</span> },
          ]} />
        </Card>
      )}

      <div className="grid gap-5 xl:grid-cols-2">
        <Card title={tr("队列", "Queues")} pad={false} scrollable>
          <DataTable
            dense
            rows={[...backlog.entries()]}
            rowKey={([name]) => name}
            empty={tr("队列是空的", "Queues are empty")}
            columns={[
              { key: "n", label: tr("队列", "Queue"), render: ([name]) => <span className="font-mono text-ui-caption-lg">{name}</span> },
              ...(["created", "retry", "active"] as const).map((st) => ({
                key: st,
                label: tr(STATE_LABEL[st] ?? st),
                align: "right" as const,
                render: ([, v]: [string, Record<string, { n: number; oldest: string }>]) => (v[st] ? <span title={tr(`最早 ${stamp(v[st]!.oldest, true)}`, `Oldest ${stamp(v[st]!.oldest, true)}`)}>{num(v[st]!.n)}</span> : <span className="text-ink-4">0</span>),
              })),
              { key: "old", label: tr("最早排队", "First queued"), render: ([, v]) => <Time at={v.created?.oldest ?? v.retry?.oldest ?? null} /> },
            ]}
          />
        </Card>
        <Card title={tr("定时任务", "Scheduled jobs")} pad={false} scrollable>
          <DataTable
            dense
            rows={r.jobs}
            rowKey={(j) => j.job}
            columns={[
              { key: "j", label: tr("任务", "Job"), render: (j) => <span className="font-mono text-ui-caption-lg">{j.job}</span> },
              { key: "s", label: tr("上次", "Last run"), render: (j) => <Badge tone={j.status === "ok" ? "ok" : j.status === "failed" ? "bad" : "muted"} title={j.error ?? undefined}>{j.job === "reports.compose" && j.status === "skipped" && !j.error ? tr("等待资料", "Waiting for input") : j.status ?? tr("运行中", "Running")}</Badge> },
              { key: "at", label: tr("时间", "Time"), render: (j) => <Time at={j.started_at} /> },
              { key: "d", label: tr("耗时", "Duration"), align: "right", render: (j) => duration(j.started_at, j.finished_at) },
              { key: "f", label: tr("24h 失败", "24h failures"), align: "right", render: (j) => (j.failed_24h ? <span className="text-hot">{j.failed_24h}/{j.runs_24h}</span> : `0/${j.runs_24h}`) },
            ]}
          />
        </Card>
      </div>

      {r.failedJobs.length > 0 && (
        <Card className="mt-5" title={tr("24 小时内失败的队列任务", "Queue failures in the last 24 hours")} pad={false} scrollable>
          <DataTable
            dense
            rows={r.failedJobs}
            rowKey={(j) => j.name}
            columns={[
              { key: "n", label: tr("队列", "Queue"), render: (j) => <span className="font-mono text-ui-caption-lg">{j.name}</span> },
              { key: "c", label: tr("失败", "Failures"), align: "right", render: (j) => num(j.failed) },
              { key: "l", label: tr("最近", "Latest"), render: (j) => <Time at={j.last} /> },
              { key: "o", label: tr("最近错误", "Latest error"), render: (j) => <span className="line-clamp-2 font-mono text-ui-caption-md text-ink-3">{j.last_output}</span> },
            ]}
          />
        </Card>
      )}

      <div className="mt-5 grid gap-5 xl:grid-cols-2">
        <Card title={tr("需要核对的付费回执", "Paid receipts to reconcile")} right={<span>{Object.entries(r.receipts.counts).map(([k, v]) => `${k} ${v}`).join(" · ")}</span>} pad={false} scrollable>
          <DataTable
            dense
            rows={r.receipts.issues}
            rowKey={(x) => x.id}
            empty={tr("没有待处理的回执", "No receipts awaiting review")}
            columns={[
              { key: "id", label: tr("回执", "Receipt"), render: (x) => <span className="num">#{x.id}</span> },
              { key: "s", label: tr("状态", "Status"), render: (x) => <Badge tone={x.status === "unknown" ? "bad" : "warn"}>{x.status}</Badge> },
              { key: "w", label: tr("服务", "Service"), render: (x) => <span className="whitespace-nowrap">{x.service}{x.model ? ` · ${x.model}` : ""}</span> },
              { key: "p", label: tr("用途", "Purpose"), render: (x) => (x.subject && /^[\w-]{10,}$/.test(x.subject) && x.purpose.includes("analy") ? <Link className="text-accent" to={`/admin/content/${x.subject}`}>{x.purpose}</Link> : x.purpose) },
              { key: "e", label: tr("错误", "Error"), render: (x) => <span className="line-clamp-2 text-ui-caption text-ink-3" title={x.error ?? ""}>{x.error}</span> },
              { key: "a", label: "", render: (x) => (x.status === "unknown" ? <Button size="sm" onClick={() => setReceipt(x)}>{tr("核对", "Reconcile")}</Button> : null) },
            ]}
          />
        </Card>
        <Card title={tr("需要核实的投递", "Deliveries to verify")} pad={false} scrollable>
          <DataTable
            dense
            rows={r.deliveries}
            rowKey={(d) => d.id}
            empty={tr("没有待核实的投递", "No deliveries awaiting review")}
            columns={[
              { key: "t", label: tr("目标", "Destination"), render: (d) => d.target_key },
              { key: "s", label: tr("状态", "Status"), render: (d) => <Badge tone={d.status === "unknown" ? "bad" : "warn"}>{d.status}</Badge> },
              { key: "sub", label: tr("内容", "Item"), render: (d) => (d.subject_kind === "selected" ? <Link className="text-accent" to={`/admin/content/${d.subject_id}`}>{d.subject_id}</Link> : `${d.subject_kind} ${d.subject_id}`) },
              { key: "at", label: tr("时间", "Time"), render: (d) => <Time at={d.updated_at} /> },
              { key: "a", label: "", render: (d) => <Button size="sm" onClick={() => setDelivery(d)}>{tr("处理", "Resolve")}</Button> },
            ]}
          />
        </Card>
      </div>

      <div className="mt-5 grid gap-5 xl:grid-cols-2">
        <Card title={tr("延迟或失败的信源", "Delayed or failing sources")} right={<Link className="text-accent" to="/admin/sources?health=failing">{tr("全部失败信源", "All failing sources")}</Link>} pad={false} scrollable>
          <DataTable
            dense
            rows={r.lagging}
            rowKey={(s) => s.id}
            empty={tr("信源都按时采集", "Sources are on schedule")}
            columns={[
              { key: "n", label: tr("信源", "Source"), render: (s) => <Link className="text-ink hover:text-accent" to={`/admin/sources/${encodeURIComponent(s.id)}`}>{s.name}</Link> },
              { key: "h", label: tr("健康", "Health"), render: (s) => <Badge tone={s.health === "failing" ? "bad" : s.health === "degraded" ? "warn" : "muted"}>{s.health}</Badge> },
              { key: "ok", label: tr("上次成功", "Last success"), render: (s) => <Time at={s.last_ok_at} /> },
              { key: "nx", label: tr("应抓", "Next fetch"), render: (s) => <Time at={s.next_fetch_at} /> },
              { key: "e", label: tr("错误", "Error"), render: (s) => <span className="line-clamp-1 text-ui-caption text-ink-3" title={s.last_error ?? ""}>{s.last_error}</span> },
            ]}
          />
        </Card>
        <Card
          title={tr("处理失败（30 天，按错误归类）", "Processing failures by error (30 days)")}
          right={
            <span className="flex items-center gap-3">
              {r.retrying.count > 0 && <span>{tr("等待重试", "Waiting for retry")} {num(r.retrying.count)} {tr("条 · 下一次", " items · Next")} <Time at={r.retrying.next} /></span>}
              {r.errors.length > 0 && <Button size="sm" onClick={() => setRequeue("")}>{tr("全部重新处理", "Reprocess all")}</Button>}
            </span>
          }
          pad={false} scrollable
        >
          <DataTable
            dense
            rows={r.errors}
            rowKey={(e) => e.error}
            empty={tr("没有处理失败", "No processing failures")}
            columns={[
              { key: "e", label: tr("错误", "Error"), render: (e) => <span className="font-mono text-ui-caption-md text-ink-2">{e.error}</span> },
              { key: "n", label: tr("条数", "Count"), align: "right", render: (e) => num(e.n) },
              { key: "x", label: tr("示例", "Example"), render: (e) => <Link className="text-accent" to={`/admin/content/${e.example}`}>{tr("查看", "View")}</Link> },
              { key: "l", label: tr("最近", "Latest"), render: (e) => <Time at={e.last} /> },
              { key: "a", label: "", align: "right", render: (e) => <Button size="sm" onClick={() => setRequeue(e.error)}>{tr("重新处理", "Reprocess")}</Button> },
            ]}
          />
        </Card>
      </div>

      <div className="mt-5 grid gap-5 xl:grid-cols-2">
        <Card title={tr("任务时间线", "Job timeline")} pad={false} scrollable>
          <DataTable
            dense
            rows={r.timeline}
            rowKey={(t) => t.id}
            columns={[
              { key: "at", label: tr("开始", "Started"), render: (t) => <span className="num whitespace-nowrap">{stamp(t.started_at)}</span> },
              { key: "j", label: tr("任务", "Job"), render: (t) => <span className="font-mono text-ui-caption">{t.job}</span> },
              { key: "s", label: tr("结果", "Result"), render: (t) => <Badge tone={t.status === "ok" ? "ok" : t.status === "failed" ? "bad" : "muted"} title={t.error ?? undefined}>{t.status ?? tr("运行中", "Running")}</Badge> },
              { key: "d", label: tr("耗时", "Duration"), align: "right", render: (t) => duration(t.started_at, t.finished_at) },
            ]}
          />
        </Card>
        <Card title={tr("外部上报", "External submissions")} pad={false} scrollable>
          {r.ingest.length ? (
            <DataTable
              dense
              rows={r.ingest}
              rowKey={(e) => `${e.client}-${e.created_at}`}
              columns={[
                { key: "at", label: tr("时间", "Time"), render: (e) => <Time at={e.created_at} /> },
                { key: "c", label: tr("客户端", "Client"), render: (e) => e.client },
                { key: "k", label: tr("类型", "Type"), render: (e) => e.kind },
                { key: "s", label: tr("结果", "Result"), render: (e) => <Badge tone={e.status === "ok" ? "ok" : e.status === "error" ? "bad" : "muted"} title={e.error ?? undefined}>{e.status}</Badge> },
                { key: "x", label: tr("摘要", "Summary"), render: (e) => <Json value={e.summary} label={tr("摘要", "Summary")} /> },
              ]}
            />
          ) : (
            <Empty>{tr("还没有外部上报（采集脚本）", "No external submissions from collection scripts yet")}</Empty>
          )}
        </Card>
      </div>

      {r.processes.length > 0 && (
        <Card className="mt-5" title={tr("进程", "Processes")}>
          <ul className="grid gap-2 text-ui-label sm:grid-cols-2 lg:grid-cols-3">
            {r.processes.map((p) => (
              <li key={p.role} className="flex items-center gap-2">
                <Dot tone={p.alive ? "ok" : "bad"} />
                <span className="font-medium">{p.role}</span>
                <span className="text-ink-3">{p.host} · pid {p.pid} · {p.release} {tr("· 启动于", "· Started")} {stamp(p.startedAt)}</span>
              </li>
            ))}
          </ul>
        </Card>
      )}

      <ReasonDialog
        open={!!receipt}
        reasonMode="optional"
        title={tr(`核对回执 #${receipt?.id ?? ""}`, `Reconcile receipt #${receipt?.id ?? ""}`)}
        description={tr("核对供应商是否计费。暂时无法核对但已获准恢复时，选择计费未知。OpenRouter 回执须先完成账单核验。放行后会再次调用，可能重复计费。", "Check whether the operator charged the request. OpenRouter requires a billing review before release. If recovery is approved and billing cannot be verified, select Unknown. Releasing can result in another charge.")}
        confirmLabel={tr("记录并放行", "Record and release")}
        busy={pending === "release"}
        onClose={() => setReceipt(null)}
        onSubmit={async (note) => (await run("POST", `/api/admin/receipts/${receipt!.id}/release`, { billed: billed === "unknown" ? null : billed === "true", note }, { label: "release", success: tr("已放行", "Released") })) !== null}
      >
        <Field label={tr("供应商是否计费", "Operator charge")}>
          <Select value={billed} onChange={(e) => setBilled(e.target.value)}>
            <option value="false">{tr("未计费（请求没有被接受）", "Uncharged (request not accepted)")}</option>
            <option value="true">{tr("已计费（结果没有取回）", "Charged (result unavailable)")}</option>
            <option value="unknown">{tr("计费未知（已获准恢复）", "Unknown (recovery approved)")}</option>
          </Select>
        </Field>
      </ReasonDialog>
      <ReasonDialog
        open={requeue !== null}
        reasonMode="optional"
        title={requeue ? tr("重新处理这一类失败", "Reprocess failures in this group") : tr("重新处理全部失败", "Reprocess all failures")}
        description={tr("这些文章会重新进入处理队列（正文、判断、发布）。模型调用会重新计费；供应商拒绝的内容可能再次失败。", "These articles return to the processing queue for extraction, assessment and publishing. New model calls are billed and previous provider rejections may recur.")}
        confirmLabel={tr("重新处理", "Reprocess")}
        busy={pending === "requeue"}
        onClose={() => setRequeue(null)}
        onSubmit={async (reason) => (await run("POST", "/api/admin/processing/requeue", { group: requeue || null, reason }, { label: "requeue", success: tr("已重新排队", "Queued again") })) !== null}
      />
      <ReasonDialog
        open={!!delivery}
        reasonMode="optional"
        title={tr("处理投递", "Resolve delivery")}
        description={tr("先到对应飞书群确认有没有收到。确认没收到再重发；开发环境不会真的发出。", "Verify delivery in the Feishu group before resending. Development environments suppress outgoing deliveries.")}
        confirmLabel={tr("确认", "Confirm")}
        danger={outcome === "resend"}
        busy={pending === "delivery"}
        onClose={() => setDelivery(null)}
        onSubmit={async (note) => (await run("POST", `/api/admin/deliveries/${delivery!.id}/resolve`, { outcome, note }, { label: "delivery", success: tr("已处理", "Resolved") })) !== null}
      >
        <Field label={tr("结果", "Outcome")}>
          <Select value={outcome} onChange={(e) => setOutcome(e.target.value as typeof outcome)}>
            <option value="sent">{tr("群里已收到，标记为已送达", "Mark as delivered")}</option>
            <option value="drop">{tr("不再发送", "Cancel delivery")}</option>
            <option value="resend">{tr("群里没有，重新发送", "Resend")}</option>
          </Select>
        </Field>
      </ReasonDialog>
    </AdminPage>
  );
}


const TWITTER_PROVIDER_LABEL = { weir: "Weir", brightdata: "Bright Data" };
const TWITTER_STATUS_LABEL: Record<string, Text> = {
  ok: L("已采集", "Collected"), submitted: L("已提交", "Submitted"), pending: L("采集中", "Collecting"), "poll-deferred": L("暂停查询", "Polling paused"),
  unavailable: L("全部线路暂停", "All routes paused"), "target-reached": L("达到当日目标", "Daily target reached"), paging: L("继续翻页", "Continue paging"), capped: L("达到翻页上限", "Page limit reached"),
  "missing-key": L("缺少密钥", "Credentials missing"), disabled: L("已停用", "Disabled"), "data-permission-required": L("待确认使用权限", "Usage rights unverified"),
  "billing-protection-required": L("待确认账单保护", "Billing protection unverified"), "verified-posts-dataset-required": L("请配置已验证的帖子 Dataset", "Configure a verified posts dataset"),
  "invalid-base-url": L("无效服务地址", "Invalid service URL"), "rate-limit": L("限流", "Rate limited"), quota: L("额度限制", "Quota limit"), authentication: L("鉴权失败", "Authentication failed"),
  permission: L("权限不足", "Insufficient permissions"), configuration: L("配置错误", "Configuration error"), server: L("服务异常", "Service error"), timeout: L("超时", "Timed out"),
  "invalid-response": L("响应异常", "Unexpected response"), omitted: L("未参与路由", "Outside active routes"), "acknowledgement-unknown": L("提交结果待核对", "Submission awaiting review"),
  running: L("采集任务进行中", "Collection in progress"), waiting: L("等待提交", "Waiting to submit"), discovered: L("已发现帖子链接", "Post URLs found"),
};
const twitterTime = (time?: number | null) => time ? new Date(time).toISOString() : null;

function TwitterStatus({ status }: { status: AdminTwitter }) {
  const tr = useAdminT();
  const twitterLabel = (label: string) => tr(TWITTER_STATUS_LABEL[label] ?? label);
  const { router, snapshot, providers } = status;
  return (
    <Card title={tr("Twitter/X 采集", "X collection")} className="mb-5" pad={false} scrollable>
      <p className="px-4 py-3 text-ui-label text-ink-3">
        {!status.enabled ? tr("采集已停用", "Collection disabled") : router?.current ? TWITTER_PROVIDER_LABEL[router.current] : tr("无活跃线路", "No active route")}
        {router && <> · {twitterLabel(router.result)} · <Time at={router.last} /></>}
        {snapshot && <> · {twitterLabel(snapshot.status)}{snapshot.nextPoll && <> {tr("· 下次查询", "· Next poll")} <Time at={twitterTime(snapshot.nextPoll)} /></>}</>}
      </p>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2 border-t border-line px-4 py-2 text-ui-caption">
        {providers.filter(row => row.configuration !== "missing-key" && row.configuration !== "disabled").map(row => {
          const circuit = row.circuit && row.circuit.until > Date.now() ? row.circuit : null;
          return <span key={row.name}>{TWITTER_PROVIDER_LABEL[row.name]} · {row.configuration
            ? twitterLabel(row.configuration) : circuit ? twitterLabel(circuit.reason) : tr("可用", "Available")}</span>;
        })}
        <Link to="/admin/models#operators" className="text-accent hover:underline">{tr("查看额度与线路记录", "View quotas and route history")}</Link>
      </div>
    </Card>
  );
}
