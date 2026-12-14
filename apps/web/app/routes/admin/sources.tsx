import { SITE } from "@aihot/site";
import { Form, useSearchParams } from "react-router";
import { useState } from "react";
import type { Route } from "./+types/sources";
import type { AdminSources } from "@aihot/contracts/admin";
import { SELECTION } from "@aihot/industry/selection";
import { adminGet } from "../../lib/admin.server";
import { num, pct } from "../../features/admin/format";
import { HEALTH_LABEL, KIND_LABEL, MODE_LABEL } from "../../features/admin/labels";
import { AdminPage, Badge, Button, ButtonLink, Card, DataTable, Dot, FilterChips, healthTone, Input, Pager, ReasonDialog, Select, Stat, Time } from "../../features/admin/ui";
import { FetchRing, SourceFunnel, SourceScatter, SourceWindowPicker, sourcePath } from "../../features/admin/source-quality";
import { useAdminAction } from "../../features/admin/action";
import { Link, useNavigate } from "../../lib/link";



export async function loader({ request }: Route.LoaderArgs) {
  const url = new URL(request.url);
  return adminGet<AdminSources>(request, `/api/admin/sources${url.search}`);
}

export const meta: Route.MetaFunction = () => [{ title: `信源 · ${SITE.name} 后台` }];

const ACTIONS = { pause: "批量暂停", enable: "批量恢复", editorial: "切换到编辑信源", hot_signal: "切换到热点信号", isolated: "切换到隔离" } as const;
type Action = keyof typeof ACTIONS;

