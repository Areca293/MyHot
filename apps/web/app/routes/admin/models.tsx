import { useState } from "react";
import type { Route } from "./+types/models";
import type { AdminModels } from "@aihot/contracts/admin";
import { SITE } from "@aihot/site";
import { adminGet } from "../../lib/admin.server";
import { useAdminAction } from "../../features/admin/action";
import { useAdminTime, money, num, pct } from "../../features/admin/format";
import { AdminPage, Badge, Button, Card, DataTable, Empty, Field, FilterChips, ReasonDialog, Select } from "../../features/admin/ui";
import { Link } from "../../lib/link";



export async function loader({ request }: Route.LoaderArgs) {
  const days = new URL(request.url).searchParams.get("days") ?? "7";
  return adminGet<AdminModels>(request, `/api/admin/models?days=${encodeURIComponent(days)}`);
}

export const meta: Route.MetaFunction = () => [{ title: `模型与评测 · ${SITE.name} 后台` }];

const SOURCE_LABEL = { admin: "后台切换", env: "环境变量", default: "代码默认" } as const;

/** A cost the provider did not report and no price covers. */
function Unpriced() {
  return <span className="whitespace-nowrap text-ink-4" title="服务商没有返回费用，按 token 数和你的模型单价自己估算">未定价</span>;
}
const secs = (ms: number | null) => (ms == null ? "—" : ms >= 10_000 ? `${Math.round(ms / 1000)} s` : `${(ms / 1000).toFixed(1)} s`);

const CLOUDFLARE_STATUS: Record<string, string> = {
  disabled: "已关闭", "kill switch": "已紧急停止", "invalid account ID": "账户 ID 无效",
  "Workers Free unconfirmed": "待确认 Workers Free", "invalid Neuron caps": "Neurons 上限配置无效",
  "missing inference token": "缺少 Workers AI Token", "missing Billing Read token": "缺少 Billing Read Token",
  "Workers Free could not be verified against account subscriptions": "账户订阅核验失败，需人工检查",
  "provider returned unexpected inference cost": "供应商返回意外费用，需人工检查",
  "provider requested paid access": "供应商要求付费，需人工检查",
  "provider model or metering exceeded the request policy": "供应商模型或计量异常，需人工检查",
  "account daily free allocation exhausted": "账户免费额度已耗尽",
  "upstream rate limit": "供应商限流", "provider authentication or model unavailable": "鉴权失败或模型不可用",
};
const ATTEMPT_STATUS: Record<string, string> = { received: "成功", failed: "失败", unknown: "结果未知", pending: "进行中" };
type Usage = AdminModels["capabilities"][number]["usage"][number];

function CloudflareUsage({ usage }: { usage: NonNullable<AdminModels["cloudflare"]> }) {
  const stamp = useAdminTime();
  const reason = usage.billingStop ?? usage.block ?? usage.cooldown?.reason;
  const until = usage.cooldown?.until ?? usage.circuitUntil;
  const status = reason ? CLOUDFLARE_STATUS[reason] ?? reason
    : usage.circuitUntil ? "服务故障冷却" : usage.checkedToday ? "今日通过订阅核验" : "等待账户订阅核验";
  return (
    <Card title="Cloudflare 翻译" right={<span className="text-ui-caption text-ink-3 [overflow-wrap:anywhere]">{usage.model}</span>}>
      <p className="mb-3 text-ui-body-sm">
        {status}{until ? ` · ${stamp(until)} 后可重试` : ""}
      </p>
      <dl className="grid grid-cols-2 gap-3 text-ui-body-sm xl:grid-cols-4">
        <div><dt className="text-ink-3">今日用量（本地估算）</dt><dd className="num">{num(usage.used, 1)} Neurons · {pct(usage.used / usage.free)}</dd></div>
        <div><dt className="text-ink-3">剩余免费额度（估算）</dt><dd className="num">{num(usage.remaining, 1)} / {num(usage.free)} Neurons</dd></div>
        <div><dt className="text-ink-3">待核对的预留</dt><dd className="num">{num(usage.held, 1)} Neurons</dd></div>
        <div><dt className="text-ink-3">应用软 / 硬上限</dt><dd className="num">{num(usage.soft)} / {num(usage.hard)} Neurons</dd></div>
        <div><dt className="text-ink-3">复用 · 所选 UTC 日期</dt><dd className="num">{num(usage.cacheHits)} 条</dd></div>
        <div><dt className="text-ink-3">用量折算 · 按公开单价</dt><dd className="num">{money(usage.valueAtListPrice, "USD")}</dd></div>
        <div><dt className="text-ink-3">额度重置</dt><dd>{usage.resetAt.slice(0, 10)} 00:00 UTC</dd></div>
        <div><dt className="text-ink-3">账户实际用量与费用</dt><dd>见 Cloudflare 控制台</dd></div>
      </dl>
      {!!usage.recent.length && <details className="mt-4">
        <summary className="cursor-pointer text-ui-body-sm">近期请求 · 最近 {usage.recent.length} 次</summary>
        <DataTable dense rows={usage.recent} rowKey={u => String(u.id)} columns={[
          { key: "at", label: "请求时间", render: u => stamp(u.at) },
          { key: "purpose", label: "用途", render: u => u.purpose },
          { key: "status", label: "结果", render: u => ATTEMPT_STATUS[u.status] ?? u.status },
          { key: "latency", label: "耗时", align: "right", render: u => secs(u.latency) },
          { key: "count", label: "输入条数 / 译成", align: "right", render: u => `${num(u.batch)} / ${num(u.translated)}` },
        ]} />
      </details>}
    </Card>
  );
}

