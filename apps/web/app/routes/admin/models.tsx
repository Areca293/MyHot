import { CAPABILITY_EN } from "../../features/admin/labels";
import { useAdminT } from "../../features/admin/locale";
import { L, type Text } from "../../lib/i18n";
import { useState } from "react";
import type { Route } from "./+types/models";
import type { AdminModels, AdminProvidersOverview } from "@aihot/contracts/admin";
import { SITE } from "@aihot/site";
import { adminGet } from "../../lib/admin.server";
import { useAdminAction } from "../../features/admin/action";
import { useAdminTime, pct, useAdminFormats } from "../../features/admin/format";
import { AdminPage, Badge, Button, Card, DataTable, Empty, Field, FilterChips, ReasonDialog, Select } from "../../features/admin/ui";
import { Link } from "../../lib/link";
import { Operators } from "../../features/admin/operators";



export async function loader({ request }: Route.LoaderArgs) {
  const params = new URL(request.url).searchParams;
  const query = new URLSearchParams({ days: params.get("days") || "7" });
  const [models, operators] = await Promise.all([
    adminGet<AdminModels>(request, `/api/admin/models?${query}`),
    adminGet<AdminProvidersOverview>(request, `/api/admin/providers?${query}&includeUnconfigured=${params.get("includeUnconfigured") === "true"}`),
  ]);
  return { ...models, operators };
}

export const meta: Route.MetaFunction = () => [{ title: `Models and evaluation · ${SITE.name} Admin` }];

const SOURCE_LABEL = { admin: L("后台切换", "Admin override"), env: L("环境变量", "Environment variable"), default: L("代码默认", "Code default") } as const;

/** A cost the provider did not report and no price covers. */
function Unpriced() {
  const tr = useAdminT();
  return <span className="whitespace-nowrap text-ink-4" title={tr("服务商没有返回费用，按 token 数和你的模型单价自己估算", "The operator did not return a cost. Estimate it using tokens and your configured price.")}>{tr("未定价", "Unpriced")}</span>;
}
const secs = (ms: number | null) => (ms == null ? "—" : ms >= 10_000 ? `${Math.round(ms / 1000)} s` : `${(ms / 1000).toFixed(1)} s`);

const CLOUDFLARE_STATUS: Record<string, Text> = {
  disabled: L("已关闭", "Disabled"), "kill switch": L("已紧急停止", "Emergency stop active"), "invalid account ID": L("账户 ID 无效", "Invalid account ID"),
  "Workers Free unconfirmed": L("待确认 Workers Free", "Workers Free plan unverified"), "invalid Neuron caps": L("Neurons 上限配置无效", "Invalid Neurons limit"),
  "missing inference token": L("缺少 Workers AI Token", "Workers AI token missing"), "missing Billing Read token": L("缺少 Billing Read Token", "Billing Read token missing"),
  "Workers Free could not be verified against account subscriptions": L("账户订阅核验失败，需人工检查", "Check the account subscription"),
  "provider returned unexpected inference cost": L("供应商返回意外费用，需人工检查", "Unexpected operator charge. Review required."),
  "provider requested paid access": L("供应商要求付费，需人工检查", "Operator requires payment. Review required."),
  "provider model or metering exceeded the request policy": L("供应商模型或计量异常，需人工检查", "Unexpected model or usage. Review required."),
  "account daily free allocation exhausted": L("账户免费额度已耗尽", "Free quota exhausted"),
  "upstream rate limit": L("供应商限流", "Operator rate limit"), "upstream capacity unavailable": L("供应商推理容量不足", "Inference capacity exhausted"),
  "billing verification temporarily unavailable": L("订阅核验暂不可用", "Subscription verification unavailable"), "provider authentication or model unavailable": L("鉴权失败或模型不可用", "Authentication failed or model unavailable"),
};
const ATTEMPT_STATUS: Record<string, Text> = { received: L("成功", "Succeeded"), failed: L("失败", "Failed"), unknown: L("结果未知", "Unknown"), pending: L("进行中", "In progress") };
type Usage = AdminModels["capabilities"][number]["usage"][number];