export default function Sources({ loaderData }: Route.ComponentProps) {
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
    }, { label: "batch", success: "信源已更新" });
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
      title="信源"
      subtitle="按时间窗查看抓取可靠性、编辑转化和热点贡献。"
      actions={<ButtonLink to="/admin/sources/new" tone="primary">新建信源</ButtonLink>}
    >
      <div className="mb-3 grid grid-cols-2 gap-3 lg:grid-cols-5">
        <Stat label="信源" value={num(summary.sources)} hint={`已启用 ${num(totals.enabled)}`} />
        <Stat label="抓取" value={num(summary.fetches)} hint={`单源成功率 ${pct(summary.success)}`} />
        <Stat label="入库" value={num(summary.ingested)} />
        <Stat label="精选" value={num(summary.selected)} />
        <Stat label="信源贡献的热点" value={num(summary.stories)} />
      </div>
      <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
        <SourceWindowPicker />
        <Select aria-label="淘源预设" className="!w-auto" value={sp.get("preset") ?? ""} onChange={(e) => pick("preset", e.target.value)}>
          <option value="">全部信源</option>
          <option value="high-yield">高产出（S / A）</option>
          <option value="noise">零精选噪声</option>
          <option value="failing">单源成功率低于 80%</option>
          <option value="duplicates">重复率高于 70%</option>
          <option value="dormant">14 天无新内容</option>
        </Select>
      </div>
      <SourceScatter rows={rows} />
      <Card pad={false}>
        <div className="flex flex-col gap-3 border-b border-line p-3 lg:flex-row lg:items-center lg:justify-between">
          <Form method="get" className="flex w-full max-w-md gap-2" preventScrollReset>
            {["kind", "health", "mode", "use", "window", "sort", "dir", "preset"].map((k) => sp.get(k) && <input key={k} type="hidden" name={k} value={sp.get(k)!} />)}
            <Input name="q" defaultValue={sp.get("q") ?? ""} placeholder="名称、ID 或地址" aria-label="搜索信源" />
          </Form>
          <div className="flex flex-wrap items-center gap-3">
            <FilterChips param="health" options={[{ value: "", label: "全部" }, { value: "failing", label: "失败" }, { value: "degraded", label: "不稳定" }, { value: "paused", label: "暂停" }]} />
            <Select aria-label="类型" className="!w-auto" value={sp.get("kind") ?? ""} onChange={(e) => pick("kind", e.target.value)}>
              <option value="">全部类型</option>
              {Object.entries(KIND_LABEL).map(([k, v]) => (
                <option key={k} value={k}>{v}</option>
              ))}
            </Select>
            <Select aria-label="参与方式" className="!w-auto" value={sp.get("mode") ?? ""} onChange={(e) => pick("mode", e.target.value)}>
              <option value="">全部参与方式</option>
              {Object.entries(MODE_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
            </Select>
            <Select aria-label="排序指标" className="!w-auto" value={sp.get("sort") ?? ""} onChange={(e) => pick("sort", e.target.value)}>
              <option value="">按健康度</option><option value="quality">质量评分</option><option value="success">抓取成功率</option>
              <option value="ingested">入库</option><option value="selected">精选</option><option value="exclusive">独家首发率</option>
              <option value="stories">热点数</option>
            </Select>
            {sp.get("sort") && <Button tone="ghost" onClick={() => pick("dir", sp.get("dir") === "asc" ? "desc" : "asc")}>{sp.get("dir") === "asc" ? "升序" : "降序"}</Button>}
            {Object.keys(useLabels).length > 0 && (
              <Select aria-label="用途" className="!w-auto" value={sp.get("use") ?? ""} onChange={(e) => pick("use", e.target.value)}>
                <option value="">全部用途</option>
                {Object.entries(useLabels).map(([k, v]) => (
                  <option key={k} value={k}>{v}</option>
                ))}
              </Select>
            )}
          </div>
        </div>
        {active.length > 0 && <div className="flex flex-wrap items-center gap-2 border-b border-line px-3 py-2 text-ui-caption">
          已选 {active.length} 个信源
          {Object.entries(ACTIONS).map(([key, label]) => <Button key={key} tone={key === "pause" ? "danger" : "ghost"} onClick={() => setAction(key as Action)}>{label}</Button>)}
        </div>}
        <DataTable
          rows={rows}
          rowKey={(r) => r.id}
          onRowClick={(r) => navigate(sourcePath(r.id, window))}
          columns={[
            { key: "pick", label: <input type="checkbox" aria-label="选择本页信源" checked={rows.length > 0 && active.length === rows.length}
              onChange={event => setPicked(event.target.checked ? new Set(rows.map(row => row.id)) : new Set())} />,
              render: r => <input type="checkbox" aria-label={`选择 ${r.name}`} checked={picked.has(r.id)} onClick={e => e.stopPropagation()}
                onChange={event => setPicked(current => {
                  const next = new Set(current);
                  if (event.target.checked) next.add(r.id); else next.delete(r.id);
                  return next;
                })} /> },
            {
              key: "name",
              label: "信源",
              render: (r) => (
                <div className="min-w-[220px]">
                  <Link to={sourcePath(r.id, window)} className="inline-flex items-center gap-2 font-medium text-ink hover:text-accent" onClick={(e) => e.stopPropagation()}>
                    {r.icon_url && <img src={r.icon_url} width="24" height="24" alt="" className="size-6 rounded-control" loading="lazy" />}
                    {r.name}
                  </Link>
                  <div className="font-mono text-ui-caption-md text-ink-4">{r.id}</div>
                  {r.health === "failing" && r.last_error && <div className="mt-1 line-clamp-1 text-ui-caption text-hot">{r.last_error}</div>}
                </div>
              ),
            },
            { key: "kind", label: "类型", render: (r) => <Badge>{KIND_LABEL[r.kind] ?? r.kind}</Badge> },
            {
              key: "mode",
              label: "参与",
              render: (r) => (
                <div className="flex gap-1">
                  <Badge tone={r.participation_mode === "editorial" ? "accent" : "muted"}>{MODE_LABEL[r.participation_mode] ?? r.participation_mode}</Badge>
                  {r.uses.map((u) => <Badge key={u} tone="info">{useLabels[u] ?? u}</Badge>)}
                  <Badge tone="info">{r.tier.replace("_", ".")}</Badge>
                  {r.selection_class && <Badge tone="muted">{SELECTION.classes[r.selection_class]?.label ?? r.selection_class}</Badge>}
                  {r.first_party && <Badge tone="ok">一手</Badge>}
                </div>
              ),
            },
            {
              key: "health",
              label: "健康",
              render: (r) => (
                <span className="inline-flex items-center gap-1.5 whitespace-nowrap">
                  <Dot tone={r.enabled ? healthTone(r.health) : "muted"} />
                  {r.enabled ? HEALTH_LABEL[r.health] ?? r.health : "已暂停"}
                  {r.fail_count > 0 && <span className="num text-ui-caption-md text-ink-4">×{r.fail_count}</span>}
                </span>
              ),
            },
            { key: "ok", label: "上次成功", render: (r) => <Time at={r.last_ok_at} /> },
            { key: "interval", label: "频率", align: "right", render: (r) => `${r.interval_minutes} 分` },
            { key: "success", label: "单源成功率", render: r => <FetchRing metrics={r.metrics} /> },
            { key: "funnel", label: "入库 / 预筛 / 入池 / 精选", render: r => <SourceFunnel metrics={r.metrics} /> },
            { key: "quality", label: "质量", render: r => <span className="flex flex-wrap gap-1">
              {r.participation_mode === "hot_signal" ? <Badge tone="info">热点 {num(r.metrics.contribution.stories)}</Badge>
                : <Badge tone={r.metrics.qualityTier === "S" || r.metrics.qualityTier === "A" ? "ok" : "muted"} title={`评分 ${r.metrics.qualityScore}`}>{r.metrics.qualityTier}</Badge>}
              {r.metrics.rates.exclusive !== null && r.metrics.rates.exclusive < .3 && <Badge tone="warn">高重复</Badge>}
            </span> },
            { key: "actions", label: "操作", render: r => <div className="flex gap-1 whitespace-nowrap" onClick={e => e.stopPropagation()}>
              <Button tone="ghost" busy={pending === r.id} onClick={() => run("POST", `/api/admin/sources/${encodeURIComponent(r.id)}/fetch`, undefined, { label: r.id, success: "已加入采集队列" })}>立即采集</Button>
              <Button tone="ghost" onClick={() => { setPicked(new Set([r.id])); setAction(r.enabled ? "pause" : "enable"); }}>{r.enabled ? "暂停" : "恢复"}</Button>
              {r.participation_mode === "editorial" && <Button tone="ghost" onClick={() => { setPicked(new Set([r.id])); setAction("hot_signal"); }}>切热点</Button>}
            </div> },
          ]}
        />
      </Card>
      <Pager page={page} hasMore={hasMore} />
      <ReasonDialog open={action !== null} title={action && ACTIONS[action]} description={`将更新 ${active.length} 个信源。`}
        reasonMode="optional" danger={action === "pause"} busy={pending === "batch"} onClose={() => setAction(null)} onSubmit={save} />
    </AdminPage>
  );
}
