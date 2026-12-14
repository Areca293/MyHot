import { useEffect, useState } from "react";
import type { AdminProviderPrice, AdminProviderQuota, AdminProvidersOverview, AdminProviderUsage, OperatorId } from "@aihot/contracts/admin";
import { useSearchParams } from "react-router";
import { useAdminAction } from "./action";
import { money, num, pct, useAdminTime } from "./format";
import { Badge, Button, Card, DataTable, Empty, Field, Input, ReasonDialog, Select, Stat } from "./ui";

type Operator = AdminProvidersOverview["providers"][number];
const NAMES: Record<OperatorId, string> = {
  fortytwo: "Fortytwo", openrouter: "OpenRouter", gemini: "Google Gemini", cloudflare: "Cloudflare Workers AI",
  groq: "Groq", llm: "直连 LLM", weir: "Weir", brightdata: "Bright Data",
};
const COLORS: Record<OperatorId, string> = {
  fortytwo: "#278b8f", openrouter: "#545fbe", gemini: "#3479b7", cloudflare: "#be6c24",
  groq: "#ba526c", llm: "#78767a", weir: "#399266", brightdata: "#8b69b1",
};
const BILLING: Record<Operator["billingModel"], string> = {
  free_rolling: "免费滚动配额", free_rpd: "免费请求与 Token 配额", free_neurons: "每日免费 Neurons",
  free_credits: "每月免费 Credits", free_records: "每月免费 Records", token: "按 Token 计费",
};

function Costs({ usage }: { usage: AdminProviderUsage }) {
  const amounts = Object.entries(usage.spendByCurrency);
  if (!amounts.length) return <>—</>;
  return <>{amounts.map(([currency, amount]) => (
    <span key={currency} className="block whitespace-nowrap">{money(amount.actual, currency)} 实付 · ≈{money(amount.estimate, currency)} 估算</span>
  ))}</>;
}

function QuotaBar({ q, now }: { q: AdminProviderQuota; now: number | null }) {
  const used = Math.min(1, q.used / q.limit);
  const held = Math.min(1 - used, q.held / q.limit);
  const reset = q.resetAt && now ? Math.ceil((Date.parse(q.resetAt) - now) / 60_000) : null;
  const resetLabel = reset === null ? "" : reset <= 0 ? "正在重置" : reset < 60 ? `${reset} 分钟后重置` : `${Math.ceil(reset / 60)} 小时后重置`;
  return <div className="space-y-1">
    <div className="flex flex-wrap justify-between gap-x-2 text-ui-caption">
      <span>{q.name} {q.source === "official" && <span className="text-ink-3">官方</span>}</span>
      <span className="num text-ink-3">{num(q.used)}{q.held > 0 ? ` + ${num(q.held)} 在途` : ""} / {num(q.limit)}</span>
    </div>
    <div className="relative flex h-2 overflow-hidden rounded-full bg-bg-sunk" role="meter" aria-label={q.name}
      aria-valuemin={0} aria-valuemax={q.limit} aria-valuenow={Math.min(q.limit, q.used + q.held)}
      aria-valuetext={`${num(q.used)} / ${num(q.limit)}`}>
      <span className={used + held >= .9 ? "bg-hot" : used + held >= .7 ? "bg-amber" : "bg-accent"} style={{ width: `${used * 100}%` }} />
      {held > 0 && <span className="text-ink-3" style={{ width: `${held * 100}%`, backgroundImage: "repeating-linear-gradient(135deg,currentColor 0 1px,transparent 1px 4px)" }} />}
      {q.softCap !== null && q.softCap < q.limit && <span className="absolute inset-y-0 w-px bg-ink" style={{ left: `${q.softCap / q.limit * 100}%` }} title={`软上限 ${num(q.softCap)}`} />}
    </div>
    {resetLabel && <p className="text-ui-caption-sm text-ink-3">{resetLabel}</p>}
  </div>;
}

