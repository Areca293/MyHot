import { sourceTagLabel } from "@aihot/contracts/taxonomy";
import { SOURCE_TAGS } from "@aihot/industry/taxonomy";
import { DomainBadges, DomainOptions } from "../../features/admin/taxonomy";
import { useAdminLocale, useAdminT } from "../../features/admin/locale";
import { L } from "../../lib/i18n";
import { SITE } from "@aihot/site";
import { Form, useSearchParams } from "react-router";
import { useState } from "react";
import type { Route } from "./+types/sources";
import type { AdminSources } from "@aihot/contracts/admin";
import { SELECTION } from "@aihot/industry/selection";
import { adminGet } from "../../lib/admin.server";
import { pct, useAdminFormats } from "../../features/admin/format";
import { HEALTH_LABEL, KIND_LABEL, MODE_LABEL, TIER_LABEL } from "../../features/admin/labels";
import { AdminPage, Badge, Button, ButtonLink, Card, Dot, Empty, FilterChips, healthTone, Input, Pager, ReasonDialog, Select, Stat, Time } from "../../features/admin/ui";
import { FetchRing, SourceFunnel, SourceWindowPicker, sourcePath } from "../../features/admin/source-quality";
import { useAdminAction } from "../../features/admin/action";
import { Link, useNavigate } from "../../lib/link";



export async function loader({ request }: Route.LoaderArgs) {
  const url = new URL(request.url);
  return adminGet<AdminSources>(request, `/api/admin/sources${url.search}`);
}

export const meta: Route.MetaFunction = () => [{ title: `Sources · ${SITE.name} Admin` }];

const ACTIONS = { pause: L("批量暂停", "Pause selected"), enable: L("批量恢复", "Resume selected"), editorial: L("切换到编辑信源", "Set to Editorial"), hot_signal: L("切换到热点信号", "Set to Trending signals"), isolated: L("切换到隔离", "Set to Isolated") } as const;
const ACTION_TONES: Record<keyof typeof ACTIONS, "warn" | "ok" | "accent" | "secondary" | "danger"> = {
  pause: "warn",
  enable: "ok",
  editorial: "accent",
  hot_signal: "secondary",
  isolated: "danger",
};
type Action = keyof typeof ACTIONS;

const PRESET_LABEL: Record<string, ReturnType<typeof L>> = {
  "": L("全部信源", "All sources"),
  "high-yield": L("高产出（S / A）", "High yield (S / A)"),
  noise: L("零精选噪声", "No top picks"),
  failing: L("单源成功率低于 80%", "Per-source success below 80%"),
  duplicates: L("重复率高于 70%", "Duplicate rate above 70%"),
  dormant: L("14 天无新内容", "No new items for 14 days"),
};

const SORT_LABEL: Record<string, ReturnType<typeof L>> = {
  "": L("按健康度", "Health"),
  quality: L("质量评分", "Quality score"),
  success: L("抓取成功率", "Fetch success"),
  ingested: L("入库", "Ingested"),
  selected: L("精选", "Top picks"),
  exclusive: L("独家首发率", "Exclusive first reports"),
  stories: L("热点数", "Trending stories"),
};

function AutoSelect({ displayLabel, className = "", children, ...props }: React.ComponentProps<"select"> & { displayLabel: string }) {
  return (
    <div className={`relative inline-grid max-w-full items-center ${className}`}>
      <span aria-hidden="true" className="invisible col-start-1 row-start-1 overflow-hidden whitespace-nowrap px-3 py-2 pr-8 text-ui-label-lg">
        {displayLabel}
      </span>
      <Select {...props} className="absolute inset-0 h-full !w-full">
        {children}
      </Select>
    </div>
  );
}

