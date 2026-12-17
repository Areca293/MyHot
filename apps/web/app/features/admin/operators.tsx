import { useAdminT } from "./locale";
import { L, type Text } from "../../lib/i18n";
import { useEffect, useState } from "react";
import type { AdminProviderPrice, AdminProviderQuota, AdminProvidersOverview, AdminProviderUsage, OperatorId } from "@aihot/contracts/admin";
import { useSearchParams } from "react-router";
import { useAdminAction } from "./action";
import { pct, useAdminTime, useAdminFormats } from "./format";
import { Badge, Button, Card, DataTable, Empty, Field, Input, ReasonDialog, Select, Stat } from "./ui";

type Operator = AdminProvidersOverview["providers"][number];
const NAMES: Record<OperatorId, Text> = {
  fortytwo: "Fortytwo", openrouter: "OpenRouter", gemini: "Google Gemini", cloudflare: "Cloudflare Workers AI",
  groq: "Groq", openrouter_paid: L("OpenRouter 付费兜底", "OpenRouter Paid"), llm: L("直连 LLM", "Direct LLM"), weir: "Weir", brightdata: "Bright Data",
};
const COLORS: Record<OperatorId, string> = {
  fortytwo: "#278b8f", openrouter: "#545fbe", gemini: "#3479b7", cloudflare: "#be6c24",
  groq: "#ba526c", openrouter_paid: "#d97706", llm: "#78767a", weir: "#399266", brightdata: "#8b69b1",
};
const BILLING: Record<Operator["billingModel"], Text> = {
  free_rolling: L("免费滚动配额", "Rolling free quota"), free_rpd: L("免费请求与 Token 配额", "Free requests and token quota"), free_neurons: L("每日免费 Neurons", "Daily free Neurons"),
  free_credits: L("每月免费 Credits", "Monthly free Credits"), free_records: L("每月免费 Records", "Monthly free Records"), token: L("按 Token 计费", "Billed by token"),
};

function Costs({ usage }: { usage: AdminProviderUsage }) {
  const { money } = useAdminFormats();
  const tr = useAdminT();
  const amounts = Object.entries(usage.spendByCurrency);
  if (!amounts.length) return <>—</>;
  return <>{amounts.map(([currency, amount]) => (
    <span key={currency} className="block [overflow-wrap:anywhere]">{money(amount.actual, currency)} {tr("实付 · ≈", "Billed · ≈")}{money(amount.estimate, currency)} {tr("估算", "estimate")}</span>
  ))}</>;
}

const QUOTA_LABELS: Record<string, Text> = {
  dailyInput: L("24 小时未缓存输入 Token", "24h uncached input"),
  dailyOutput: L("24 小时输出 Token", "24h output"),
  "Neurons / UTC day": L("当日 Neurons（UTC）", "Neurons / UTC day"),
  "USD / UTC day": L("当日美元预算（UTC）", "Daily USD budget (UTC)"),
  "USD / UTC month": L("本月美元预算（UTC）", "Monthly USD budget (UTC)"),
  "UTC day": L("UTC 当日", "UTC day"),
  Month: L("本月", "Month"),
};

