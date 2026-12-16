import { useAdminT } from "./locale";
import { SOURCE_WINDOWS, type AdminSourceMetrics, type AdminSourceTrend, type SourceWindow } from "@aihot/contracts/admin";
import { pct, useAdminFormats } from "./format";
import { Card, FilterChips } from "./ui";

const teal = "#27858a";
const rose = "#bd5572";
const amber = "#af702c";
const blue = "#527ab6";

export function SourceWindowPicker() {
  const tr = useAdminT();
  return <FilterChips param="window" resets={["page"]} options={SOURCE_WINDOWS.map(window => ({ value: window === "7d" ? "" : window, label: window === "all" ? tr("全部历史", "All time") : window }))} />;
}

export function FetchRing({ metrics }: { metrics: AdminSourceMetrics }) {
  const tr = useAdminT();
  const { fetches: f, rates } = metrics;
  const info = tr(`成功 ${f.ok}（304 ${f.notModified}） · 单源失败 ${f.failed} · 运营商故障 ${f.providerFailed} · 预算 ${f.budget} · 详情失败 ${f.detailFailures}/${f.detailAttempts}`, `Success ${f.ok} (304: ${f.notModified}) · Source failures ${f.failed} · Operator failures ${f.providerFailed} · Budget stops ${f.budget} · Detail failures ${f.detailFailures}/${f.detailAttempts}`);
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

export function SourceFunnel({ metrics: { funnel: f }, showLabels = false }: { metrics: AdminSourceMetrics; showLabels?: boolean }) {
  const { num } = useAdminFormats();
  const tr = useAdminT();
  const values = [f.ingested, f.prefilterPassed, f.pool, f.selected];
  const fullLabels = [tr("入库", "Ingested"), tr("预筛通过", "Passed screening"), tr("入池", "Eligible"), tr("精选", "Selected")];
  const shortLabels = [tr("入库", "Ingest"), tr("预筛", "Screen"), tr("入池", "Pool"), tr("精选", "Pick")];
  const peak = Math.max(1, ...values);
  return (
    <div
      className={`grid w-full min-w-0 grid-cols-4 ${showLabels ? "gap-2.5" : "gap-1 sm:min-w-28"}`}
      title={values.map((value, i) => `${fullLabels[i]} ${value}`).join(" · ")}
    >
      {values.map((value, index) => (
        <div key={index} className="min-w-0">
          {showLabels ? (
            <div className="flex items-baseline justify-between gap-1 text-ui-caption-md leading-tight">
              <span className="truncate text-ink-4">{shortLabels[index]}</span>
              <span className="num shrink-0 font-medium text-ink-2">{num(value)}</span>
            </div>
          ) : (
            <div className="num text-ui-caption text-ink-3">
              <span className="sr-only">{fullLabels[index]} </span>
              {num(value)}
            </div>
          )}
          <div className="mt-1 h-1.5 rounded-full bg-bg-sunk">
            <div className="h-full rounded-full" style={{ backgroundColor: bands[index], width: `${(100 * value) / peak}%` }} />
          </div>
        </div>
      ))}
    </div>
  );
}

export function sourcePath(id: string, window: SourceWindow | null) {
  return `/admin/sources/${encodeURIComponent(id)}${window && window !== "7d" ? `?window=${window}` : ""}`;
}

export function SourceQualityDetail({ metrics: m, trend }: { metrics: AdminSourceMetrics; trend: AdminSourceTrend[] }) {
  const { num } = useAdminFormats();
  const tr = useAdminT();
  const f = m.funnel;
  const steps = [
    { label: tr("发现", "Discovered"), count: m.contribution.discoveries }, { label: tr("入库", "Ingested"), count: f.ingested },
    { label: tr("预筛通过", "Passed screening"), count: f.prefilterPassed }, { label: tr("入池", "Eligible"), count: f.pool }, { label: tr("精选", "Selected"), count: f.selected },
  ];
  const maxFetch = Math.max(1, ...trend.map(d => d.ok + d.failed + d.providerFailed));
  const maxItems = Math.max(1, ...trend.map(d => d.ingested));
  return <div className="mb-5 grid gap-3">
    <Card title={tr("信源转化", "Source conversion")} right={<SourceWindowPicker />}>
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-5">
        {steps.map(step => <div key={step.label} className="border-l-2 border-accent/40 pl-2">
          <div className="text-ui-label text-ink-3">{step.label}</div>
          <div className="num text-ui-heading-sm font-semibold">{num(step.count)}</div>
        </div>)}
      </div>
      <div className="mt-4 flex flex-wrap items-center gap-x-4 gap-y-2 text-ui-caption text-ink-3">
        <FetchRing metrics={m} />
        <span>{tr("预筛通过率", "Screening pass rate")} {pct(m.rates.prefilterPass)} {tr("· 已跳过", "· Skipped")} {num(f.skipped)} {tr("· 待处理", "· Pending")} {num(f.pending)}</span>
        <span>{tr("抓取平均耗时", "Average fetch duration")} {m.fetches.averageMs === null ? "—" : `${num(m.fetches.averageMs)} ms`}</span>
      </div>
      {m.rates.exclusive !== null && <div className="mt-3">
        <div className="flex justify-between gap-2 text-ui-caption"><span>{tr("独家首发", "Exclusive first reports")} {pct(m.rates.exclusive)}</span><span>{tr("重复发现", "Duplicate discoveries")} {num(m.contribution.duplicateDiscoveries)}</span></div>
        <div className="mt-1 h-2 rounded-full bg-bg-sunk">
          <div className="h-full rounded-full bg-accent" style={{ width: `${m.rates.exclusive * 100}%` }} />
        </div>
      </div>}
    </Card>
    <Card title={tr("近 30 天趋势（北京时间）", "Last 30 days (Beijing time)")}>
      <div className="text-ui-caption text-ink-3">{tr("上层为采集成功、单源失败和运营商故障，下层为入库、预筛通过和精选。", "Fetch results above and editorial conversion below.")}</div>
      <svg viewBox="0 0 600 177" role="img" aria-label={tr("近 30 天采集与编辑转化柱图", "Fetch results and editorial conversion for the last 30 days")} className="mt-2 block w-full text-ink-3">
        <path d="M0 70H600 M0 146H600" stroke="currentColor" opacity=".4" />
        {trend.map((day, i) => {
          const x = i * 20 + 4;
          const ok = day.ok / maxFetch * 64;
          const single = day.failed / maxFetch * 64;
          const provider = day.providerFailed / maxFetch * 64;
          return <g key={day.day}>
            <title>{day.day} {tr("· 采集成功", "· Fetched")} {day.ok} {tr("· 单源失败", "· Source failures")} {day.failed} {tr("· 运营商故障", "· Operator failures")} {day.providerFailed} {tr("· 入库", "· Ingested")} {day.ingested} {tr("· 预筛通过", "· Passed screening")} {day.prefilterPassed} {tr("· 精选", "· Selected")} {day.selected}</title>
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