export default function Sources({ loaderData }: Route.ComponentProps) {
  const { num } = useAdminFormats();
  const tr = useAdminT();
  const locale = useAdminLocale();
  const { rows, totals, summary, page, window, hasMore, useLabels } = loaderData;
  const [sp] = useSearchParams();
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [action, setAction] = useState<Action | null>(null);
  const navigate = useNavigate();
  const { run, pending } = useAdminAction();
  const active = rows.filter(row => picked.has(row.id));
  const save = async (reason: string) => {
    if (!action) return false;
    const changed = await run("POST", "/api/admin/sources/batch", {
      action, reason, sources: active.map(row => ({ id: row.id, version: new Date(row.updated_at).toISOString() })),
    }, { label: "batch", success: tr("信源已更新", "Sources updated") });
    if (changed !== null) setPicked(new Set());
    return changed !== null;
  };
  const pick = (param: string, value: string) => {
    const next = new URLSearchParams(sp);
    if (value) next.set(param, value);
    else next.delete(param);
    next.delete("page");
    setPicked(new Set());
    navigate(`?${next}`, { preventScrollReset: true });
  };
  return (
    <AdminPage
      title={tr("信源", "Sources")}
      subtitle={tr("按时间窗查看抓取可靠性、编辑转化和热点贡献。", "Review fetch reliability, editorial yield and trending activity over time.")}
      actions={<ButtonLink to="/admin/sources/new" tone="primary">{tr("新建信源", "New source")}</ButtonLink>}
    >
      <div className="mb-3 grid grid-cols-2 gap-3 lg:grid-cols-5">
        <Stat label={tr("信源", "Sources")} value={num(summary.sources)} hint={tr(`已启用 ${num(totals.enabled)}`, `${num(totals.enabled)} active`)} />
        <Stat label={tr("抓取", "Fetches")} value={num(summary.fetches)} hint={tr(`单源成功率 ${pct(summary.success)}`, `Per-source success ${pct(summary.success)}`)} />
        <Stat label={tr("入库", "Ingested")} value={num(summary.ingested)} />
        <Stat label={tr("精选", "Top picks")} value={num(summary.selected)} />
        <Stat label={tr("信源贡献的热点", "Trending stories with source participation")} value={num(summary.stories)} />
      </div>
      <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
        <SourceWindowPicker />
        <AutoSelect
          aria-label={tr("淘源预设", "Review presets")}
          displayLabel={tr(PRESET_LABEL[sp.get("preset") ?? ""] ?? PRESET_LABEL[""]!)}
          value={sp.get("preset") ?? ""}
          onChange={(e) => pick("preset", e.target.value)}
        >
          {Object.entries(PRESET_LABEL).map(([k, v]) => (
            <option key={k} value={k}>{tr(v)}</option>
          ))}
        </AutoSelect>
      </div>
      <Card pad={false}>
        <div className="space-y-2.5 border-b border-line p-3.5">
          <div className="flex flex-col gap-2.5 sm:flex-row sm:items-center sm:justify-between">
            <Form method="get" className="w-full sm:max-w-sm" preventScrollReset>
              {["kind", "health", "mode", "use", "window", "sort", "dir", "preset", "domain", "sourceTag", "tier"].map((k) => sp.get(k) && <input key={k} type="hidden" name={k} value={sp.get(k)!} />)}
              <Input name="q" defaultValue={sp.get("q") ?? ""} placeholder={tr("名称、ID 或地址", "Name, ID or URL")} aria-label={tr("搜索信源", "Search sources")} />
            </Form>
            <FilterChips param="health" options={[{ value: "", label: tr("全部", "All") }, { value: "failing", label: tr("失败", "Failing") }, { value: "degraded", label: tr("不稳定", "Unstable") }, { value: "paused", label: tr("暂停", "Paused") }]} />
          </div>
          <div className="flex flex-wrap items-center justify-end gap-2">
            <AutoSelect
              aria-label={tr("类型", "Type")}
              displayLabel={sp.get("kind") ? tr(KIND_LABEL[sp.get("kind")!] ?? sp.get("kind")!) : tr("全部类型", "All types")}
              value={sp.get("kind") ?? ""}
              onChange={(e) => pick("kind", e.target.value)}
            >
              <option value="">{tr("全部类型", "All types")}</option>
              {Object.entries(KIND_LABEL).map(([k, v]) => (
                <option key={k} value={k}>{tr(v)}</option>
              ))}
            </AutoSelect>
            <AutoSelect
              aria-label={tr("参与方式", "Participation")}
              displayLabel={sp.get("mode") ? tr(MODE_LABEL[sp.get("mode")!] ?? sp.get("mode")!) : tr("全部参与方式", "All participation modes")}
              value={sp.get("mode") ?? ""}
              onChange={(e) => pick("mode", e.target.value)}
            >
              <option value="">{tr("全部参与方式", "All participation modes")}</option>
              {Object.entries(MODE_LABEL).map(([k, v]) => <option key={k} value={k}>{tr(v)}</option>)}
            </AutoSelect>
            <AutoSelect
              aria-label={tr("领域", "Domain")}
              displayLabel={sp.get("domain") === "pending" ? tr("领域待识别", "Domain pending") : sp.get("domain") ? sourceTagLabel(sp.get("domain")!, locale) : tr("全部领域", "All domains")}
              value={sp.get("domain") ?? ""}
              onChange={(e) => pick("domain", e.target.value)}
            >
              <DomainOptions />
            </AutoSelect>
            <AutoSelect
              aria-label={tr("发布渠道", "Release channel")}
              displayLabel={sp.get("sourceTag") ? sourceTagLabel(sp.get("sourceTag")!, locale) : tr("全部发布渠道", "All release channels")}
              value={sp.get("sourceTag") ?? ""}
              onChange={(e) => pick("sourceTag", e.target.value)}
            >
              <option value="">{tr("全部发布渠道", "All release channels")}</option>
              {SOURCE_TAGS.map(({ tag }) => <option key={tag} value={tag}>{sourceTagLabel(tag, locale)}</option>)}
            </AutoSelect>
            <AutoSelect
              aria-label={tr("等级", "Tier")}
              displayLabel={sp.get("tier") ? tr(TIER_LABEL[sp.get("tier")!] ?? sp.get("tier")!) : tr("全部等级", "All tiers")}
              value={sp.get("tier") ?? ""}
              onChange={(e) => pick("tier", e.target.value)}
            >
              <option value="">{tr("全部等级", "All tiers")}</option>
              {Object.entries(TIER_LABEL).map(([key, label]) => <option key={key} value={key}>{tr(label)}</option>)}
            </AutoSelect>
            <AutoSelect
              aria-label={tr("排序指标", "Sort by")}
              displayLabel={tr(SORT_LABEL[sp.get("sort") ?? ""] ?? SORT_LABEL[""]!)}
              value={sp.get("sort") ?? ""}
              onChange={(e) => pick("sort", e.target.value)}
            >
              {Object.entries(SORT_LABEL).map(([k, v]) => (
                <option key={k} value={k}>{tr(v)}</option>
              ))}
            </AutoSelect>
            {sp.get("sort") && (
              <Button tone="secondary" onClick={() => pick("dir", sp.get("dir") === "asc" ? "desc" : "asc")}>
                {sp.get("dir") === "asc" ? tr("↑ 升序", "↑ Ascending") : tr("↓ 降序", "↓ Descending")}
              </Button>
            )}
            {Object.keys(useLabels).length > 0 && (
              <AutoSelect
                aria-label={tr("用途", "Purpose")}
                displayLabel={sp.get("use") ? (useLabels[sp.get("use")!] ?? sp.get("use")!) : tr("全部用途", "All purposes")}
                value={sp.get("use") ?? ""}
                onChange={(e) => pick("use", e.target.value)}
              >
                <option value="">{tr("全部用途", "All purposes")}</option>
                {Object.entries(useLabels).map(([k, v]) => (
                  <option key={k} value={k}>{tr(v)}</option>
                ))}
              </AutoSelect>
            )}
          </div>
        </div>
        {rows.length > 0 && (
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line bg-bg-sunk/40 px-4 py-2 text-ui-caption text-ink-3">
            <label className="inline-flex cursor-pointer items-center gap-2">
              <input
                type="checkbox"
                aria-label={tr("选择本页信源", "Select all sources on this page")}
                checked={rows.length > 0 && active.length === rows.length}
                onChange={(event) => setPicked(event.target.checked ? new Set(rows.map((row) => row.id)) : new Set())}
              />
              <span>
                {active.length > 0
                  ? tr(`已选 ${active.length} / ${rows.length} 个信源`, `${active.length} of ${rows.length} selected`)
                  : tr(`本页共 ${rows.length} 个信源`, `${rows.length} sources on this page`)}
              </span>
            </label>
            {active.length > 0 && (
              <div className="flex flex-wrap items-center gap-1.5">
                {Object.entries(ACTIONS).map(([key, label]) => (
                  <Button key={key} size="sm" tone={ACTION_TONES[key as Action]} onClick={() => setAction(key as Action)}>
                    {tr(label)}
                  </Button>
                ))}
              </div>
            )}
          </div>
        )}
        {rows.length ? (
          <div className="divide-y divide-line/80">
            {rows.map((r) => (
              <div
                key={r.id}
                onClick={() => navigate(sourcePath(r.id, window))}
                className="cursor-pointer px-4 py-3.5 transition-colors hover:bg-bg-sunk/50"
              >
                <div className="flex flex-col gap-2.5 lg:flex-row lg:items-start lg:justify-between">
                  <div className="flex min-w-0 flex-1 items-start gap-2.5">
                    <input
                      type="checkbox"
                      className="mt-1 shrink-0"
                      aria-label={tr(`选择 ${r.name}`, `Select ${r.name}`)}
                      checked={picked.has(r.id)}
                      onClick={(e) => e.stopPropagation()}
                      onChange={(event) => setPicked((current) => {
                        const next = new Set(current);
                        if (event.target.checked) next.add(r.id); else next.delete(r.id);
                        return next;
                      })}
                    />
                    {r.icon_url && <img src={r.icon_url} width="24" height="24" alt="" className="mt-0.5 size-6 shrink-0 rounded-control" loading="lazy" />}
                    <div className="min-w-0 flex-1">
                      <Link
                        to={sourcePath(r.id, window)}
                        className="text-ui-body-sm font-semibold leading-snug text-ink hover:text-accent break-words"
                        onClick={(e) => e.stopPropagation()}
                      >
                        {r.name}
                      </Link>
                      <div className="mt-0.5 font-mono text-ui-caption-md text-ink-4 break-all">{r.id}</div>
                    </div>
                  </div>
                  <div className="flex shrink-0 flex-wrap items-center gap-1.5 pl-6 lg:pl-0" onClick={(e) => e.stopPropagation()}>
                    <Button
                      size="sm"
                      tone="accent"
                      busy={pending === r.id}
                      onClick={() => run("POST", `/api/admin/sources/${encodeURIComponent(r.id)}/fetch`, undefined, { label: r.id, success: tr("已加入采集队列", "Fetch queued") })}
                    >
                      {tr("立即采集", "Fetch now")}
                    </Button>
                    <Button
                      size="sm"
                      tone={r.enabled ? "warn" : "ok"}
                      onClick={() => { setPicked(new Set([r.id])); setAction(r.enabled ? "pause" : "enable"); }}
                    >
                      {r.enabled ? tr("暂停", "Pause") : tr("恢复", "Resume")}
                    </Button>
                    {r.participation_mode === "editorial" && (
                      <Button
                        size="sm"
                        tone="secondary"
                        onClick={() => { setPicked(new Set([r.id])); setAction("hot_signal"); }}
                      >
                        {tr("切热点", "Use as trending signal")}
                      </Button>
                    )}
                  </div>
                </div>

                <div className="mt-2.5 flex flex-col gap-3 pl-6 md:flex-row md:items-end md:justify-between">
                  <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                    <span className="inline-flex shrink-0 items-center gap-1.5 rounded-full bg-bg-sunk px-2.5 py-0.5 text-ui-caption-md font-medium text-ink-2 ring-1 ring-line">
                      <Dot tone={r.enabled ? healthTone(r.health) : "muted"} />
                      {r.enabled ? tr(HEALTH_LABEL[r.health] ?? r.health) : tr("已暂停", "Paused")}
                      {r.fail_count > 0 && <span className="num text-ink-4">×{r.fail_count}</span>}
                    </span>
                    <Badge>{tr(KIND_LABEL[r.kind] ?? r.kind)}</Badge>
                    <Badge tone={r.participation_mode === "editorial" ? "accent" : "muted"}>{tr(MODE_LABEL[r.participation_mode] ?? r.participation_mode)}</Badge>
                    {r.uses.map((u) => <Badge key={u} tone="info">{useLabels[u] ?? u}</Badge>)}
                    <Badge tone="info">{tr(TIER_LABEL[r.tier] ?? r.tier)}</Badge>
                    <DomainBadges tags={r.tags} source />
                    {r.selection_class && <Badge tone="muted">{SELECTION.classes[r.selection_class]?.label ?? r.selection_class}</Badge>}
                    {r.participation_mode === "hot_signal"
                      ? <Badge tone="info">{tr("热点", "Trending")} {num(r.metrics.contribution.stories)}</Badge>
                      : <Badge tone={r.metrics.qualityTier === "S" || r.metrics.qualityTier === "A" ? "ok" : "muted"} title={tr(`评分 ${r.metrics.qualityScore}`, `Score ${r.metrics.qualityScore}`)}>{tr("质量", "Quality")} {r.metrics.qualityTier}</Badge>}
                    {r.metrics.rates.exclusive !== null && r.metrics.rates.exclusive < .3 && <Badge tone="warn">{tr("高重复", "High duplication")}</Badge>}
                  </div>
                  <div className="w-full shrink-0 md:w-[360px]">
                    <SourceFunnel metrics={r.metrics} showLabels />
                  </div>
                </div>

                <div className="mt-2.5 flex flex-wrap items-center gap-x-6 gap-y-2 border-t border-line/50 pt-2.5 pl-6 text-ui-caption">
                  <div className="inline-flex items-baseline gap-1.5">
                    <span className="text-ink-4">{tr("上次成功", "Last success")}</span>
                    <span className="text-ink-2"><Time at={r.last_ok_at} /></span>
                  </div>
                  <div className="inline-flex items-baseline gap-1.5">
                    <span className="text-ink-4">{tr("频率", "Frequency")}</span>
                    <span className="num text-ink-2">{tr(`${r.interval_minutes} 分`, `${r.interval_minutes} min`)}</span>
                  </div>
                  <div className="inline-flex items-center gap-2">
                    <span className="text-ink-4">{tr("单源成功率", "Per-source success")}</span>
                    <FetchRing metrics={r.metrics} />
                  </div>
                </div>

                {r.health === "failing" && r.last_error && (
                  <div className="mt-2.5 ml-6 rounded-control bg-hot-soft px-3 py-1.5 text-ui-caption text-hot ring-1 ring-hot/20 break-words">
                    {r.last_error}
                  </div>
                )}
              </div>
            ))}
          </div>
        ) : (
          <Empty>{tr("暂无数据", "No data")}</Empty>
        )}
      </Card>
      <Pager page={page} hasMore={hasMore} />
      <ReasonDialog open={action !== null} title={action && tr(ACTIONS[action])} description={tr(`将更新 ${active.length} 个信源。`, `Update ${active.length} sources.`)}
        reasonMode="optional" danger={action === "pause"} busy={pending === "batch"} onClose={() => setAction(null)} onSubmit={save} />
    </AdminPage>
  );
}