function QuotaBar({ q, now }: { q: AdminProviderQuota; now: number | null }) {
  const { num, money } = useAdminFormats();
  const tr = useAdminT();
  const label = QUOTA_LABELS[q.name] ? tr(QUOTA_LABELS[q.name]!) : q.name;
  const isUsd = q.name.startsWith("USD ");
  const fmt = (value: number) => isUsd ? money(value, "USD") : num(value);
  const used = Math.min(1, q.used / q.limit);
  const held = Math.min(1 - used, q.held / q.limit);
  const reset = q.resetAt && now ? Math.ceil((Date.parse(q.resetAt) - now) / 60_000) : null;
  const resetLabel = reset === null ? "" : reset <= 0 ? tr("正在重置", "Resetting") : reset < 60 ? tr(`${reset} 分钟后重置`, `Resets in ${reset} min`) : tr(`${Math.ceil(reset / 60)} 小时后重置`, `Resets in ${Math.ceil(reset / 60)} h`);
  return <div className="space-y-1">
    <div className="flex flex-wrap justify-between gap-x-2 gap-y-0.5 text-ui-caption">
      <span className="min-w-0 break-words">{label} {q.source === "official" && <span className="text-ink-3">{tr("官方", "Official")}</span>}</span>
      <span className="num shrink-0 text-ink-3">{fmt(q.used)}{q.held > 0 ? tr(` + ${fmt(q.held)} 在途`, ` + ${fmt(q.held)} in flight`) : ""} / {fmt(q.limit)}</span>
    </div>
    <div className="relative flex h-2 overflow-hidden rounded-full bg-bg-sunk" role="meter" aria-label={label}
      aria-valuemin={0} aria-valuemax={q.limit} aria-valuenow={Math.min(q.limit, q.used + q.held)}
      aria-valuetext={`${fmt(q.used)} / ${fmt(q.limit)}`}>
      <span className={used + held >= .9 ? "bg-hot" : used + held >= .7 ? "bg-amber" : "bg-accent"} style={{ width: `${used * 100}%` }} />
      {held > 0 && <span className="text-ink-3" style={{ width: `${held * 100}%`, backgroundImage: "repeating-linear-gradient(135deg,currentColor 0 1px,transparent 1px 4px)" }} />}
      {q.softCap !== null && q.softCap < q.limit && <span className="absolute inset-y-0 w-px bg-ink" style={{ left: `${q.softCap / q.limit * 100}%` }} title={tr(`软上限 ${fmt(q.softCap)}`, `Soft limit ${fmt(q.softCap)}`)} />}
    </div>
    {resetLabel && <p className="text-ui-caption-sm text-ink-3">{resetLabel}</p>}
  </div>;
}

function Official({ operator }: { operator: Operator }) {
  const { money, num } = useAdminFormats();
  const tr = useAdminT();
  const stamp = useAdminTime();
  const { official, runwayHours, priceVerifiedAt } = operator;
  const delayed = official?.status === "delayed";
  const valid = official?.status === "official" || official?.status === "partial";
  return <div className="space-y-1 text-ui-label">
    <p className="text-ink-3">
      {valid ? tr("官方同步", "Official sync") : operator.syncCapability === "official" && !official ? tr("等待官方同步", "Awaiting official sync") : tr("本地账本", "Local ledger")}
      {official?.status === "unavailable" && tr(" · 同步失败", "· Sync failed")}
      {delayed && tr(" · 官方统计有延迟", "· Official data delayed")}
      {official?.checkedAt && ` · ${stamp(official.checkedAt)}`}
    </p>
    {official?.keyLimit && <p>{tr("Key 余额", "Key balance")} {official.keyLimit.limit === null ? tr("无单 Key 上限", "No per-key limit") : money(official.keyLimit.remaining, "USD")}</p>}
    {official?.balances?.map(b => <p key={b.currency} className="num">
      {tr("账户余额", "Account balance")} {money(b.remaining, b.currency)} {b.currency}
      {b.granted !== undefined && tr(` · 赠送 ${money(b.granted, b.currency)} · 充值 ${money(b.toppedUp, b.currency)}`, ` · Granted ${money(b.granted, b.currency)} · Purchased ${money(b.toppedUp, b.currency)}`)}
    </p>)}
    {official?.neurons && <p>{tr("官方当日", "Official usage today")} {num(official.neurons.used, 1)} Neurons · {official.neurons.day} UTC</p>}
    {runwayHours !== null && <p>{tr("按当前消耗估算可用", "Estimated remaining at current rate")} {runwayHours >= 24 ? tr(`${num(runwayHours / 24, 1)} 天`, `${num(runwayHours / 24, 1)} days`) : tr(`${num(runwayHours)} 小时`, `${num(runwayHours)} hours`)}</p>}
    {priceVerifiedAt && <p>{tr("官方 $0 单价核验 ·", "$0 official price verified ·")} {stamp(priceVerifiedAt)}</p>}
    {operator.id === "gemini" && <a className="text-accent hover:underline" href="https://aistudio.google.com/rate-limit" target="_blank" rel="noreferrer">AI Studio Rate Limits</a>}
  </div>;
}

const METRICS = ["Calls", "Fresh tokens", "Cached tokens", "USD spend", "CNY spend", "Neurons", "X credits", "X records"] as const;
type Metric = typeof METRICS[number];
function measure(row: AdminProviderUsage & { provider: OperatorId }, metric: Metric): number {
  switch (metric) {
    case "Calls": return row.calls;
    case "Fresh tokens": return row.tokensFresh;
    case "Cached tokens": return row.tokensCached;
    case "Neurons": return row.neurons;
    case "X credits": return row.provider === "weir" ? row.credits : 0;
    case "X records": return row.provider === "brightdata" ? row.credits : 0;
    default: {
      const spend = row.spendByCurrency[metric === "USD spend" ? "USD" : "CNY"];
      return spend ? spend.actual + spend.estimate : 0;
    }
  }
}