function CloudflareUsage({ usage }: { usage: NonNullable<AdminModels["cloudflare"]> }) {
  const { num, money } = useAdminFormats();
  const tr = useAdminT();
  const stamp = useAdminTime();
  const reason = usage.billingStop ?? usage.block ?? usage.cooldown?.reason;
  const until = [usage.cooldown?.until, usage.circuitUntil].filter(Boolean).sort().at(-1);
  const rateLimit = usage.lastRateLimit;
  const status = reason ? tr(CLOUDFLARE_STATUS[reason] ?? reason)
    : usage.circuitUntil ? tr("服务故障冷却", "Cooling down after service error") : usage.checkedToday ? tr("今日通过订阅核验", "Subscription verified today") : tr("等待账户订阅核验", "Awaiting subscription verification");
  return (
    <Card title={tr("Cloudflare 翻译", "Cloudflare translation")} right={<span className="text-ui-caption text-ink-3 [overflow-wrap:anywhere]">{usage.model}</span>}>
      <p className="mb-3 text-ui-body-sm">
        {status}{until ? tr(` · ${stamp(until)} 后可重试`, ` · Retry after ${stamp(until)}`) : ""}
      </p>
      {rateLimit && <p className="mb-3 text-ui-body-sm text-ink-3">
        {tr("最近一次限流", "Latest rate limit")} {stamp(rateLimit.at)} · HTTP {rateLimit.status}
        {!!rateLimit.codes.length && tr(` · Cloudflare 错误码 ${rateLimit.codes.join(tr("、", ", "))}`, ` · Cloudflare errors ${rateLimit.codes.join(tr("、", ", "))}`)}
        {rateLimit.reason && rateLimit.reason !== reason && ` · ${tr(CLOUDFLARE_STATUS[rateLimit.reason] ?? rateLimit.reason)}`}
        {rateLimit.retryAfterSeconds !== null && tr(` · 上游要求等待 ${num(rateLimit.retryAfterSeconds)} 秒`, ` · Operator requested a ${num(rateLimit.retryAfterSeconds)}s wait`)}
      </p>}
      <dl className="grid grid-cols-2 gap-3 text-ui-body-sm xl:grid-cols-4">
        <div><dt className="text-ink-3">{tr("今日用量（本地估算）", "Today’s use (local estimate)")}</dt><dd className="num">{num(usage.used, 1)} Neurons · {pct(usage.used / usage.free)}</dd></div>
        <div><dt className="text-ink-3">{tr("本地 UTC 今日余量", "Remaining today (UTC)")}</dt><dd className="num">{num(usage.remaining, 1)} / {num(usage.free)} Neurons</dd></div>
        <div><dt className="text-ink-3">{tr("近 24 小时用量（本地估算）", "Last 24 hours (local estimate)")}</dt><dd className="num">{num(usage.rollingUsed, 1)} Neurons</dd></div>
        <div><dt className="text-ink-3">{tr("待核对的预留", "Reservations awaiting review")}</dt><dd className="num">{num(usage.held, 1)} Neurons</dd></div>
        <div><dt className="text-ink-3">{tr("应用软 / 硬上限", "Application soft / hard limit")}</dt><dd className="num">{num(usage.soft)} / {num(usage.hard)} Neurons</dd></div>
        <div><dt className="text-ink-3">{tr("复用 · 所选 UTC 日期", "Cache reuse · selected UTC date")}</dt><dd className="num">{num(usage.cacheHits)} {tr("条", " segments")}</dd></div>
        <div><dt className="text-ink-3">{tr("用量折算 · 按公开单价", "Estimated at list price")}</dt><dd className="num">{money(usage.valueAtListPrice, "USD")}</dd></div>
        <div><dt className="text-ink-3">{tr("额度重置", "Quota resets")}</dt><dd>{usage.resetAt.slice(0, 10)} 00:00 UTC</dd></div>
        <div><dt className="text-ink-3">{tr("账户实际用量与费用", "Account usage and charges")}</dt><dd>{tr("见 Cloudflare 控制台", "Open Cloudflare dashboard")}</dd></div>
      </dl>
      {!!usage.recent.length && <details className="mt-4">
        <summary className="cursor-pointer text-ui-body-sm">{tr("近期请求 · 最近", "Latest requests · last")} {usage.recent.length} {tr("次", " requests")}</summary>
        <DataTable dense rows={usage.recent} rowKey={u => String(u.id)} columns={[
          { key: "at", label: tr("请求时间", "Request time"), render: u => stamp(u.at) },
          { key: "purpose", label: tr("用途", "Purpose"), render: u => u.purpose },
          { key: "status", label: tr("结果", "Outcome"), render: u => tr(ATTEMPT_STATUS[u.status] ?? u.status) },
          { key: "latency", label: tr("耗时", "Duration"), align: "right", render: u => secs(u.latency) },
          { key: "count", label: tr("输入条数 / 译成", "Input / translated"), align: "right", render: u => `${num(u.batch)} / ${num(u.translated)}` },
        ]} />
      </details>}
    </Card>
  );
}