function Official({ operator }: { operator: Operator }) {
  const stamp = useAdminTime();
  const { official, runwayHours, priceVerifiedAt } = operator;
  const delayed = official?.status === "delayed";
  const valid = official?.status === "official" || official?.status === "partial";
  return <div className="space-y-1 text-ui-label">
    <p className="text-ink-3">
      {valid ? "官方同步" : operator.syncCapability === "official" && !official ? "等待官方同步" : "本地账本"}
      {official?.status === "unavailable" && " · 同步失败"}
      {delayed && " · 官方统计有延迟"}
      {official?.checkedAt && ` · ${stamp(official.checkedAt)}`}
    </p>
    {official?.keyLimit && <p>Key 余额 {official.keyLimit.limit === null ? "无单 Key 上限" : money(official.keyLimit.remaining, "USD")}</p>}
    {official?.balances?.map(b => <p key={b.currency} className="num">
      账户余额 {money(b.remaining, b.currency)} {b.currency}
      {b.granted !== undefined && ` · 赠送 ${money(b.granted, b.currency)} · 充值 ${money(b.toppedUp, b.currency)}`}
    </p>)}
    {official?.neurons && <p>官方当日 {num(official.neurons.used, 1)} Neurons · {official.neurons.day} UTC</p>}
    {runwayHours !== null && <p>按当前消耗估算可用 {runwayHours >= 24 ? `${num(runwayHours / 24, 1)} 天` : `${num(runwayHours)} 小时`}</p>}
    {priceVerifiedAt && <p>官方 $0 单价核验 · {stamp(priceVerifiedAt)}</p>}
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
  const [metric, setMetric] = useState<Metric>("Calls");
  const days = new Map<string, { id: OperatorId; value: number }[]>();
  for (const row of overview.dailySeries) {
    const stack = days.get(row.day) ?? [];
    stack.push({ id: row.provider, value: measure(row, metric) });
    days.set(row.day, stack);
  }
  const scale = Math.max(1, ...[...days.values()].map(parts => parts.reduce((total, part) => total + part.value, 0)));
  const slot = 552 / Math.max(1, days.size);
  return <Card title="按 UTC 日查看消耗" right={<Select aria-label="图表指标" value={metric} onChange={event => setMetric(event.target.value as Metric)}>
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
                <title>{day} · {NAMES[part.id]} · {num(part.value, metric.endsWith("spend") ? 3 : 0)}</title>
              </rect>;
            })}
            {(i === 0 || i === days.size - 1 || i % Math.ceil(days.size / 6) === 0) &&
              <text x={Math.min(x, 566)} y="155" className="text-ui-caption-sm" fill="currentColor">{day.slice(5)}</text>}
          </g>;
        })}
      </svg>
      <div className="flex flex-wrap gap-x-4 gap-y-1 text-ui-caption text-ink-3">
        {overview.providers.filter(provider => provider.period.calls > 0).map(provider => <span key={provider.id}>
          <span className="mr-1 inline-block size-2 rounded-mark" style={{ background: COLORS[provider.id] }} />{NAMES[provider.id]}
        </span>)}
      </div>
    </> : <Empty>这个时间窗内没有用量记录。</Empty>}
  </Card>;
}