function UsageChart({ overview }: { overview: AdminProvidersOverview }) {
  const { num } = useAdminFormats();
  const tr = useAdminT();
  const [metric, setMetric] = useState<Metric>("Calls");
  const days = new Map<string, { id: OperatorId; value: number }[]>();
  for (const row of overview.dailySeries) {
    const stack = days.get(row.day) ?? [];
    stack.push({ id: row.provider, value: measure(row, metric) });
    days.set(row.day, stack);
  }
  const scale = Math.max(1, ...[...days.values()].map(parts => parts.reduce((total, part) => total + part.value, 0)));
  const slot = 552 / Math.max(1, days.size);
  return <Card title={tr("按 UTC 日查看消耗", "Daily usage (UTC)")} right={<Select aria-label={tr("图表指标", "Chart metric")} value={metric} onChange={event => setMetric(event.target.value as Metric)}>
    {METRICS.map(key => <option key={key}>{key}</option>)}
  </Select>}>
    {days.size ? <>
      <svg viewBox="0 0 600 164" role="img" aria-label={metric} className="block w-full text-ink-3">
        <path d="M43 14V138H598" fill="none" stroke="currentColor" opacity=".45" />
        <text x="0" y="20" className="text-ui-caption-sm" fill="currentColor">{num(scale, scale < 10 ? 2 : 0)}</text>
        {[...days].map(([day, parts], i) => {
          let y = 138;
          const x = 44 + i * slot;
          const width = Math.min(38, slot * .7);
          return <g key={day}>
            {parts.filter(part => part.value > 0).map(part => {
              const height = 120 * part.value / scale;
              y -= height;
              return <rect key={part.id} x={x} y={y} width={width} height={height} fill={COLORS[part.id]}>
                <title>{day} · {tr(NAMES[part.id])} · {num(part.value, metric.endsWith("spend") ? 3 : 0)}</title>
              </rect>;
            })}
            {(i === 0 || i === days.size - 1 || i % Math.ceil(days.size / 6) === 0) &&
              <text x={Math.min(x, 566)} y="155" className="text-ui-caption-sm" fill="currentColor">{day.slice(5)}</text>}
          </g>;
        })}
      </svg>
      <div className="flex flex-wrap gap-x-4 gap-y-1 text-ui-caption text-ink-3">
        {overview.providers.filter(provider => provider.period.calls > 0).map(provider => <span key={provider.id}>
          <span className="mr-1 inline-block size-2 rounded-mark" style={{ background: COLORS[provider.id] }} />{tr(NAMES[provider.id])}
        </span>)}
      </div>
    </> : <Empty>{tr("这个时间窗内没有用量记录。", "No usage recorded for this period.")}</Empty>}
  </Card>;
}

