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

export const meta: Route.MetaFunction = () => [{ title: `Models and usage · ${SITE.name} Admin` }];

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
        <DataTable dense initialLimit={8} rows={usage.recent} rowKey={u => String(u.id)} columns={[
          { key: "at", label: tr("请求时间", "Request time"), render: u => <span className="num whitespace-nowrap">{stamp(u.at)}</span> },
          { key: "purpose", role: "primary", label: tr("用途", "Purpose"), render: u => u.purpose },
          { key: "status", role: "status", label: tr("结果", "Outcome"), render: u => <Badge tone={u.status === "received" ? "ok" : u.status === "failed" ? "bad" : "muted"}>{tr(ATTEMPT_STATUS[u.status] ?? u.status)}</Badge> },
          { key: "latency", label: tr("耗时", "Duration"), align: "right", render: u => secs(u.latency) },
          { key: "count", label: tr("输入条数 / 译成", "Input / translated"), align: "right", render: u => `${num(u.batch)} / ${num(u.translated)}` },
        ]} />
      </details>}
    </Card>
  );
}

const FORTYTWO_METRICS = {
  dailyInput: L("未缓存输入 · 本地近 24 小时", "Uncached input · local 24 hours"),
  dailyOutput: L("输出 · 本地近 24 小时", "Output · local 24 hours"),
} as const;

