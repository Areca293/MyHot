import { useAdminT } from "../../features/admin/locale";
import { L } from "../../lib/i18n";
import { SITE } from "@aihot/site";
import { Form, useSearchParams } from "react-router";
import { useState } from "react";
import type { Route } from "./+types/sources";
import type { AdminSources } from "@aihot/contracts/admin";
import { SELECTION } from "@aihot/industry/selection";
import { adminGet } from "../../lib/admin.server";
import { pct, useAdminFormats } from "../../features/admin/format";
import { HEALTH_LABEL, KIND_LABEL, MODE_LABEL } from "../../features/admin/labels";
import { AdminPage, Badge, Button, ButtonLink, Card, DataTable, Dot, FilterChips, healthTone, Input, Pager, ReasonDialog, Select, Stat, Time } from "../../features/admin/ui";
import { FetchRing, SourceFunnel, SourceWindowPicker, sourcePath } from "../../features/admin/source-quality";
import { useAdminAction } from "../../features/admin/action";
import { Link, useNavigate } from "../../lib/link";



export async function loader({ request }: Route.LoaderArgs) {
  const url = new URL(request.url);
  return adminGet<AdminSources>(request, `/api/admin/sources${url.search}`);
}

export const meta: Route.MetaFunction = () => [{ title: `Sources · ${SITE.name} Admin` }];

const ACTIONS = { pause: L("批量暂停", "Pause selected"), enable: L("批量恢复", "Resume selected"), editorial: L("切换到编辑信源", "Set to Editorial"), hot_signal: L("切换到热点信号", "Set to Trending signals"), isolated: L("切换到隔离", "Set to Isolated") } as const;
type Action = keyof typeof ACTIONS;