const FORTYTWO_METRICS = {
  rpm: L("请求 · 滚动 1 分钟", "Requests · rolling minute"), rph: L("请求 · 滚动 1 小时", "Requests · rolling hour"),
  hourlyInput: L("未缓存输入 · 滚动 1 小时", "Uncached input · rolling hour"), hourlyOutput: L("输出 · 滚动 1 小时", "Output · rolling hour"),
  dailyInput: L("未缓存输入 · 本地近 24 小时", "Uncached input · local 24 hours"), dailyOutput: L("输出 · 本地近 24 小时", "Output · local 24 hours"),
} as const;

const FORTYTWO_REASONS: Record<string, Text> = {
  disabled: L("已关闭", "Disabled"), "missing API key": L("缺少 API Key", "API key missing"), "missing stable account label": L("缺少账户标识", "Account identifier missing"),
  "managed free-only routing is required": L("需要启用仅免费托管路由", "Enable free-only hosted routing"),
  "only the exact free model and official endpoint are allowed": L("模型或接口未通过免费路线检查", "Model or endpoint did not pass the free-route check"),
  "account billing and web search controls are unconfirmed": L("待确认账户计费和联网设置", "Verify billing and network settings"),
  "invalid quota configuration": L("额度配置无效", "Invalid quota"), "provider reported a nonzero cost": L("供应商报告非零费用", "Operator reported nonzero costs"),
  "account Logs confirmed a nonzero cost": L("账户账单确认非零费用", "Account bill shows nonzero costs"), "account Logs reconciliation is overdue": L("账户账单逾期未核对", "Account bill review overdue"),
  "request cost could not be confirmed": L("请求费用待核对", "Request cost awaiting review"), "dispatched request has no audit result": L("已发请求缺少核账结果", "Submitted request lacks a billing result"),
  "account/model rate limit": L("账户与模型共享额度限流", "Shared account and model quota limit"), "provider concurrency limit": L("供应商并发限流", "Operator concurrency limit"),
  "account authentication or billing restriction": L("账户鉴权或账单限制", "Account authentication or billing restriction"), "provider capacity unavailable": L("供应商容量暂不可用", "Operator capacity unavailable"),
  "provider model unavailable": L("模型暂不可用", "Model temporarily unavailable"), budget: L("限额或冷却", "Quota or cooldown"), off: L("路线不可用", "Route unavailable"), outage: L("供应商故障", "Operator failure"), unknown: L("结果待核对", "Outcome awaiting review"), unusable: L("输出未通过校验", "Output validation failed"),
};