const FORTYTWO_REASONS: Record<string, Text> = {
  disabled: L("已关闭", "Disabled"), "missing API key": L("缺少 API Key", "API key missing"), "missing stable account label": L("缺少账户标识", "Account identifier missing"),
  "managed free-only routing is required": L("需要启用仅免费托管路由", "Enable free-only hosted routing"),
  "only the exact free model and official endpoint are allowed": L("模型或接口未通过免费路线检查", "Model or endpoint did not pass the free-route check"),
  "account billing and web search controls are unconfirmed": L("待确认账户计费和联网设置", "Verify billing and network settings"),
  "invalid quota configuration": L("额度配置无效", "Invalid quota"),
  "invalid reasoning configuration": L("推理配置无效", "Invalid reasoning config"),
  "no approved public purposes configured": L("未配置已审核的公开用途", "No approved public purposes"),
  "official free status could not be verified": L("官方零价核验失败", "Official $0 price verification failed"),
  "official free status could not be verified: free model unavailable in provider catalog": L("免费模型已从供应商目录中下架", "Free model unavailable in provider catalog"),
  "official free status could not be verified: free model not listed as $0 on pricing page": L("定价页未列为 $0 免费模型", "Model is not listed as $0 on pricing page"),
  "provider reported a nonzero cost": L("供应商报告非零费用", "Operator reported nonzero costs"),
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
  const reason = usage.billing ?? usage.blocked ?? usage.priceError;
  const softRemaining = (key: keyof typeof FORTYTWO_METRICS) => usage.limits ? Math.max(0, usage.limits.soft[key] - usage.used[key]) : null;
  return (
    <Card title={tr("Fortytwo 免费额度", "Fortytwo free quota")} right={<span className="font-mono text-ui-caption text-ink-3 [overflow-wrap:anywhere]">{usage.model}</span>}>
      <p className="mb-3 text-ui-body-sm">
        {reason ? <span className={usage.billing || usage.priceError ? "text-hot" : ""}>{usage.billing && tr("费用熔断 · ", "Billing circuit ·")}{tr(FORTYTWO_REASONS[reason] ?? reason)}</span>
          : usage.priceCurrent ? tr("官方零价已核验", "Zero pricing verified") : tr("等待核验官方零价", "Awaiting zero-price verification")}
        {usage.priceVerifiedAt && tr(` · 上次核验 ${stamp(usage.priceVerifiedAt)}`, ` · Verified ${stamp(usage.priceVerifiedAt)}`)}
      </p>
      {usage.circuitUntil && <p className="mb-2 text-ui-body-sm">{tr("健康熔断 ·", "Health circuit ·")} {stamp(usage.circuitUntil)} {tr("后复查", " until recheck")}</p>}
      {usage.cooldowns.map(cooldown => <p key={cooldown.reason} className="mb-2 text-ui-body-sm">{tr(FORTYTWO_REASONS[cooldown.reason] ?? cooldown.reason)} · {stamp(cooldown.until)} {tr("后复查", " until recheck")}</p>)}
      {usage.configWarnings?.map(warning => <p key={warning} className="mb-2 text-ui-body-sm text-hot [overflow-wrap:anywhere]">{tr("配置提醒 · ", "Config warning · ")}{warning}</p>)}
      <DataTable dense rows={Object.keys(FORTYTWO_METRICS) as Array<keyof typeof FORTYTWO_METRICS>} rowKey={key => key} columns={[
        { key: "window", role: "primary", label: tr("本地额度窗口", "Local quota window"), render: key => tr(FORTYTWO_METRICS[key]) },
        { key: "used", label: tr("已用含预留", "Used including reservations"), align: "right", render: key => num(usage.used[key]) },
        { key: "cap", label: tr("软 / 硬上限", "Soft / hard limit"), align: "right", render: key => `${num(usage.limits?.soft[key])} / ${num(usage.limits?.hard[key])}` },
        { key: "remaining", label: tr("软 / 硬限额余量", "Soft / hard remaining"), align: "right", render: key => `${num(softRemaining(key))} / ${num(usage.remaining?.[key])}` },
      ]} />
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

const OPENROUTER_PAID_REASONS: Record<string, Text> = {
  "disabled or emergency stop": L("已关闭或已紧急停止", "Disabled or emergency stop active"),
  "managed routing and model calls are required": L("需要启用托管路由与模型调用", "Managed routing and model calls must be enabled"),
  "missing API key": L("缺少独立付费 API Key", "Paid API key missing"),
  "paid API key must be separate from free OPENROUTER_API_KEY": L("付费 Key 与免费 OPENROUTER_API_KEY 冲突，已拦截", "Paid key matches free OPENROUTER_API_KEY (blocked)"),
  "only the official OpenRouter endpoint is allowed": L("仅允许 OpenRouter 官方接口地址", "Only the official OpenRouter endpoint is allowed"),
  "invalid paid model ID": L("付费模型 ID 无效", "Invalid paid model ID"),
  "invalid provider restriction list": L("供应商限定列表无效", "Invalid provider restriction list"),
  "invalid price or USD budget limits": L("价格护栏或美元预算配置无效", "Invalid price cap or USD budget configuration"),
  "invalid paid route configuration": L("付费兜底配置项无效", "Invalid paid fallback configuration"),
};

function OpenRouterPaidUsage({ usage }: { usage: NonNullable<AdminModels["openrouterPaid"]> }) {
  const { num, money } = useAdminFormats();
  const tr = useAdminT();
  const stamp = useAdminTime();
  const b = usage.budgets;
  const dailyExhausted = b.dailyRemainingUsd <= 0;
  const monthlyExhausted = b.monthlyRemainingUsd <= 0;
  const statusText = usage.killSwitch ? tr("已紧急停止（OPENROUTER_PAID_KILL_SWITCH）", "Emergency stop active")
    : !usage.enabled ? tr("未启用 · 在 .env 填入独立 OPENROUTER_PAID_API_KEY 并设 OPENROUTER_PAID_ENABLED=true 后作为 Tier 4 溢出兜底生效", "Disabled · Set a dedicated OPENROUTER_PAID_API_KEY and OPENROUTER_PAID_ENABLED=true in .env to enable Tier 4 overflow")
    : usage.blocked ? tr(OPENROUTER_PAID_REASONS[usage.blocked] ?? usage.blocked)
    : monthlyExhausted ? tr("本月美元预算已熔断", "Monthly USD budget exhausted")
    : dailyExhausted ? tr("当日美元预算已熔断", "Daily USD budget exhausted")
    : usage.cooldownUntil ? tr(`上游限流冷却中（${usage.cooldownReason ?? "cooldown"}）`, `Cooling down (${usage.cooldownReason ?? "cooldown"})`)
    : usage.circuitUntil ? tr("健康熔断冷却中", "Health circuit open")
    : tr("就绪 · 仅在 Tier 1–3 免费路线全部不可用时触发", "Ready · Triggers only after all free Tier 1–3 routes fail");
  return (
    <Card
      title={tr("OpenRouter 付费兜底（Tier 4）", "OpenRouter paid fallback (Tier 4)")}
      right={<span className="font-mono text-ui-caption text-ink-3 [overflow-wrap:anywhere]">{usage.model}</span>}
    >
      <p className="mb-3 text-ui-body-sm">
        <span className={(usage.enabled && usage.blocked) || dailyExhausted || monthlyExhausted || usage.killSwitch ? "text-hot" : !usage.enabled ? "text-ink-3" : ""}>{statusText}</span>
        {usage.cooldownUntil && tr(` · ${stamp(usage.cooldownUntil)} 后复查`, ` · Retry after ${stamp(usage.cooldownUntil)}`)}
        {usage.circuitUntil && tr(` · 健康熔断至 ${stamp(usage.circuitUntil)}`, ` · Circuit until ${stamp(usage.circuitUntil)}`)}
      </p>
      <dl className="grid grid-cols-2 gap-3 text-ui-body-sm xl:grid-cols-4">
        <div>
          <dt className="text-ink-3">{tr("当日已花 / 上限（UTC）", "Spent today / limit (UTC)")}</dt>
          <dd className="num">{money(b.dailySpentUsd, "USD")} / {money(b.dailyLimitUsd, "USD")} · {pct(b.dailyLimitUsd ? b.dailySpentUsd / b.dailyLimitUsd : 0)}</dd>
        </div>
        <div>
          <dt className="text-ink-3">{tr("本月已花 / 上限（UTC）", "Spent this month / limit (UTC)")}</dt>
          <dd className="num">{money(b.monthlySpentUsd, "USD")} / {money(b.monthlyLimitUsd, "USD")} · {pct(b.monthlyLimitUsd ? b.monthlySpentUsd / b.monthlyLimitUsd : 0)}</dd>
        </div>
        <div>
          <dt className="text-ink-3">{tr("触发回退次数（当日 / 本月 / 窗口）", "Fallback calls (today / month / window)")}</dt>
          <dd className="num">{num(usage.fallbackCalls.today)} / {num(usage.fallbackCalls.month)} / {num(usage.fallbackCalls.period)}</dd>
        </div>
        <div>
          <dt className="text-ink-3">{tr("价格上限（$/1M 输入 / 输出）", "Max price ($/1M in / out)")}</dt>
          <dd className="num">${num(usage.maxPrice.prompt, 3)} / ${num(usage.maxPrice.completion, 3)}{usage.maxPrice.request > 0 ? ` · +$${num(usage.maxPrice.request, 4)}/req` : ""}</dd>
        </div>
        <div>
          <dt className="text-ink-3">{tr("在途预留（当日 / 本月）", "In-flight reserved (today / month)")}</dt>
          <dd className="num">{money(b.dailyReservedUsd, "USD")} / {money(b.monthlyReservedUsd, "USD")}</dd>
        </div>
        <div>
          <dt className="text-ink-3">{tr("供应商限定 / 推理", "Providers / reasoning")}</dt>
          <dd className="[overflow-wrap:anywhere]">{usage.providers.length ? usage.providers.join(", ") : tr("不限（按 max_price 过滤）", "Any (capped by max_price)")} · {usage.reasoningEnabled ? tr("推理开", "Reasoning on") : tr("推理关", "Reasoning off")}</dd>
        </div>
        <div>
          <dt className="text-ink-3">{tr("结构化输出 / 图像", "Structured outputs / vision")}</dt>
          <dd>{usage.structuredOutputs ? "json_schema" : "prompt JSON"} · {usage.vision ? tr("支持看图", "Vision on") : tr("纯文本", "Text only")}</dd>
        </div>
        <div>
          <dt className="text-ink-3">{tr("预算重置（UTC 日 / 月）", "Budget reset (UTC day / month)")}</dt>
          <dd className="num">{b.dayResetAt.slice(0, 10)} / {b.monthResetAt.slice(0, 10)}</dd>
        </div>
      </dl>
      {!!usage.fallbackCalls.byPurpose.length && <details className="mt-4">
        <summary className="cursor-pointer text-ui-body-sm">{tr("Tier 4 触发回退明细", "Tier 4 fallback breakdown")}</summary>
        <DataTable dense rows={usage.fallbackCalls.byPurpose} rowKey={row => `${row.purpose}|${row.fallbackFrom ?? ""}|${row.reason ?? ""}`} columns={[
          { key: "purpose", role: "primary", label: tr("用途", "Purpose"), render: row => <span className="font-mono text-ui-caption">{row.purpose}</span> },
          { key: "from", label: tr("溢出前路线", "Overflow from"), render: row => row.fallbackFrom ?? "—" },
          { key: "reason", label: tr("原因", "Reason"), render: row => row.reason ?? "—" },
          { key: "calls", label: tr("调用次数", "Calls"), align: "right", render: row => num(row.calls) },
          { key: "cost", label: tr("费用（USD）", "Cost (USD)"), align: "right", render: row => `$${num(row.costUsd, 6)}` },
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
      title={tr("模型与用量", "Models and usage")}
      subtitle={tr("每项能力当前用哪个模型、来自哪里（后台切换 > 环境变量 > 代码默认），以及近期的成功率、耗时与费用。切换只影响之后的新任务，已有结果不重算。", "Review routes, overrides, reliability, latency and costs. Model changes apply to new tasks.")}
      actions={<FilterChips param="days" options={[{ value: "1", label: tr("24 小时", "24 hours") }, { value: "", label: tr("7 天", "7 days") }, { value: "30", label: tr("30 天", "30 days") }]} />}
    >
      <div className="grid grid-cols-1 gap-5">
        <Operators overview={m.operators} />
        {m.openrouterPaid && <OpenRouterPaidUsage usage={m.openrouterPaid} />}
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
                  tone="accent"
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
                    { key: "m", role: "primary", label: tr("模型", "Model"), render: (u) => <span title={u.model ?? undefined} className="block font-mono text-ui-caption break-words @5xl:max-w-[190px]">{u.model}{(u.fortytwo || (m.cloudflare && u.translation)) && <small className="block text-ink-3">{u.service}</small>}</span> },
                    { key: "v", label: tr("提示版本", "Prompt version"), render: (u) => <span title={u.promptVersion ?? undefined} className="block max-w-[136px] truncate font-mono text-ui-caption-md text-ink-3">{u.promptVersion ?? "—"}</span> },
                    { key: "p", label: tr("用途", "Purpose"), render: (u) => <span title={u.purpose} className="block max-w-[128px] truncate font-mono text-ui-caption-md text-ink-3">{u.purpose}</span> },
                    { key: "c", label: tr("调用", "Calls"), align: "right", render: (u) => <span className="whitespace-nowrap">{num(u.calls)}</span> },
                    {
                      key: "ok",
                      label: tr("成功率", "Success rate"),
                      align: "right",
                      render: (u) => {
                        const rate = u.calls ? u.ok / u.calls : 0;
                        return <span className={`whitespace-nowrap ${rate < 0.95 ? "text-hot" : ""}`} title={tr(`失败 ${u.failed} · 结果未知 ${u.unknown}`, `Failed ${u.failed} · Unknown ${u.unknown}`)}>{`${Math.round(rate * 1000) / 10}%`}</span>;
                      },
                    },
                    { key: "l", label: tr("耗时 p50 / p95", "Latency p50 / p95"), align: "right", render: (u) => <span className="whitespace-nowrap">{`${secs(u.p50)} / ${secs(u.p95)}`}</span> },
                    { key: "t", label: tr("输入 / 输出 token", "Input / output tokens"), align: "right", render: (u) => <span className="whitespace-nowrap">{`${num(u.tokensIn)} / ${num(u.tokensOut)}`}</span> },
                    ...(c.usage.some(u => u.fortytwo) ? [
                      { key: "ft-cache", label: tr("缓存 / 未缓存输入", "Cached / uncached input"), align: "right" as const, render: (u: Usage) => <span className="whitespace-nowrap">{u.fortytwo ? `${num(u.fortytwo.cachedInputTokens)} / ${num(u.fortytwo.uncachedInputTokens)}` : "—"}</span> },
                      { key: "ft-total", label: tr("推理 / 总 token", "Reasoning / total tokens"), align: "right" as const, render: (u: Usage) => <span className="whitespace-nowrap">{u.fortytwo ? `${num(u.fortytwo.reasoningTokens)} / ${num(u.fortytwo.totalTokens)}` : "—"}</span> },
                    ] : []),
                    ...(m.cloudflare && c.usage.some(u => u.translation) ? [
                      { key: "tt", label: tr("推理 / 总 token", "Reasoning / total tokens"), align: "right" as const, render: (u: Usage) => <span className="whitespace-nowrap">{num(u.translation?.reasoningTokens)} / {num(u.translation?.totalTokens)}</span> },
                      { key: "batch", label: tr("译成 / 平均批次 / 切换", "Translated / avg batch / failovers"), align: "right" as const, render: (u: Usage) => <span className="whitespace-nowrap">{num(u.translation?.translated)} / {num(u.translation?.averageBatch, 1)} / {num(u.translation?.failovers)}</span> },
                      { key: "neurons", label: tr("Neurons · 本地估算", "Neurons · local estimate"), align: "right" as const, render: (u: Usage) => <span className="whitespace-nowrap">{num(u.translation?.neurons, 1)}</span> },
                    ] : []),
                    {
                      key: "$",
                      label: tr("费用", "Cost"),
                      align: "right",
                      render: (u) => u.fortytwo ? u.actualCost === null ? <span className="whitespace-nowrap">{tr("待核对", "Awaiting review")}</span> : (
                        <span className="whitespace-nowrap" title={tr(`已有 ${u.fortytwo.billedCalls} 笔费用记录`, `${u.fortytwo.billedCalls} billed calls`)}>${num(u.actualCost, 6)}</span>
                      ) : u.actualCost !== null ? (
                          <span className="whitespace-nowrap">{`${money(u.actualCost, u.currency ?? undefined)}${u.currency && u.currency !== "CNY" ? ` ${u.currency}` : ""}`}</span>
                        ) : u.estimate ? (
                          <span className="whitespace-nowrap" title={tr("按用量 × 单价推算", "Estimated from usage × price")}>≈ {money(u.estimate.amount, u.estimate.currency)}{u.estimate.currency !== "CNY" ? ` ${u.estimate.currency}` : ""}</span>
                        ) : (
                          u.service === "cloudflare" ? <span className="whitespace-nowrap">{tr("未提供", "Unavailable")}</span> : <Unpriced />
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

      <div className="mt-5">
        <Card title={tr("切换记录", "Model changes")} pad={false}>
          {m.history.length ? (
            <DataTable
              dense
              initialLimit={10}
              rows={m.history}
              rowKey={(h) => String(h.id)}
              columns={[
                { key: "at", label: tr("时间", "Time"), render: (h) => <span className="num whitespace-nowrap">{stamp(h.at)}</span> },
                { key: "c", role: "primary", label: tr("能力", "Capability"), render: (h) => labelOf(h.subject) },
                { key: "m", role: "block", label: tr("变化", "Change"), render: (h) => <span className="font-mono text-ui-caption break-words">{h.before?.model ?? "—"} → {h.after?.model ?? "—"}</span> },
                { key: "r", role: "block", label: tr("原因", "Reason"), render: (h) => (h.reason ? <span className="text-ink-3">{h.reason}</span> : null) },
                { key: "a", label: tr("操作人", "Actor"), render: (h) => h.actor },
              ]}
            />
          ) : (
            <Empty>{tr("还没有在后台切换过模型", "No admin model changes yet")}</Empty>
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