const blankPrice: AdminProviderPrice = { model: "", currency: "USD", input: null, cached: null, output: null };
export function Operators({ overview }: { overview: AdminProvidersOverview }) {
  const { num, money } = useAdminFormats();
  const tr = useAdminT();
  const [params, setParams] = useSearchParams();
  const [now, setNow] = useState<number | null>(null);
  const [filter, setFilter] = useState("all");
  const [price, setPrice] = useState<AdminProviderPrice | null>(null);
  const { run, pending } = useAdminAction();
  const stamp = useAdminTime();
  const showUnconfigured = params.get("includeUnconfigured") === "true";
  const { totals, providers } = overview;
  const totalInputs = totals.tokensFresh + totals.tokensCached;
  const ready = providers.some(provider => provider.syncCapability === "official");
  const visible = providers.filter(provider => filter === "all" || (filter === "attention" ? provider.health : !provider.health && provider.configured));
  const maxPurpose = Math.max(1, overview.byPurpose[0]?.calls ?? 0);
  useEffect(() => {
    const update = () => setNow(Date.now());
    update();
    const interval = setInterval(update, 30_000);
    return () => clearInterval(interval);
  }, []);

  const sync = (id?: OperatorId) => run<{ results: { id: OperatorId; status: string }[] }>(
    "POST", id ? `/api/admin/providers/${id}/sync` : "/api/admin/providers/sync", undefined, { label: id ?? "balances" },
  );
  return <section id="operators" className="space-y-4 scroll-mt-4" aria-labelledby="operators-heading">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h2 id="operators-heading" className="text-ui-title font-semibold">{tr("运营商用量与余额", "Operator usage and balances")}</h2>
      <div className="flex flex-wrap items-center gap-2">
        <Select aria-label={tr("运营商健康状态", "Operator health")} className="w-full max-w-full sm:!w-auto" value={filter} onChange={event => setFilter(event.target.value)}>
          <option value="all">{tr("全部状态", "All statuses")}</option><option value="ready">{tr("可用", "Available")}</option><option value="attention">{tr("需要关注", "Needs attention")}</option>
        </Select>
        <Button busy={pending === "balances"} disabled={!ready} onClick={() => void sync()}>{tr("同步官方余额", "Sync official balances")}</Button>
      </div>
    </div>
    <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
      <Stat label={tr("请求", "Requests")} value={num(totals.calls)} />
      <Stat label={tr("提示词缓存命中率", "Prompt cache hit rate")} value={totalInputs ? pct(totals.tokensCached / totalInputs) : "—"} />
      <Stat label={tr("实付与估算", "Billed and estimated")} value={<Costs usage={totals} />} />
      <Stat label={tr("Cloudflare 按公开单价折算", "Cloudflare at list price")} value={money(totals.neurons * .011 / 1000, "USD")} />
    </div>
    <div className={visible.length > 1 ? "columns-1 gap-3 lg:columns-2" : "space-y-3"}>
      {visible.map(provider => <div key={provider.id} className="mb-3 break-inside-avoid p-px"><Card title={tr(NAMES[provider.id])}
        right={provider.syncCapability === "official" ? <Button size="sm" tone="accent" busy={pending === provider.id} onClick={() => void sync(provider.id)}>{tr("同步", "Sync")}</Button> : undefined}>
        <div className="mb-3 flex flex-wrap items-center gap-2">
          {provider.tier !== null && <Badge>{tr("第", "Tier ")} {provider.tier} {tr("梯队", " ")}</Badge>}
          <Badge tone={provider.billingModel === "token" ? "warn" : "muted"}>{tr(BILLING[provider.billingModel])}</Badge>
          <Badge tone={provider.health ? "warn" : provider.configured ? "ok" : "muted"}>
            {provider.health || (provider.configured ? tr("已配置", "Configured") : tr("未配置", "Unconfigured"))}
          </Badge>
        </div>
        {!!provider.models?.length && <div className="mb-3 space-y-1">
          <div className="text-ui-caption text-ink-3">{tr("已接入模型", "Configured models")}</div>
          <div className="flex flex-wrap gap-1.5">
            {provider.models.map(model => (
              <span
                key={`${model.role}:${model.id}`}
                title={model.role}
                className={`inline-flex max-w-full items-center gap-1 rounded-mark border px-1.5 py-0.5 font-mono text-ui-caption-sm [overflow-wrap:anywhere] ${model.active ? "border-line bg-bg-sunk text-ink" : "border-line/60 bg-surface text-ink-4"}`}
              >
                {model.id}
                {model.vision && <span className="font-sans text-ink-3">· {tr("文本+看图", "text+vision")}</span>}
                {model.fallbackOnly && <span className="font-sans text-ink-3">· {tr("溢出兜底", "overflow")}</span>}
                {!model.active && <span className="font-sans text-ink-4">· {tr("未启用", "off")}</span>}
              </span>
            ))}
          </div>
        </div>}
        {provider.configured && <>
          <Official operator={provider} />
          {provider.quotas.length > 0 && <div className="my-4 space-y-3">
            {provider.quotas.map(q => <QuotaBar key={`${q.source}:${q.name}`} q={q} now={now} />)}
          </div>}
          {provider.id === "llm" && provider.billingModel === "token" && <div className="mt-4 space-y-2 border-t border-line pt-3 text-ui-caption">
            {provider.tariff.map(tariff => <div key={`${tariff.model}:${tariff.currency}`} className="flex flex-wrap items-center justify-between gap-2">
              <span className="min-w-0 break-words">{tariff.model || tr("默认", "Default")} {tr("· 每百万 Token 输入", "· Per million tokens: input")} {money(tariff.input, tariff.currency)} {tr("/ 缓存", "/ cache")} {money(tariff.cached, tariff.currency)} {tr("/ 输出", "/ output")} {money(tariff.output, tariff.currency)}</span>
              <Button size="sm" tone="secondary" onClick={() => setPrice(tariff)}>{tr("编辑", "Edit")}</Button>
            </div>)}
            <Button size="sm" tone="secondary" onClick={() => setPrice(blankPrice)}>{provider.tariff.length ? tr("添加单价", "Add prices") : tr("编辑单价", "Edit prices")}</Button>
          </div>}
        </>}
      </Card></div>)}
    </div>
    {!visible.length && <Empty>{tr("当前筛选没有运营商。", "No operators match this filter.")}</Empty>}
    <Button tone="ghost" aria-expanded={showUnconfigured} onClick={() => setParams(current => {
      const next = new URLSearchParams(current);
      if (showUnconfigured) next.delete("includeUnconfigured"); else next.set("includeUnconfigured", "true");
      return next;
    }, { preventScrollReset: true })}>{showUnconfigured ? tr("隐藏未配置运营商", "Hide unconfigured operators") : tr("显示未配置运营商", "Show unconfigured operators")}</Button>
    <UsageChart overview={overview} />
    <Card title={tr("按处理环节", "Usage by stage")} pad={false}>
      <DataTable dense initialLimit={12} rows={overview.byPurpose} rowKey={row => row.purpose} columns={[
        { key: "purpose", role: "primary", label: tr("环节", "Stage"), render: row => <span className="font-mono text-ui-caption">{row.purpose}</span> },
        { key: "calls", label: tr("请求", "Requests"), render: row => <div className="min-w-20"><span className="num">{num(row.calls)}</span><div className="h-1 rounded-full bg-accent" style={{ width: `${100 * row.calls / maxPurpose}%` }} /></div> },
        { key: "tokens", label: tr("未缓存 / 缓存 / 输出", "Uncached / cached / output"), render: row => `${num(row.tokensFresh)} / ${num(row.tokensCached)} / ${num(row.tokensOut)}` },
        { key: "cost", label: tr("费用", "Cost"), render: row => <Costs usage={row} /> },
      ]} />
    </Card>
    <Card title={tr("限流、故障与切换", "Rate limits, incidents and failovers")} pad={false}>
      <DataTable dense initialLimit={10} rows={overview.recentEvents} rowKey={row => `${row.at}:${row.provider}:${row.model}:${row.detail}`} columns={[
        { key: "at", label: tr("时间", "Time"), render: row => <span className="num whitespace-nowrap">{stamp(row.at)}</span> },
        { key: "provider", role: "primary", label: tr("运营商", "Operator"), render: row => tr(NAMES[row.provider]) },
        { key: "kind", role: "status", label: tr("类型", "Type"), render: row => <Badge tone={row.kind === "rate_limit" ? "warn" : row.kind === "fallback" ? "info" : "bad"}>{row.kind}</Badge> },
        { key: "detail", role: "block", label: tr("详情", "Details"), render: row => (row.detail ? <span className="break-words">{row.detail}</span> : null) },
      ]} />
    </Card>
    <ReasonDialog open={price !== null} title={tr("编辑直连模型单价", "Edit direct model pricing")} confirmLabel={tr("保存单价", "Save prices")} reasonMode="none" busy={pending === "tariff"}
      onClose={() => setPrice(null)}
      onSubmit={async () => price !== null && (await run("PUT", "/api/admin/prices/llm", price, { label: "tariff", success: tr("单价已保存", "Prices saved") })) !== null}>
      {price && <>
        <Field label={tr("模型（留空表示默认）", "Model (blank for default)")}><Input value={price.model} onChange={e => setPrice({ ...price, model: e.target.value })} /></Field>
        <Field label={tr("币种", "Currency")}><Select value={price.currency} onChange={e => setPrice({ ...price, currency: e.target.value as AdminProviderPrice["currency"] })}>
          <option>USD</option><option>CNY</option>
        </Select></Field>
        {(["input", "cached", "output"] as const).map((field, i) => <Field key={field} label={tr(`${[tr("输入", "Input"), tr("缓存", "Cache"), tr("输出", "Output")][i]} / 百万 Token`, `${[tr("输入", "Input"), tr("缓存", "Cache"), tr("输出", "Output")][i]} per million tokens`)}>
          <Input type="number" step="0.000001" min="0" value={price[field] ?? ""} onChange={e => setPrice({ ...price, [field]: e.target.value === "" ? null : Number(e.target.value) })} />
        </Field>)}
      </>}
    </ReasonDialog>
  </section>;
}