export default function ModelsAdmin({ loaderData: m }: Route.ComponentProps) {
  const stamp = useAdminTime();
  const { run, pending } = useAdminAction();
  const [target, setTarget] = useState<AdminModels["capabilities"][number] | null>(null);
  const [choice, setChoice] = useState<string>("");
  const labelOf = (key: string) => m.capabilities.find((c) => `capability:${c.key}` === key)?.label ?? key;

  return (
    <AdminPage
      title="模型与评测"
      subtitle="每项能力当前用哪个模型、来自哪里（后台切换 > 环境变量 > 代码默认），以及近期的成功率、耗时与费用。切换只影响之后的新任务，已有结果不重算；换精选模型前先看 SelectBench 同批对比。"
      actions={<FilterChips param="days" options={[{ value: "1", label: "24 小时" }, { value: "", label: "7 天" }, { value: "30", label: "30 天" }]} />}
    >
      <div className="grid grid-cols-1 gap-5">
        {m.cloudflare && <CloudflareUsage usage={m.cloudflare} />}
        {m.capabilities.map((c) => {
          const total = c.usage.reduce((a, u) => a + u.calls, 0);
          const cloudflarePrimary = m.cloudflare?.enabled && (c.key === "translate" || c.key === "translateCopy");
          return (
            <Card
              key={c.key}
              title={
                <span className="inline-flex flex-wrap items-center gap-2">
                  {c.label}
                  <span className="font-mono text-ui-caption font-normal text-ink-3 [overflow-wrap:anywhere]">{cloudflarePrimary ? `备用配置 ${c.current.model}` : c.current.model}</span>
                  <Badge tone={c.current.source === "admin" ? "accent" : "muted"}>{SOURCE_LABEL[c.current.source]}</Badge>
                  {c.current.invalid && <Badge tone="bad">配置的 {c.current.invalid} 不存在，未生效</Badge>}
                  {c.fallback && <span className="text-xs font-normal text-ink-3">
                    备用 {c.fallback.model} · {c.fallback.primaryPaused
                      ? c.fallback.backupPaused ? "主备均暂停，等待恢复" : "正在接续"
                      : c.fallback.backupPaused ? "暂不可用" : "就绪"}
                    {c.fallback.nextProbeAt && ` · ${stamp(c.fallback.nextProbeAt)} 后随新请求复查主模型`}
                  </span>}
                </span>
              }
              right={
                <Button
                  size="sm"
                  onClick={() => {
                    setTarget(c);
                    setChoice(c.current.model);
                  }}
                >
                  切换
                </Button>
              }
              pad={false}
            >
              {c.usage.length ? (
                <DataTable
                  dense
                  rows={c.usage}
                  rowKey={(u) => `${u.purpose}|${u.service}|${u.model}|${u.promptVersion}`}
                  columns={[
                    { key: "m", label: "模型", render: (u) => <span className="whitespace-nowrap font-mono text-ui-caption">{u.model}{m.cloudflare && u.translation && <small className="block text-ink-3">{u.service}</small>}</span> },
                    { key: "v", label: "提示版本", render: (u) => <span className="whitespace-nowrap font-mono text-ui-caption-md text-ink-3">{u.promptVersion ?? "—"}</span> },
                    { key: "p", label: "用途", render: (u) => <span className="whitespace-nowrap font-mono text-ui-caption-md text-ink-3">{u.purpose}</span> },
                    { key: "c", label: "调用", align: "right", render: (u) => num(u.calls) },
                    {
                      key: "ok",
                      label: "成功率",
                      align: "right",
                      render: (u) => {
                        const rate = u.calls ? u.ok / u.calls : 0;
                        return <span className={rate < 0.95 ? "text-hot" : ""} title={`失败 ${u.failed} · 结果未知 ${u.unknown}`}>{`${Math.round(rate * 1000) / 10}%`}</span>;
                      },
                    },
                    { key: "l", label: "耗时 p50 / p95", align: "right", render: (u) => <span className="whitespace-nowrap">{`${secs(u.p50)} / ${secs(u.p95)}`}</span> },
                    { key: "t", label: "输入 / 输出 token", align: "right", render: (u) => <span className="whitespace-nowrap">{`${num(u.tokensIn)} / ${num(u.tokensOut)}`}</span> },
                    ...(m.cloudflare && c.usage.some(u => u.translation) ? [
                      { key: "tt", label: "推理 / 总 token", align: "right" as const, render: (u: Usage) => <span className="whitespace-nowrap">{num(u.translation?.reasoningTokens)} / {num(u.translation?.totalTokens)}</span> },
                      { key: "batch", label: "译成 / 平均批次 / 切换", align: "right" as const, render: (u: Usage) => <span className="whitespace-nowrap">{num(u.translation?.translated)} / {num(u.translation?.averageBatch, 1)} / {num(u.translation?.failovers)}</span> },
                      { key: "neurons", label: "Neurons · 本地估算", align: "right" as const, render: (u: Usage) => num(u.translation?.neurons, 1) },
                    ] : []),
                    {
                      key: "$",
                      label: "费用",
                      align: "right",
                      render: (u) =>
                        u.actualCost !== null ? (
                          `${money(u.actualCost, u.service === "cloudflare" && u.currency === "USD" ? "USD" : "CNY")}${u.currency && u.currency !== "CNY" ? ` ${u.currency}` : ""}`
                        ) : u.estimate ? (
                          <span title="按用量 × 单价推算">≈ {money(u.estimate.amount)}{u.estimate.currency !== "CNY" ? ` ${u.estimate.currency}` : ""}</span>
                        ) : (
                          u.service === "cloudflare" ? "未提供" : <Unpriced />
                        ),
                    },
                  ]}
                />
              ) : (
                <Empty>{m.days} 天内没有调用{total === 0 && c.vision ? "（只在有图片时使用）" : ""}</Empty>
              )}
            </Card>
          );
        })}
      </div>

      <div className="mt-5 grid grid-cols-1 gap-5 xl:grid-cols-2">
        <Card title="切换记录" pad={false}>
          {m.history.length ? (
            <DataTable
              dense
              rows={m.history}
              rowKey={(h) => String(h.id)}
              columns={[
                { key: "at", label: "时间", render: (h) => <span className="num whitespace-nowrap">{stamp(h.at)}</span> },
                { key: "c", label: "能力", render: (h) => labelOf(h.subject) },
                { key: "m", label: "变化", render: (h) => <span className="font-mono text-ui-caption">{h.before?.model ?? "—"} → {h.after?.model ?? "—"}</span> },
                { key: "r", label: "原因", render: (h) => <span className="text-ink-3">{h.reason}</span> },
                { key: "a", label: "操作人", render: (h) => h.actor },
              ]}
            />
          ) : (
            <Empty>还没有在后台切换过模型</Empty>
          )}
        </Card>
        <Card title="同批样本对比（SelectBench）" right={<Link to="/admin/selectbench" className="text-accent">全部运行</Link>} pad={false}>
          {m.benches.length ? (
            <DataTable
              dense
              rows={m.benches}
              rowKey={(b) => b.id}
              columns={[
                { key: "l", label: "运行", render: (b) => <Link to={`/admin/selectbench/${b.id}`} className="text-ink hover:text-accent">{b.label}</Link> },
                { key: "m", label: "模型", render: (b) => <span className="font-mono text-ui-caption-md text-ink-3">{b.models.join("、")}</span> },
                { key: "n", label: "样本", align: "right", render: (b) => num(b.sample_size) },
                { key: "at", label: "时间", render: (b) => <span className="num whitespace-nowrap">{stamp(b.created_at)}</span> },
              ]}
            />
          ) : (
            <Empty>还没有导入对比运行</Empty>
          )}
        </Card>
      </div>

      <ReasonDialog
        open={!!target}
        title={`切换模型：${target?.label ?? ""}`}
        description="只影响之后的新任务。选“恢复默认”会回到环境变量或代码默认。"
        confirmLabel="切换"
        busy={pending === "switch"}
        onClose={() => setTarget(null)}
        onSubmit={async (reason) =>
          (await run("POST", `/api/admin/models/${target!.key}`, { model: choice === "__default" ? null : choice, reason }, { label: "switch", success: "已切换，下一次调用生效" })) !== null
        }
      >
        <Field label="模型">
          <Select value={choice} onChange={(e) => setChoice(e.target.value)}>
            {m.choices
              .filter((x) => !target?.vision || x.vision)
              .map((x) => (
                <option key={x.key} value={x.key}>
                  {x.key}（{x.service}）
                </option>
              ))}
            <option value="__default">恢复默认（{target?.env} 或 {target?.defaultModel}）</option>
          </Select>
        </Field>
      </ReasonDialog>
    </AdminPage>
  );
}