function FortytwoUsage({ usage }: { usage: NonNullable<AdminModels["fortytwo"]> }) {
  const { num } = useAdminFormats();
  const tr = useAdminT();
  const stamp = useAdminTime();
  const reason = usage.billing ?? usage.blocked;
  const softRemaining = (key: keyof typeof FORTYTWO_METRICS) => usage.limits ? Math.max(0, usage.limits.soft[key] - usage.used[key]) : null;
  return (
    <Card title={tr("Fortytwo 免费额度", "Fortytwo free quota")} right={<span className="font-mono text-ui-caption text-ink-3 [overflow-wrap:anywhere]">{usage.model}</span>}>
      <p className="mb-3 text-ui-body-sm">
        {reason ? <span className={usage.billing ? "text-hot" : ""}>{usage.billing && tr("费用熔断 · ", "Billing circuit ·")}{tr(FORTYTWO_REASONS[reason] ?? reason)}</span>
          : usage.priceCurrent ? tr("官方零价已核验", "Zero pricing verified") : tr("等待核验官方零价", "Awaiting zero-price verification")}
        {usage.priceVerifiedAt && tr(` · 上次核验 ${stamp(usage.priceVerifiedAt)}`, ` · Verified ${stamp(usage.priceVerifiedAt)}`)}
      </p>
      {usage.circuitUntil && <p className="mb-2 text-ui-body-sm">{tr("健康熔断 ·", "Health circuit ·")} {stamp(usage.circuitUntil)} {tr("后复查", " until recheck")}</p>}
      {usage.cooldowns.map(cooldown => <p key={cooldown.reason} className="mb-2 text-ui-body-sm">{tr(FORTYTWO_REASONS[cooldown.reason] ?? cooldown.reason)} · {stamp(cooldown.until)} {tr("后复查", " until recheck")}</p>)}
      <div className="sm:hidden">
        <p className="mb-1 text-ui-caption text-ink-3">{tr("用量含预留 · 软 / 硬限额余量", "Use includes reservations · soft / hard remaining")}</p>
        <dl className="divide-y divide-line">
          {(Object.keys(FORTYTWO_METRICS) as Array<keyof typeof FORTYTWO_METRICS>).map(key => (
            <div key={key} className="flex items-baseline justify-between gap-2 py-2 text-ui-caption">
              <dt>{tr(FORTYTWO_METRICS[key])}</dt>
              <dd className="num shrink-0 text-right">{num(usage.used[key])}<br />
                <span className="text-ink-3">{num(softRemaining(key))} / {num(usage.remaining?.[key])}</span>
              </dd>
            </div>
          ))}
        </dl>
      </div>
      <div className="hidden sm:block">
        <DataTable dense rows={Object.keys(FORTYTWO_METRICS) as Array<keyof typeof FORTYTWO_METRICS>} rowKey={key => key} columns={[
          { key: "window", label: tr("本地额度窗口", "Local quota window"), render: key => tr(FORTYTWO_METRICS[key]) },
          { key: "used", label: tr("已用含预留", "Used including reservations"), align: "right", render: key => num(usage.used[key]) },
          { key: "cap", label: tr("软 / 硬上限", "Soft / hard limit"), align: "right", render: key => `${num(usage.limits?.soft[key])} / ${num(usage.limits?.hard[key])}` },
          { key: "remaining", label: tr("软 / 硬限额余量", "Soft / hard remaining"), align: "right", render: key => `${num(softRemaining(key))} / ${num(usage.remaining?.[key])}` },
        ]} />
      </div>
      <p className="mt-3 text-ui-body-sm text-ink-3">{tr("并发", "Concurrency")} {num(usage.used.inFlight)} / {num(usage.concurrency)} {tr("· 计量未结算", "· Unsettled usage")} {num(usage.used.reserved)} {tr("次 · 账单待核对", " calls · invoice reviews")} {num(usage.pendingBilling)} {tr("次", " calls")}</p>
      {!!usage.failovers.length && <details className="mt-4">
        <summary className="cursor-pointer text-ui-body-sm">{tr("Fortytwo 切换记录", "Fortytwo route changes")}</summary>
        <DataTable dense rows={usage.failovers} rowKey={row => `${row.purpose}|${row.provider}|${row.model}|${row.reason}`} columns={[
          { key: "purpose", label: tr("用途", "Purpose"), render: row => row.purpose },
          { key: "model", label: tr("接续模型", "Fallback model"), render: row => <span className="[overflow-wrap:anywhere]">{row.provider} · {row.model}</span> },
          { key: "reason", label: tr("原因", "Reason"), render: row => tr(FORTYTWO_REASONS[row.reason] ?? row.reason) },
          { key: "calls", label: tr("尝试", "Attempts"), align: "right", render: row => num(row.calls) },
        ]} />
      </details>}
    </Card>
  );
}