const blankPrice: AdminProviderPrice = { model: "", currency: "USD", input: null, cached: null, output: null };
export function Operators({ overview }: { overview: AdminProvidersOverview }) {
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
      <h2 id="operators-heading" className="text-ui-title font-semibold">运营商用量与余额</h2>
      <div className="flex items-center gap-2">
        <Select aria-label="运营商健康状态" value={filter} onChange={event => setFilter(event.target.value)}>
          <option value="all">全部状态</option><option value="ready">可用</option><option value="attention">需要关注</option>
        </Select>
        <Button busy={pending === "balances"} disabled={!ready} onClick={() => void sync()}>同步官方余额</Button>
      </div>
    </div>
    <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
      <Stat label="请求" value={num(totals.calls)} />
      <Stat label="提示词缓存命中率" value={totalInputs ? pct(totals.tokensCached / totalInputs) : "—"} />
      <Stat label="实付与估算" value={<Costs usage={totals} />} />
      <Stat label="Cloudflare 按公开单价折算" value={money(totals.neurons * .011 / 1000, "USD")} />
    </div>
    <div className="grid gap-3 lg:grid-cols-2">
      {visible.map(provider => <Card key={provider.id} title={NAMES[provider.id]}
        right={provider.syncCapability === "official" ? <Button busy={pending === provider.id} onClick={() => void sync(provider.id)}>同步</Button> : undefined}>
        <div className="mb-3 flex flex-wrap items-center gap-2">
          {provider.tier !== null && <Badge>第 {provider.tier} 梯队</Badge>}
          <Badge tone={provider.billingModel === "token" ? "warn" : "muted"}>{BILLING[provider.billingModel]}</Badge>
          <Badge tone={provider.health ? "warn" : provider.configured ? "ok" : "muted"}>
            {provider.health || (provider.configured ? "已配置" : "未配置")}
          </Badge>
        </div>
        {provider.configured && <>
          <Official operator={provider} />
          {provider.quotas.length > 0 && <div className="my-4 space-y-3">
            {provider.quotas.map(q => <QuotaBar key={`${q.source}:${q.name}`} q={q} now={now} />)}
          </div>}
          {provider.billingModel === "token" && <div className="mt-4 space-y-2 border-t border-line pt-3 text-ui-caption">
            {provider.tariff.map(tariff => <p key={`${tariff.model}:${tariff.currency}`}>
              {tariff.model || "默认"} · 每百万 Token 输入 {money(tariff.input, tariff.currency)} / 缓存 {money(tariff.cached, tariff.currency)} / 输出 {money(tariff.output, tariff.currency)}
              <Button tone="ghost" onClick={() => setPrice(tariff)}>编辑</Button>
            </p>)}
            <Button tone="ghost" onClick={() => setPrice(blankPrice)}>{provider.tariff.length ? "添加单价" : "编辑单价"}</Button>
          </div>}
        </>}
      </Card>)}
    </div>
    {!visible.length && <Empty>当前筛选没有运营商。</Empty>}
    <Button tone="ghost" aria-expanded={showUnconfigured} onClick={() => setParams(current => {
      const next = new URLSearchParams(current);
      if (showUnconfigured) next.delete("includeUnconfigured"); else next.set("includeUnconfigured", "true");
      return next;
    }, { preventScrollReset: true })}>{showUnconfigured ? "隐藏未配置运营商" : "显示未配置运营商"}</Button>
    <UsageChart overview={overview} />
    <Card title="按处理环节" pad={false} scrollable>
      <DataTable dense rows={overview.byPurpose} rowKey={row => row.purpose} columns={[
        { key: "purpose", label: "环节", render: row => row.purpose },
        { key: "calls", label: "请求", render: row => <div className="min-w-20"><span className="num">{num(row.calls)}</span><div className="h-1 rounded-full bg-accent" style={{ width: `${100 * row.calls / maxPurpose}%` }} /></div> },
        { key: "tokens", label: "未缓存 / 缓存 / 输出", render: row => `${num(row.tokensFresh)} / ${num(row.tokensCached)} / ${num(row.tokensOut)}` },
        { key: "cost", label: "费用", render: row => <Costs usage={row} /> },
      ]} />
    </Card>
    <Card title="限流、故障与切换" pad={false} scrollable>
      <DataTable dense rows={overview.recentEvents} rowKey={row => `${row.at}:${row.provider}:${row.model}:${row.detail}`} columns={[
        { key: "at", label: "时间", render: row => stamp(row.at) },
        { key: "provider", label: "运营商", render: row => NAMES[row.provider] },
        { key: "kind", label: "类型", render: row => row.kind },
        { key: "detail", label: "详情", render: row => row.detail },
      ]} />
    </Card>
    <ReasonDialog open={price !== null} title="编辑直连模型单价" confirmLabel="保存单价" reasonMode="none" busy={pending === "tariff"}
      onClose={() => setPrice(null)}
      onSubmit={async () => price !== null && (await run("PUT", "/api/admin/prices/llm", price, { label: "tariff", success: "单价已保存" })) !== null}>
      {price && <>
        <Field label="模型（留空表示默认）"><Input value={price.model} onChange={e => setPrice({ ...price, model: e.target.value })} /></Field>
        <Field label="币种"><Select value={price.currency} onChange={e => setPrice({ ...price, currency: e.target.value as AdminProviderPrice["currency"] })}>
          <option>USD</option><option>CNY</option>
        </Select></Field>
        {(["input", "cached", "output"] as const).map((field, i) => <Field key={field} label={`${["输入", "缓存", "输出"][i]} / 百万 Token`}>
          <Input type="number" step="0.000001" min="0" value={price[field] ?? ""} onChange={e => setPrice({ ...price, [field]: e.target.value === "" ? null : Number(e.target.value) })} />
        </Field>)}
      </>}
    </ReasonDialog>
  </section>;
}
