import { useSearchParams } from "react-router";
import { SOURCE_WINDOWS, type AdminSourceMetrics, type AdminSourceRow, type AdminSourceTrend, type SourceWindow } from "@aihot/contracts/admin";
import { Link } from "../../lib/link";
import { num, pct } from "./format";
import { Card, Empty, FilterChips } from "./ui";

const teal = "#27858a";
const rose = "#bd5572";
const amber = "#af702c";
const blue = "#527ab6";

export function SourceWindowPicker() {
  return <FilterChips param="window" resets={["page"]} options={SOURCE_WINDOWS.map(window => ({ value: window === "7d" ? "" : window, label: window === "all" ? "全部历史" : window }))} />;
}

export function FetchRing({ metrics }: { metrics: AdminSourceMetrics }) {
  const { fetches: f, rates } = metrics;
  const info = `成功 ${f.ok}（304 ${f.notModified}） · 单源失败 ${f.failed} · 运营商故障 ${f.providerFailed} · 预算 ${f.budget} · 详情失败 ${f.detailFailures}/${f.detailAttempts}`;
  const success = rates.success ?? 0;
  return <span title={info} className="inline-flex items-center gap-1.5 whitespace-nowrap text-ui-label">
    <svg viewBox="0 0 24 24" className="size-6" role="img" aria-label={info}>
      <circle cx="12" cy="12" r="9" fill="none" stroke="currentColor" opacity=".18" strokeWidth="3" />
      <circle cx="12" cy="12" r="9" fill="none" stroke={success < .8 ? rose : teal} strokeWidth="3" pathLength="1"
        strokeDasharray={`${success} 1`} transform="rotate(-90 12 12)" />
    </svg>
    <span className="num">{pct(rates.success, 0)}</span>
  </span>;
}

const bands = [teal, blue, amber, rose];

export function SourceFunnel({ metrics: { funnel: f } }: { metrics: AdminSourceMetrics }) {
  const values = [f.ingested, f.prefilterPassed, f.pool, f.selected];
  const labels = ["入库", "预筛通过", "入池", "精选"];
  return <div className="grid min-w-32 grid-cols-4 gap-1" title={values.map((value, i) => `${labels[i]} ${value}`).join(" · ")}>
    {values.map((value, index) => <div key={index} className="num text-ui-caption text-ink-3">
      <span className="sr-only">{labels[index]} </span>{num(value)}
      <div className="mt-1 h-1.5 rounded-full bg-bg-sunk">
        <div className="h-full rounded-full" style={{ backgroundColor: bands[index], width: `${100 * value / Math.max(1, ...values)}%` }} />
      </div>
    </div>)}
  </div>;
}

export function SourceScatter({ rows }: { rows: AdminSourceRow[] }) {
  const [params] = useSearchParams();
  const signal = params.get("mode") === "hot_signal";
  const dots = rows.filter(row => row.metrics.rates.success !== null &&
    (signal ? row.participation_mode === "hot_signal" : row.participation_mode === "editorial" && row.metrics.funnel.ingested > 0));
  const top = signal ? Math.max(1, ...dots.map(row => row.metrics.contribution.stories))
    : Math.max(.05, ...dots.map(row => row.metrics.rates.selected ?? 0));
  return <details className="mb-4 rounded-card border border-line bg-surface px-4 py-3">
    <summary className="cursor-pointer font-medium">信源质量四象限</summary>
    {!dots.length ? <Empty>这个时间窗内，当前页没有抓取和产出样本。</Empty> :
      <svg viewBox="0 0 600 230" role="img" aria-label="按单源抓取成功率和产出分布的信源" className="mx-auto mt-3 block w-full max-w-3xl text-ink-3">
        <rect x="54" y="13" width="528" height="174" fill="currentColor" opacity=".07" rx="3" />
        <path d="M54 100H582 M476 13V187" fill="none" stroke="currentColor" opacity=".42" strokeDasharray="4 4" />
        <text x="54" y="207" fill="currentColor" className="text-ui-caption-sm">0%</text>
        <text x="465" y="207" fill="currentColor" className="text-ui-caption-sm">80%</text>
        <text x="550" y="207" fill="currentColor" className="text-ui-caption-sm">100%</text>
        <text x="243" y="225" fill="currentColor" className="text-ui-caption-sm">单源成功率</text>
        <text x="3" y="22" fill="currentColor" className="text-ui-caption-sm">{signal ? `${top} 个热点` : pct(top, 0)}</text>
        {dots.map(row => {
          const m = row.metrics;
          const output = signal ? m.contribution.stories : (m.rates.selected ?? 0);
          const fill = row.health === "failing" ? rose : row.tier === "T1" ? teal : row.health === "degraded" ? amber : blue;
          return <Link key={row.id} to={sourcePath(row.id, params.get("window") as SourceWindow | null)}
            aria-label={`${row.name}，入库 ${m.funnel.ingested}，精选 ${m.funnel.selected}`}>
            <circle cx={54 + (m.rates.success ?? 0) * 528} cy={187 - output / top * 174}
              r={Math.min(11, 3.5 + Math.log1p(m.funnel.ingested))} fill={fill} fillOpacity=".75" stroke="var(--color-bg)" strokeWidth="1">
              <title>{row.name} · 成功 {pct(m.rates.success)} · {signal ? `热点 ${output}` : `精选率 ${pct(output)}`} · 入库 {m.funnel.ingested} / 预筛 {m.funnel.prefilterPassed} / 入池 {m.funnel.pool} / 精选 {m.funnel.selected}</title>
            </circle>
          </Link>;
        })}
      </svg>}
  </details>;
}