export default function ModelsAdmin({ loaderData: m }: Route.ComponentProps) {
  const { num, money } = useAdminFormats();
  const tr = useAdminT();
  const stamp = useAdminTime();
  const { run, pending } = useAdminAction();
  const [target, setTarget] = useState<AdminModels["capabilities"][number] | null>(null);
  const [choice, setChoice] = useState<string>("");
  const capabilityLabel = (capability: AdminModels["capabilities"][number]) =>
    tr(capability.label, CAPABILITY_EN[capability.key] ?? capability.key);
  const labelOf = (subject: string) => {
    const capability = m.capabilities.find(c => `capability:${c.key}` === subject);
    return capability ? capabilityLabel(capability) : subject;
  };

  return (
    <AdminPage
      title={tr("模型与评测", "Models and evaluation")}
      subtitle={tr("每项能力当前用哪个模型、来自哪里（后台切换 > 环境变量 > 代码默认），以及近期的成功率、耗时与费用。切换只影响之后的新任务，已有结果不重算；换精选模型前先看 SelectBench 同批对比。", "Review routes, overrides, reliability, latency and costs. Model changes apply to new tasks. Use SelectBench to compare selection models on the same samples.")}
      actions={<FilterChips param="days" options={[{ value: "1", label: tr("24 小时", "24 hours") }, { value: "", label: tr("7 天", "7 days") }, { value: "30", label: tr("30 天", "30 days") }]} />}
    >
      <div className="grid grid-cols-1 gap-5">
        <Operators overview={m.operators} />
        {m.fortytwo && <FortytwoUsage usage={m.fortytwo} />}
        {m.cloudflare && <CloudflareUsage usage={m.cloudflare} />}
        {m.capabilities.map((c) => {
          const total = c.usage.reduce((a, u) => a + u.calls, 0);
          const cloudflareTranslation = m.cloudflare?.enabled && (c.key === "translate" || c.key === "translateCopy");
          return (
            <Card
              key={c.key}
              title={
                <span className="inline-flex flex-wrap items-center gap-2">
                  {capabilityLabel(c)}
                  <span className="font-mono text-ui-caption font-normal text-ink-3 [overflow-wrap:anywhere]">{c.current.model}{cloudflareTranslation && tr(" · Cloudflare 翻译优先", "· Prefers Cloudflare translation")}</span>
                  <Badge tone={c.current.source === "admin" ? "accent" : "muted"}>{tr(SOURCE_LABEL[c.current.source])}</Badge>
                  {c.current.invalid && <Badge tone="bad">{tr("配置的", "Configured")} {c.current.invalid} {tr("不存在，未生效", " unavailable")}</Badge>}
                  {c.fallback && <span className="text-xs font-normal text-ink-3">
                    {tr("备用", "Fallback")} {c.fallback.model} · {c.fallback.primaryPaused
                      ? c.fallback.backupPaused ? tr("主备均暂停，等待恢复", "Primary and fallback paused") : tr("正在接续", "Using fallback")
                      : c.fallback.backupPaused ? tr("暂不可用", "Unavailable") : tr("就绪", "Ready")}
                    {c.fallback.nextProbeAt && tr(` · ${stamp(c.fallback.nextProbeAt)} 后随新请求复查主模型`, ` · Recheck the primary model after ${stamp(c.fallback.nextProbeAt)} on the next request`)}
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
                  {tr("切换", "Change model")}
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
                    { key: "m", label: tr("模型", "Model"), render: (u) => <span className="whitespace-nowrap font-mono text-ui-caption">{u.model}{(u.fortytwo || (m.cloudflare && u.translation)) && <small className="block text-ink-3">{u.service}</small>}</span> },
                    { key: "v", label: tr("提示版本", "Prompt version"), render: (u) => <span className="whitespace-nowrap font-mono text-ui-caption-md text-ink-3">{u.promptVersion ?? "—"}</span> },
                    { key: "p", label: tr("用途", "Purpose"), render: (u) => <span className="whitespace-nowrap font-mono text-ui-caption-md text-ink-3">{u.purpose}</span> },
                    { key: "c", label: tr("调用", "Calls"), align: "right", render: (u) => num(u.calls) },
                    {
                      key: "ok",
                      label: tr("成功率", "Success rate"),
                      align: "right",
                      render: (u) => {
                        const rate = u.calls ? u.ok / u.calls : 0;
                        return <span className={rate < 0.95 ? "text-hot" : ""} title={tr(`失败 ${u.failed} · 结果未知 ${u.unknown}`, `Failed ${u.failed} · Unknown ${u.unknown}`)}>{`${Math.round(rate * 1000) / 10}%`}</span>;
                      },
                    },
                    { key: "l", label: tr("耗时 p50 / p95", "Latency p50 / p95"), align: "right", render: (u) => <span className="whitespace-nowrap">{`${secs(u.p50)} / ${secs(u.p95)}`}</span> },
                    { key: "t", label: tr("输入 / 输出 token", "Input / output tokens"), align: "right", render: (u) => <span className="whitespace-nowrap">{`${num(u.tokensIn)} / ${num(u.tokensOut)}`}</span> },
                    ...(c.usage.some(u => u.fortytwo) ? [
                      { key: "ft-cache", label: tr("缓存 / 未缓存输入", "Cached / uncached input"), align: "right" as const, render: (u: Usage) => u.fortytwo ? `${num(u.fortytwo.cachedInputTokens)} / ${num(u.fortytwo.uncachedInputTokens)}` : "—" },
                      { key: "ft-total", label: tr("推理 / 总 token", "Reasoning / total tokens"), align: "right" as const, render: (u: Usage) => u.fortytwo ? `${num(u.fortytwo.reasoningTokens)} / ${num(u.fortytwo.totalTokens)}` : "—" },
                    ] : []),
                    ...(m.cloudflare && c.usage.some(u => u.translation) ? [
                      { key: "tt", label: tr("推理 / 总 token", "Reasoning / total tokens"), align: "right" as const, render: (u: Usage) => <span className="whitespace-nowrap">{num(u.translation?.reasoningTokens)} / {num(u.translation?.totalTokens)}</span> },
                      { key: "batch", label: tr("译成 / 平均批次 / 切换", "Translated / avg batch / failovers"), align: "right" as const, render: (u: Usage) => <span className="whitespace-nowrap">{num(u.translation?.translated)} / {num(u.translation?.averageBatch, 1)} / {num(u.translation?.failovers)}</span> },
                      { key: "neurons", label: tr("Neurons · 本地估算", "Neurons · local estimate"), align: "right" as const, render: (u: Usage) => num(u.translation?.neurons, 1) },
                    ] : []),
                    {
                      key: "$",
                      label: tr("费用", "Cost"),
                      align: "right",
                      render: (u) => u.fortytwo ? u.actualCost === null ? tr("待核对", "Awaiting review") : (
                        <span className="whitespace-nowrap" title={tr(`已有 ${u.fortytwo.billedCalls} 笔费用记录`, `${u.fortytwo.billedCalls} billed calls`)}>${num(u.actualCost, 6)}</span>
                      ) : u.actualCost !== null ? (
                          `${money(u.actualCost, u.currency ?? undefined)}${u.currency && u.currency !== "CNY" ? ` ${u.currency}` : ""}`
                        ) : u.estimate ? (
                          <span title={tr("按用量 × 单价推算", "Estimated from usage × price")}>≈ {money(u.estimate.amount, u.estimate.currency)}{u.estimate.currency !== "CNY" ? ` ${u.estimate.currency}` : ""}</span>
                        ) : (
                          u.service === "cloudflare" ? tr("未提供", "Unavailable") : <Unpriced />
                        ),
                    },
                  ]}
                />
              ) : (
                <Empty>{m.days} {tr("天内没有调用", " days without calls")}{total === 0 && c.vision ? tr("（只在有图片时使用）", " (only used with images)") : ""}</Empty>
              )}
            </Card>
          );
        })}
      </div>

      <div className="mt-5 grid grid-cols-1 gap-5 xl:grid-cols-2">
        <Card title={tr("切换记录", "Model changes")} pad={false}>
          {m.history.length ? (
            <DataTable
              dense
              rows={m.history}
              rowKey={(h) => String(h.id)}
              columns={[
                { key: "at", label: tr("时间", "Time"), render: (h) => <span className="num whitespace-nowrap">{stamp(h.at)}</span> },
                { key: "c", label: tr("能力", "Capability"), render: (h) => labelOf(h.subject) },
                { key: "m", label: tr("变化", "Change"), render: (h) => <span className="font-mono text-ui-caption">{h.before?.model ?? "—"} → {h.after?.model ?? "—"}</span> },
                { key: "r", label: tr("原因", "Reason"), render: (h) => <span className="text-ink-3">{h.reason}</span> },
                { key: "a", label: tr("操作人", "Actor"), render: (h) => h.actor },
              ]}
            />
          ) : (
            <Empty>{tr("还没有在后台切换过模型", "No admin model changes yet")}</Empty>
          )}
        </Card>
        <Card title={tr("同批样本对比（SelectBench）", "Same-sample comparisons (SelectBench)")} right={<Link to="/admin/selectbench" className="text-accent">{tr("全部运行", "All runs")}</Link>} pad={false}>
          {m.benches.length ? (
            <DataTable
              dense
              rows={m.benches}
              rowKey={(b) => b.id}
              columns={[
                { key: "l", label: tr("运行", "Run"), render: (b) => <Link to={`/admin/selectbench/${b.id}`} className="text-ink hover:text-accent">{b.label}</Link> },
                { key: "m", label: tr("模型", "Models"), render: (b) => <span className="font-mono text-ui-caption-md text-ink-3">{b.models.join(tr("、", ", "))}</span> },
                { key: "n", label: tr("样本", "Samples"), align: "right", render: (b) => num(b.sample_size) },
                { key: "at", label: tr("时间", "Time"), render: (b) => <span className="num whitespace-nowrap">{stamp(b.created_at)}</span> },
              ]}
            />
          ) : (
            <Empty>{tr("还没有导入对比运行", "No comparison runs imported yet")}</Empty>
          )}
        </Card>
      </div>

      <ReasonDialog
        open={!!target}
        title={tr(`切换模型：${target ? capabilityLabel(target) : ""}`, `Change model for ${target ? capabilityLabel(target) : ""}`)}
        description={tr("只影响之后的新任务。选“恢复默认”会回到环境变量或代码默认。", "This applies to new tasks. Restore default to use the environment or code settings.")}
        confirmLabel={tr("切换", "Change model")}
        busy={pending === "switch"}
        onClose={() => setTarget(null)}
        onSubmit={async (reason) =>
          (await run("POST", `/api/admin/models/${target!.key}`, { model: choice === "__default" ? null : choice, reason }, { label: "switch", success: tr("已切换，下一次调用生效", "Saved. Applies to the next call.") })) !== null
        }
      >
        <Field label={tr("模型", "Model")}>
          <Select value={choice} onChange={(e) => setChoice(e.target.value)}>
            {m.choices
              .filter((x) => !target?.vision || x.vision)
              .map((x) => (
                <option key={x.key} value={x.key}>
                  {x.key}{tr("（", " (")}{x.service}{tr("）", ")")}
                </option>
              ))}
            <option value="__default">{tr("恢复默认（", "Restore default (")}{target?.env} {tr("或", " or ")} {target?.defaultModel}{tr("）", ")")}</option>
          </Select>
        </Field>
      </ReasonDialog>
    </AdminPage>
  );
}