export default function Sources({ loaderData }: Route.ComponentProps) {
  const { num } = useAdminFormats();
  const tr = useAdminT();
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
        <Select aria-label={tr("淘源预设", "Review presets")} className="w-full max-w-full sm:!w-auto" value={sp.get("preset") ?? ""} onChange={(e) => pick("preset", e.target.value)}>
          <option value="">{tr("全部信源", "All sources")}</option>
          <option value="high-yield">{tr("高产出（S / A）", "High yield (S / A)")}</option>
          <option value="noise">{tr("零精选噪声", "No top picks")}</option>
          <option value="failing">{tr("单源成功率低于 80%", "Per-source success below 80%")}</option>
          <option value="duplicates">{tr("重复率高于 70%", "Duplicate rate above 70%")}</option>
          <option value="dormant">{tr("14 天无新内容", "No new items for 14 days")}</option>
        </Select>
      </div>
      <Card pad={false}>
        <div className="flex flex-col gap-3 border-b border-line p-3 lg:flex-row lg:items-center lg:justify-between">
          <Form method="get" className="flex w-full max-w-md gap-2" preventScrollReset>
            {["kind", "health", "mode", "use", "window", "sort", "dir", "preset"].map((k) => sp.get(k) && <input key={k} type="hidden" name={k} value={sp.get(k)!} />)}
            <Input name="q" defaultValue={sp.get("q") ?? ""} placeholder={tr("名称、ID 或地址", "Name, ID or URL")} aria-label={tr("搜索信源", "Search sources")} />
          </Form>
          <div className="flex flex-wrap items-center gap-2 sm:gap-3">
            <FilterChips param="health" options={[{ value: "", label: tr("全部", "All") }, { value: "failing", label: tr("失败", "Failing") }, { value: "degraded", label: tr("不稳定", "Unstable") }, { value: "paused", label: tr("暂停", "Paused") }]} />
            <Select aria-label={tr("类型", "Type")} className="w-full max-w-full sm:!w-auto" value={sp.get("kind") ?? ""} onChange={(e) => pick("kind", e.target.value)}>
              <option value="">{tr("全部类型", "All types")}</option>
              {Object.entries(KIND_LABEL).map(([k, v]) => (
                <option key={k} value={k}>{tr(v)}</option>
              ))}
            </Select>
            <Select aria-label={tr("参与方式", "Participation")} className="w-full max-w-full sm:!w-auto" value={sp.get("mode") ?? ""} onChange={(e) => pick("mode", e.target.value)}>
              <option value="">{tr("全部参与方式", "All participation modes")}</option>
              {Object.entries(MODE_LABEL).map(([k, v]) => <option key={k} value={k}>{tr(v)}</option>)}
            </Select>
            <Select aria-label={tr("排序指标", "Sort by")} className="w-full max-w-full sm:!w-auto" value={sp.get("sort") ?? ""} onChange={(e) => pick("sort", e.target.value)}>
              <option value="">{tr("按健康度", "Health")}</option><option value="quality">{tr("质量评分", "Quality score")}</option><option value="success">{tr("抓取成功率", "Fetch success")}</option>
              <option value="ingested">{tr("入库", "Ingested")}</option><option value="selected">{tr("精选", "Top picks")}</option><option value="exclusive">{tr("独家首发率", "Exclusive first reports")}</option>
              <option value="stories">{tr("热点数", "Trending stories")}</option>
            </Select>
            {sp.get("sort") && <Button tone="ghost" onClick={() => pick("dir", sp.get("dir") === "asc" ? "desc" : "asc")}>{sp.get("dir") === "asc" ? tr("升序", "Ascending") : tr("降序", "Descending")}</Button>}
            {Object.keys(useLabels).length > 0 && (
              <Select aria-label={tr("用途", "Purpose")} className="w-full max-w-full sm:!w-auto" value={sp.get("use") ?? ""} onChange={(e) => pick("use", e.target.value)}>
                <option value="">{tr("全部用途", "All purposes")}</option>
                {Object.entries(useLabels).map(([k, v]) => (
                  <option key={k} value={k}>{tr(v)}</option>
                ))}
              </Select>
            )}
          </div>
        </div>
        {active.length > 0 && <div className="flex flex-wrap items-center gap-2 border-b border-line px-3 py-2 text-ui-caption">
          {tr("已选", "Selected")} {active.length} {tr("个信源", " sources")}
          {Object.entries(ACTIONS).map(([key, label]) => <Button key={key} tone={key === "pause" ? "danger" : "ghost"} onClick={() => setAction(key as Action)}>{tr(label)}</Button>)}
        </div>}
        <DataTable
          rows={rows}
          rowKey={(r) => r.id}
          onRowClick={(r) => navigate(sourcePath(r.id, window))}
          columns={[
            { key: "pick", label: <input type="checkbox" aria-label={tr("选择本页信源", "Select all sources on this page")} checked={rows.length > 0 && active.length === rows.length}
              onChange={event => setPicked(event.target.checked ? new Set(rows.map(row => row.id)) : new Set())} />,
              render: r => <input type="checkbox" aria-label={tr(`选择 ${r.name}`, `Select ${r.name}`)} checked={picked.has(r.id)} onClick={e => e.stopPropagation()}
                onChange={event => setPicked(current => {
                  const next = new Set(current);
                  if (event.target.checked) next.add(r.id); else next.delete(r.id);
                  return next;
                })} /> },
            {
              key: "name",
              label: tr("信源", "Source"),
              render: (r) => (
                <div className="min-w-0">
                  <Link to={sourcePath(r.id, window)} className="inline-flex items-center gap-2 font-medium text-ink hover:text-accent" onClick={(e) => e.stopPropagation()}>
                    {r.icon_url && <img src={r.icon_url} width="24" height="24" alt="" className="size-6 shrink-0 rounded-control" loading="lazy" />}
                    <span className="[overflow-wrap:anywhere]">{r.name}</span>
                  </Link>
                  <div className="font-mono text-ui-caption-md text-ink-4 [overflow-wrap:anywhere]">{r.id}</div>
                  {r.health === "failing" && r.last_error && <div className="mt-1 line-clamp-1 text-ui-caption text-hot">{r.last_error}</div>}
                </div>
              ),
            },
            { key: "kind", label: tr("类型", "Type"), render: (r) => <Badge>{tr(KIND_LABEL[r.kind] ?? r.kind)}</Badge> },
            {
              key: "mode",
              label: tr("参与", "Participation"),
              render: (r) => (
                <div className="flex flex-wrap gap-1">
                  <Badge tone={r.participation_mode === "editorial" ? "accent" : "muted"}>{tr(MODE_LABEL[r.participation_mode] ?? r.participation_mode)}</Badge>
                  {r.uses.map((u) => <Badge key={u} tone="info">{useLabels[u] ?? u}</Badge>)}
                  <Badge tone="info">{r.tier.replace("_", ".")}</Badge>
                  {r.selection_class && <Badge tone="muted">{SELECTION.classes[r.selection_class]?.label ?? r.selection_class}</Badge>}
                  {r.first_party && <Badge tone="ok">{tr("一手", "First-party")}</Badge>}
                </div>
              ),
            },
            {
              key: "health",
              label: tr("健康", "Health"),
              render: (r) => (
                <span className="inline-flex items-center gap-1.5 whitespace-nowrap">
                  <Dot tone={r.enabled ? healthTone(r.health) : "muted"} />
                  {r.enabled ? tr(HEALTH_LABEL[r.health] ?? r.health) : tr("已暂停", "Paused")}
                  {r.fail_count > 0 && <span className="num text-ui-caption-md text-ink-4">×{r.fail_count}</span>}
                </span>
              ),
            },
            { key: "ok", label: tr("上次成功", "Last success"), render: (r) => <Time at={r.last_ok_at} /> },
            { key: "interval", label: tr("频率", "Frequency"), align: "right", render: (r) => tr(`${r.interval_minutes} 分`, `${r.interval_minutes} min`) },
            { key: "success", label: tr("单源成功率", "Per-source success"), render: r => <FetchRing metrics={r.metrics} /> },
            { key: "funnel", label: tr("入库 / 预筛 / 入池 / 精选", "Ingested / Screened / Eligible / Selected"), render: r => <SourceFunnel metrics={r.metrics} /> },
            { key: "quality", label: tr("质量", "Quality"), render: r => <span className="flex flex-wrap gap-1">
              {r.participation_mode === "hot_signal" ? <Badge tone="info">{tr("热点", "Trending")} {num(r.metrics.contribution.stories)}</Badge>
                : <Badge tone={r.metrics.qualityTier === "S" || r.metrics.qualityTier === "A" ? "ok" : "muted"} title={tr(`评分 ${r.metrics.qualityScore}`, `Score ${r.metrics.qualityScore}`)}>{r.metrics.qualityTier}</Badge>}
              {r.metrics.rates.exclusive !== null && r.metrics.rates.exclusive < .3 && <Badge tone="warn">{tr("高重复", "High duplication")}</Badge>}
            </span> },
            { key: "actions", label: tr("操作", "Actions"), render: r => <div className="flex flex-wrap gap-1" onClick={e => e.stopPropagation()}>
              <Button tone="ghost" busy={pending === r.id} onClick={() => run("POST", `/api/admin/sources/${encodeURIComponent(r.id)}/fetch`, undefined, { label: r.id, success: tr("已加入采集队列", "Fetch queued") })}>{tr("立即采集", "Fetch now")}</Button>
              <Button tone="ghost" onClick={() => { setPicked(new Set([r.id])); setAction(r.enabled ? "pause" : "enable"); }}>{r.enabled ? tr("暂停", "Pause") : tr("恢复", "Resume")}</Button>
              {r.participation_mode === "editorial" && <Button tone="ghost" onClick={() => { setPicked(new Set([r.id])); setAction("hot_signal"); }}>{tr("切热点", "Use as a trending signal")}</Button>}
            </div> },
          ]}
        />
      </Card>
      <Pager page={page} hasMore={hasMore} />
      <ReasonDialog open={action !== null} title={action && tr(ACTIONS[action])} description={tr(`将更新 ${active.length} 个信源。`, `Update ${active.length} sources.`)}
        reasonMode="optional" danger={action === "pause"} busy={pending === "batch"} onClose={() => setAction(null)} onSubmit={save} />
    </AdminPage>
  );
}