export function sourcePath(id: string, window: SourceWindow | null) {
  return `/admin/sources/${encodeURIComponent(id)}${window && window !== "7d" ? `?window=${window}` : ""}`;
}

export function SourceQualityDetail({ metrics: m, trend }: { metrics: AdminSourceMetrics; trend: AdminSourceTrend[] }) {
  const f = m.funnel;
  const steps = [
    { label: "发现", count: m.contribution.discoveries }, { label: "入库", count: f.ingested },
    { label: "预筛通过", count: f.prefilterPassed }, { label: "入池", count: f.pool }, { label: "精选", count: f.selected },
  ];
  const maxFetch = Math.max(1, ...trend.map(d => d.ok + d.failed + d.providerFailed));
  const maxItems = Math.max(1, ...trend.map(d => d.ingested));
  return <div className="mb-5 grid gap-3">
    <Card title="信源转化" right={<SourceWindowPicker />}>
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-5">
        {steps.map(step => <div key={step.label} className="border-l-2 border-accent/40 pl-2">
          <div className="text-ui-label text-ink-3">{step.label}</div>
          <div className="num text-ui-heading-sm font-semibold">{num(step.count)}</div>
        </div>)}
      </div>
      <div className="mt-4 flex flex-wrap items-center gap-x-4 gap-y-2 text-ui-caption text-ink-3">
        <FetchRing metrics={m} />
        <span>预筛通过率 {pct(m.rates.prefilterPass)} · 已跳过 {num(f.skipped)} · 待处理 {num(f.pending)}</span>
        <span>抓取平均耗时 {m.fetches.averageMs === null ? "—" : `${num(m.fetches.averageMs)} ms`}</span>
      </div>
      {m.rates.exclusive !== null && <div className="mt-3">
        <div className="flex justify-between gap-2 text-ui-caption"><span>独家首发 {pct(m.rates.exclusive)}</span><span>重复发现 {num(m.contribution.duplicateDiscoveries)}</span></div>
        <div className="mt-1 h-2 rounded-full bg-bg-sunk">
          <div className="h-full rounded-full bg-accent" style={{ width: `${m.rates.exclusive * 100}%` }} />
        </div>
      </div>}
    </Card>
    <Card title="近 30 天趋势（北京时间）">
      <div className="text-ui-caption text-ink-3">上层为采集成功、单源失败和运营商故障，下层为入库、预筛通过和精选。</div>
      <svg viewBox="0 0 600 177" role="img" aria-label="近 30 天采集与编辑转化柱图" className="mt-2 block w-full text-ink-3">
        <path d="M0 70H600 M0 146H600" stroke="currentColor" opacity=".4" />
        {trend.map((day, i) => {
          const x = i * 20 + 4;
          const ok = day.ok / maxFetch * 64;
          const single = day.failed / maxFetch * 64;
          const provider = day.providerFailed / maxFetch * 64;
          return <g key={day.day}>
            <title>{day.day} · 采集成功 {day.ok} · 单源失败 {day.failed} · 运营商故障 {day.providerFailed} · 入库 {day.ingested} · 预筛通过 {day.prefilterPassed} · 精选 {day.selected}</title>
            <rect x={x} y={70 - ok} width="12" height={ok} fill={teal} />
            <rect x={x} y={70 - ok - single} width="12" height={single} fill={rose} />
            <rect x={x} y={70 - ok - single - provider} width="12" height={provider} fill={amber} />
            <rect x={x} y={146 - day.ingested * 64 / maxItems} width="12" height={day.ingested * 64 / maxItems} fill={blue} opacity=".35" />
            <rect x={x + 2} y={146 - day.prefilterPassed * 64 / maxItems} width="8" height={day.prefilterPassed * 64 / maxItems} fill={blue} />
            <rect x={x + 4} y={146 - day.selected * 64 / maxItems} width="4" height={day.selected * 64 / maxItems} fill={teal} />
            {i % 7 === 0 && <text x={x - 3} y="163" fill="currentColor" className="text-ui-caption-sm">{day.day.slice(5)}</text>}
          </g>;
        })}
      </svg>
    </Card>
  </div>;
}
