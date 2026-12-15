import { useAdminLocale, useAdminT } from "../../features/admin/locale";
import { SITE } from "@aihot/site";
import { useState, type ReactNode } from "react";
import { CATEGORY_KEYS, categoryLabel, isCategoryKey } from "@aihot/contracts/taxonomy";
import type { Route } from "./+types/content-item";
import type { AdminContentChain, AdminPresentationRefresh } from "@aihot/contracts/admin";
import { adminGet } from "../../lib/admin.server";
import { useAdminAction } from "../../features/admin/action";
import { useAdminTime, useAdminFormats } from "../../features/admin/format";
import { KIND_LABEL, MODE_LABEL, VISIBILITY_LABEL } from "../../features/admin/labels";
import { AdminPage, Badge, Button, Card, Empty, Field, Input, Json, KV, ReasonDialog, Select, Textarea } from "../../features/admin/ui";
import { Link } from "../../lib/link";


export async function loader({ request, params }: Route.LoaderArgs) {
  return adminGet<AdminContentChain>(request, `/api/admin/content/${encodeURIComponent(params.id)}`);
}

export const meta: Route.MetaFunction = ({ loaderData }) => [{ title: `${loaderData?.publication?.title ?? loaderData?.article.title ?? "Content"} · ${SITE.name} Admin` }];

function Step({ title, meta, children, tone = "accent", last }: { title: ReactNode; meta?: ReactNode; children: ReactNode; tone?: "accent" | "muted" | "bad"; last?: boolean }) {
  const dot = tone === "bad" ? "bg-hot" : tone === "muted" ? "bg-ink-4" : "bg-accent";
  return (
    <li className="relative pl-7">
      {!last && <span className="absolute left-[7px] top-4 h-full w-px bg-line-strong" aria-hidden />}
      <span className={`absolute left-[3px] top-[7px] size-[9px] rounded-full ring-4 ring-bg ${dot}`} aria-hidden />
      <div className="flex flex-wrap items-baseline justify-between gap-x-3">
        <h3 className="text-ui-label-lg font-semibold text-ink">{title}</h3>
        {meta && <div className="text-ui-caption text-ink-4">{meta}</div>}
      </div>
      <div className="mt-2 pb-6 text-ui-label text-ink-2">{children}</div>
    </li>
  );
}

type Dialog = null | "visibility" | "seo" | "override" | "analyze" | "extract" | "presentation" | "group" | "detach" | "merge";

export default function ContentItem({ loaderData }: Route.ComponentProps) {
  const { money } = useAdminFormats();
  const tr = useAdminT();
  const locale = useAdminLocale();
  const stamp = useAdminTime();
  const c = loaderData;
  const a = c.article;
  const p = c.publication;
  const { run, pending } = useAdminAction();
  const [dialog, setDialog] = useState<Dialog>(null);
  const [presentation, setPresentation] = useState<AdminPresentationRefresh | null>(null);
  const [visibility, setVisibility] = useState<string>(p?.visibility ?? "public");
  const [fields, setFields] = useState({ title: "", summary: "", reason: "", category: "", tags: "", scoreMode: "", score: "", selected: "", silent: "" });
  const [mergeInto, setMergeInto] = useState("");
  const version = c.override?.version ?? 0;
  const base = `/api/admin/content/${encodeURIComponent(a.id)}`;
  const story = c.membership[0];
  const title = p?.title ?? a.title;

  const openOverride = () => {
    const f = (c.override?.fields ?? {}) as Record<string, unknown>;
    setFields({
      title: String(f.title ?? ""),
      summary: String(f.summary ?? ""),
      reason: String(f.reason ?? ""),
      category: String(f.category ?? ""),
      tags: Array.isArray(f.tags) ? (f.tags as string[]).join(", ") : "",
      scoreMode: f.score === null ? "none" : typeof f.score === "number" ? "value" : "",
      score: typeof f.score === "number" ? String(f.score) : "",
      selected: f.selected === undefined ? "" : String(f.selected),
      silent: f.silent === undefined ? "" : String(f.silent),
    });
    setDialog("override");
  };

  return (
    <AdminPage
      title={<span className="line-clamp-2">{title}</span>}
      subtitle={
        <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <span className="font-mono text-ui-caption">{a.id}</span>
          <span>·</span>
          <Link className="hover:text-accent" to={`/admin/sources/${encodeURIComponent(a.source_id)}`}>{a.source_name}</Link>
          <span>·</span>
          <a className="max-w-[420px] truncate hover:text-accent" href={a.url} target="_blank" rel="noreferrer">{a.url}</a>
          {p?.visibility !== "withdrawn" && p && (
            <>
              <span>·</span>
              <a className="text-accent" href={`/items/${a.id}`} target="_blank" rel="noreferrer">{tr("公开页", "Public page")}</a>
            </>
          )}
        </span>
      }
      actions={
        <>
          <Button onClick={() => setDialog("visibility")}>{tr("公开范围", "Visibility")}</Button>
          {p && <Button onClick={() => setDialog("seo")}>{p.indexable ? tr("取消收录", "Remove from search index") : tr("标记收录", "Allow search indexing")}</Button>}
          <Button onClick={openOverride}>{tr("人工修正", "Manual correction")}</Button>
          <Button onClick={() => { setPresentation(null); setDialog("presentation"); }}>{tr("刷新正文展示", "Refresh body display")}</Button>
          <Button onClick={() => setDialog("analyze")}>{tr("重新评估", "Re-evaluate")}</Button>
        </>
      }
    >
      <div className="mb-5 flex flex-wrap gap-1.5">
        {p ? <Badge tone={p.visibility === "public" ? "ok" : "warn"}>{tr(VISIBILITY_LABEL[p.visibility] ?? p.visibility)}</Badge> : <Badge>{tr("未公开", "Unpublished")}</Badge>}
        {p?.selected && <Badge tone="accent">{tr("精选", "Top pick")}</Badge>}
        {p?.eligible === false && <Badge>{tr("不进公开面", "Excluded from public views")}</Badge>}
        {a.backfill && <Badge tone="warn">{tr("历史回灌", "Historical backfill")}</Badge>}
        <Badge>{tr("处理", "Processing")} {a.processing_state}</Badge>
        {c.override && <Badge tone="info" title={c.override.reason ?? undefined}>{tr("有人工设置 v", "Manual settings v")}{c.override.version}</Badge>}
      </div>
      {a.processing_error && <div className="mb-5 rounded-card bg-hot-soft px-4 py-3 text-ui-label text-hot ring-1 ring-hot/20">{a.processing_error}</div>}

      <div className="grid gap-5 xl:grid-cols-[1fr_360px]">
        <Card title={tr("处理链路", "Processing history")}>
          <ol className="pt-1">
            <Step title={tr("信源", "Source")} meta={`${tr(KIND_LABEL[a.source_kind] ?? a.source_kind)} · ${String(a.tier).replace("_", ".")} · ${tr(MODE_LABEL[a.participation_mode] ?? a.participation_mode)}`}>
              <Link className="text-ink hover:text-accent" to={`/admin/sources/${encodeURIComponent(a.source_id)}`}>{a.source_name}</Link>
              <span className="text-ink-4"> {tr("· 站内全文", "· Site full text")} {a.site_fulltext ? tr("允许", "Allowed") : tr("不允许", "Disallowed")} {tr("· 对外全文", "· Syndicated full text")} {a.syndicate_fulltext ? tr("允许", "Allowed") : tr("不允许", "Disallowed")}</span>
            </Step>
            <Step title={tr("发现", "Discovered")} meta={tr(`${c.discoveries.length} 次`, `${c.discoveries.length} attempts`)}>
              <ul className="space-y-1">
                {c.discoveries.map((d, i) => (
                  <li key={i} className="flex gap-2">
                    <span className="num text-ink-4">{stamp(d.discovered_at, true)}</span>
                    <span>{d.via}</span>
                    {d.source_id !== a.source_id && <span className="text-ink-3">{tr("经", "via")} {d.source_id}</span>}
                  </li>
                ))}
              </ul>
              <div className="mt-1.5 text-ui-caption text-ink-4">
                {tr("原文时间", "Original publication time")} {a.published_at ? stamp(a.published_at, true) : tr("未知", "Unknown")}{a.published_at_claim && !a.published_at ? tr(`（声称 ${a.published_at_claim}，未采信）`, ` (unverified: ${a.published_at_claim})`) : ""} {tr("· 时间轴", "· Timeline")} {stamp(a.timeline_at, true)}
              </div>
            </Step>
            <Step title={tr("正文与修订", "Body and revisions")} meta={tr(`第 ${a.revision} 版 · 正文 ${a.body_status} · ${a.body_chars ?? 0} 字符`, `Revision ${a.revision} · Body ${a.body_status} · ${a.body_chars ?? 0} characters`)}>
              {c.revisions.length ? (
                <ul className="space-y-1">
                  {c.revisions.map((r) => (
                    <li key={r.revision} className="flex gap-2">
                      <span className="num text-ink-4">v{r.revision}</span>
                      <span className="min-w-0 flex-1 truncate">{r.title}</span>
                      <span className="num shrink-0 text-ink-4">{stamp(r.created_at)}</span>
                    </li>
                  ))}
                </ul>
              ) : (
                <span className="text-ink-4">{tr("只有初始版本", "Initial revision only")}</span>
              )}
              <div className="mt-2 flex gap-2">
                <Button size="sm" onClick={() => setDialog("extract")}>{tr("重新抽取正文", "Extract body again")}</Button>
              </div>
            </Step>
            <Step title={tr("模型判断", "Model assessment")} meta={tr(`${c.analyses.length} 次`, `${c.analyses.length} assessments`)} tone={c.analyses.length ? "accent" : "muted"}>
              {c.analyses.length ? (
                <div className="space-y-3">
                  {c.analyses.map((an) => (
                    <div key={an.id} className="rounded-control bg-bg-sunk/60 p-3 ring-1 ring-line">
                      <div className="flex flex-wrap items-center gap-1.5 text-ui-caption">
                        <Badge tone={an.relevance === "pass" ? "ok" : "muted"}>{an.relevance}</Badge>
                        {an.selected && <Badge tone="accent">{tr("入选", "Selected")}</Badge>}
                        <Badge tone="info">{tr("分数", "Score")} {an.score}</Badge>
                        {an.category && <Badge>{(isCategoryKey(an.category) ? categoryLabel(an.category, locale) : an.category)}</Badge>}
                        <span className="text-ink-4">{an.model} · {an.prompt_version} {tr("· 输入 v", "· Input v")}{an.input_revision} · {an.origin} · {stamp(an.created_at)}</span>
                      </div>
                      {an.title_zh && <div className="mt-2 font-medium text-ink">{an.title_zh}</div>}
                      {an.reason_zh && <div className="mt-1 text-ui-caption-lg leading-relaxed text-ink-3">{an.reason_zh}</div>}
                      {an.receipts.length > 0 && (
                        <div className="mt-2 flex flex-wrap gap-1.5 text-ui-caption-md">
                          {an.receipts.map((r) => (
                            <span key={r.id} className="num rounded-mark bg-surface px-1.5 py-0.5 text-ink-3 ring-1 ring-line">
                              {tr("回执 #", "Receipt #")}{r.id} · {r.status} · {r.model ?? r.service}{r.cost !== null ? ` · ${money(r.cost)}` : ""}
                            </span>
                          ))}
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              ) : (
                <span className="text-ink-4">{a.participation_mode === "editorial" ? tr("还没有判断（等待队列或失败）", "No assessment yet (queued or failed)") : tr("氛围信源不做编辑判断", "Context sources skip editorial assessment")}</span>
              )}
            </Step>
            <Step title={tr("公开", "Publication")} tone={p ? (p.visibility === "withdrawn" ? "bad" : "accent") : "muted"} meta={p ? tr(`更新于 ${stamp(p.updated_at, true)}`, `Updated ${stamp(p.updated_at, true)}`) : undefined}>
              {p ? (
                <KV
                  items={[
                    [tr("范围", "Visibility"), tr(VISIBILITY_LABEL[p.visibility] ?? p.visibility)],
                    [tr("精选", "Top pick"), p.selected ? tr(`是 · 可见于 ${p.visible_after ? stamp(p.visible_after, true) : tr("立即", "Immediately")}`, `Yes · Visible ${p.visible_after ? stamp(p.visible_after, true) : tr("立即", "Immediately")}`) : tr("否", "No")],
                    [tr("栏目", "Category"), p.category ? (isCategoryKey(p.category) ? categoryLabel(p.category, locale) : p.category) : null],
                    [tr("标签", "Tags"), (p.tags as string[] | null)?.join(tr("、", ", "))],
                    [tr("摘要", "Summary"), p.summary],
                    [tr("推荐理由", "Why it matters"), p.reason],
                    [
                      tr("正文展示", "Body display"),
                      `${p.body_mode}${p.syndicate ? tr(" · 对外可带全文", "· Full-text syndication allowed") : ""}${
                        p.indexable ? (p.seo_indexed_at ? tr(" · 可收录（手动标记）", "· Indexable (manual)") : tr(" · 可收录（精选自动）", "· Indexable (top pick)")) : p.seo_excluded_at ? tr(" · 不收录（手动排除）", "· Excluded from search (manual)") : tr(" · 不收录", "· Excluded from search")
                      }`,
                    ],
                  ]}
                />
              ) : (
                <span className="text-ink-4">{tr("没有公开投影（未通过相关性或仍在处理）", "No public copy yet (out of scope or still processing)")}</span>
              )}
              {c.override && (
                <div className="mt-3 rounded-control bg-accent-softer p-3 ring-1 ring-accent/15">
                  <div className="text-ui-caption text-ink-3">{tr("人工设置 v", "Manual settings v")}{c.override.version} · {c.override.updated_by} · {stamp(c.override.updated_at, true)}{c.override.reason ? ` · ${c.override.reason}` : ""}</div>
                  <Json value={{ visibility: c.override.visibility, ...c.override.fields }} label={tr("覆盖字段", "Overridden fields")} collapsed={false} />
                </div>
              )}
            </Step>
            <Step title={tr("精选同步流水", "Selected items sync log")} meta={tr(`${c.ledger.length} 条`, `${c.ledger.length} entries`)} tone={c.ledger.length ? "accent" : "muted"}>
              {c.ledger.length ? (
                <ul className="space-y-1">
                  {c.ledger.map((l) => (
                    <li key={l.seq} className="flex gap-2">
                      <span className="num text-ink-4">#{l.seq}</span>
                      <Badge tone={l.op === "remove" ? "warn" : "ok"}>{l.op}</Badge>
                      <span className="num text-ink-4">{tr("写入", "Written")} {stamp(l.changed_at)}</span>
                    </li>
                  ))}
                </ul>
              ) : (
                <span className="text-ink-4">{tr("没有进入过精选同步流", "No entries in the selected-items sync log")}</span>
              )}
            </Step>
            <Step title={tr("事件归组", "Story grouping")} tone={story ? "accent" : "muted"} meta={a.grouped_at ? tr(`归组于 ${stamp(a.grouped_at, true)}`, `Grouped ${stamp(a.grouped_at, true)}`) : tr("未归组", "Ungrouped")}>
              {c.membership.map((m) => (
                <div key={m.fact_id} className="mb-2">
                  <div>
                    {tr("事实", "Fact")} <span className="font-mono text-ui-caption">#{m.fact_id}</span> {m.fact_title} <Badge>{m.role}</Badge> {m.manual && <Badge tone="info">{tr("人工", "Manual")}</Badge>}
                  </div>
                  {m.story_public_id && (
                    <div className="mt-0.5">
                      {tr("事件", "Story")} <a className="text-accent" href={`/story/${m.story_public_id}`} target="_blank" rel="noreferrer">{m.story_title}</a> <span className="font-mono text-ui-caption text-ink-4">#{m.story_id}</span>
                    </div>
                  )}
                </div>
              ))}
              {c.decisions.length > 0 && (
                <ul className="mt-2 space-y-1 text-ui-caption-lg">
                  {c.decisions.map((d, i) => (
                    <li key={i} className="flex flex-wrap gap-2">
                      <span className="num text-ink-4">{stamp(d.created_at)}</span>
                      <Badge>{d.verdict}</Badge>
                      {d.fact_id && <span>{tr("事实 #", "Fact #")}{d.fact_id}</span>}
                      {d.receipt_id && <span className="text-ink-4">{tr("回执 #", "Receipt #")}{d.receipt_id}</span>}
                    </li>
                  ))}
                </ul>
              )}
              <div className="mt-2 flex flex-wrap gap-2">
                <Button size="sm" onClick={() => setDialog("group")}>{tr("重新归组", "Regroup")}</Button>
                {c.membership.length > 0 && <Button size="sm" onClick={() => setDialog("detach")}>{tr("移出事件", "Remove from story")}</Button>}
                {story?.story_id && <Button size="sm" onClick={() => setDialog("merge")}>{tr("把这个事件并入…", "Merge this story into…")}</Button>}
              </div>
            </Step>
            <Step title={tr("投递", "Deliveries")} last meta={tr(`${c.deliveries.length} 条`, `${c.deliveries.length} entries`)} tone={c.deliveries.some((d) => d.status === "unknown") ? "bad" : c.deliveries.length ? "accent" : "muted"}>
              {c.deliveries.length ? (
                <ul className="space-y-1">
                  {c.deliveries.map((d, i) => (
                    <li key={i} className="flex flex-wrap gap-2">
                      <span>{d.target_key}</span>
                      <Badge tone={d.status === "sent" ? "ok" : d.status === "unknown" ? "bad" : "muted"}>{d.status}</Badge>
                      <span className="num text-ink-4">{stamp(d.created_at)}{d.sent_at ? ` → ${stamp(d.sent_at)}` : ""}</span>
                    </li>
                  ))}
                </ul>
              ) : (
                <span className="text-ink-4">{tr("没有推送记录", "No deliveries")}</span>
              )}
            </Step>
          </ol>
        </Card>

        <div className="space-y-5">
          <Card title={tr("原始信息", "Source material")}>
            <KV
              items={[
                [tr("原标题", "Original title"), a.title],
                [tr("作者", "Author"), a.author],
                [tr("语言", "Language"), a.language],
                [tr("身份键", "Identity key"), <span className="break-all font-mono text-ui-caption-md">{a.identity_key}</span>],
              ]}
            />
          </Card>
          <Card title={tr("修改记录", "Revision history")}>
            {c.history.length ? (
              <ul className="space-y-3 text-ui-caption-lg">
                {c.history.map((h, i) => (
                  <li key={i}>
                    <div className="text-ink-2"><span className="font-medium">{h.action}</span> · {h.actor} · {stamp(h.created_at)}</div>
                    {h.reason && <div className="text-ink-3">{h.reason}</div>}
                  </li>
                ))}
              </ul>
            ) : (
              <Empty>{tr("没有人工操作", "No manual changes")}</Empty>
            )}
          </Card>
        </div>
      </div>

      <ReasonDialog
        open={dialog === "seo"}
        title={p?.indexable ? tr("取消搜索收录", "Remove from search index") : tr("标记为可收录", "Allow search indexing")}
        description={
          p?.indexable
            ? tr("详情页改回 noindex 并移出站点地图；即使是精选，也不再自动收录，直到重新标记。", "Sets the detail page to noindex and removes it from the sitemap. Top picks stay excluded until indexing is enabled again.")
            : tr("详情页默认 noindex，精选内容自动收录。标记后（仅在公开状态下）改为 index、进入站点地图，并在下一次 IndexNow 提交。适合有独立价值、摘要与正文完整的内容。", "Mark this public page as indexable to put it in the sitemap and the next IndexNow submission. Use this for complete, useful articles.")
        }
        confirmLabel={p?.indexable ? tr("取消收录", "Remove from index") : tr("标记收录", "Allow indexing")}
        busy={pending === "seo"}
        onClose={() => setDialog(null)}
        onSubmit={async (reason) => (await run("POST", `${base}/seo`, { indexed: !p?.indexable, reason }, { label: "seo", success: p?.indexable ? tr("已取消收录", "Removed from search index") : tr("已标记为可收录", "Search indexing enabled") })) !== null}
      />

      <ReasonDialog
        open={dialog === "visibility"}
        title={tr("公开范围", "Visibility")}
        description={tr("改动会同时作用于网页、API、RSS、MCP、同步流和搜索索引，并刷新缓存。来源方要求下架时，先核实身份与范围。", "Changes apply to the website, API, RSS, MCP, sync and search index and invalidate cached pages. Verify the source's identity and the requested scope before removing content.")}
        danger={visibility === "withdrawn"}
        confirmLabel={tr("应用", "Apply")}
        busy={pending === "visibility"}
        onClose={() => setDialog(null)}
        onSubmit={async (reason) => (await run("POST", `${base}/visibility`, { visibility, reason, version }, { label: "visibility", success: tr("公开范围已更新", "Visibility updated") })) !== null}
      >
        <div className="grid gap-2 sm:grid-cols-3">
          {([
            ["public", tr("公开", "Public"), tr("正常展示", "Show normally")],
            ["summary-only", tr("仅摘要", "Summary only"), tr("不展示正文，保留标题摘要", "Keep the title and summary and hide the body")],
            ["withdrawn", tr("下架", "Withdraw"), tr("所有出口移除，链接 404", "Remove from public outputs and invalidate the link")],
          ] as const).map(([v, label, hint]) => (
            <label key={v} className={`cursor-pointer rounded-card p-3 ring-1 transition-colors ${visibility === v ? "bg-accent-soft ring-accent" : "ring-line-strong hover:bg-bg-sunk"}`}>
              <input type="radio" name="visibility" className="sr-only" checked={visibility === v} onChange={() => setVisibility(v)} />
              <div className="text-ui-label-lg font-medium text-ink">{label}</div>
              <div className="mt-0.5 text-ui-caption text-ink-3">{hint}</div>
            </label>
          ))}
        </div>
      </ReasonDialog>

      <ReasonDialog
        open={dialog === "override"}
        title={tr("人工修正", "Manual correction")}
        description={tr("人工值优先于模型输出，之后的重处理不会覆盖；留空的字段不修正，已有的修正留空即清除。", "Manual values survive reprocessing. Clear a field to remove its override.")}
        confirmLabel={tr("保存修正", "Save correction")}
        busy={pending === "override"}
        onClose={() => setDialog(null)}
        onSubmit={async (reason) => {
          const next: Record<string, unknown> = {};
          const clear: string[] = [];
          for (const k of ["title", "summary", "reason"] as const) {
            if (fields[k].trim()) next[k] = fields[k].trim();
            else if (c.override?.fields[k] !== undefined) clear.push(k);
          }
          if (fields.category) next.category = fields.category;
          else if (c.override?.fields.category !== undefined) clear.push("category");
          if (fields.tags.trim()) next.tags = fields.tags.split(/[,，]/).map((t) => t.trim()).filter(Boolean);
          else if (c.override?.fields.tags !== undefined) clear.push("tags");
          if (fields.scoreMode === "none") next.score = null;
          else if (fields.scoreMode === "value") next.score = Number(fields.score);
          else if (c.override?.fields.score !== undefined) clear.push("score");
          for (const k of ["selected", "silent"] as const) {
            if (fields[k] === "true" || fields[k] === "false") next[k] = fields[k] === "true";
            else if (c.override?.fields[k] !== undefined) clear.push(k);
          }
          return (await run("POST", `${base}/override`, { fields: next, clear, reason, version }, { label: "override", success: tr("修正已保存并重新发布", "Correction saved and republished") })) !== null;
        }}
      >
        <Field label={tr("标题", "Title")}><Input value={fields.title} placeholder={p?.title ?? ""} onChange={(e) => setFields({ ...fields, title: e.target.value })} /></Field>
        <Field label={tr("摘要", "Summary")}><Textarea rows={3} value={fields.summary} placeholder={p?.summary ?? ""} onChange={(e) => setFields({ ...fields, summary: e.target.value })} /></Field>
        <Field label={tr("推荐理由", "Why it matters")}><Textarea rows={2} value={fields.reason} placeholder={p?.reason ?? ""} onChange={(e) => setFields({ ...fields, reason: e.target.value })} /></Field>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label={tr("栏目", "Category")}>
            <Select value={fields.category} onChange={(e) => setFields({ ...fields, category: e.target.value })}>
              <option value="">{tr("不修正", "Keep current value")}</option>
              {CATEGORY_KEYS.map((k) => <option key={k} value={k}>{categoryLabel(k, locale)}</option>)}
            </Select>
          </Field>
          <Field label={tr("标签（逗号分隔）", "Tags (comma-separated)")}><Input value={fields.tags} onChange={(e) => setFields({ ...fields, tags: e.target.value })} /></Field>
          <Field label={tr("评分", "Score")}>
            <Select value={fields.scoreMode} onChange={(e) => setFields({ ...fields, scoreMode: e.target.value })}>
              <option value="">{tr("按模型", "Use model score")}</option>
              <option value="none">{tr("撤销评分", "Clear score")}</option>
              <option value="value">{tr("人工评分", "Manual score")}</option>
            </Select>
          </Field>
          {fields.scoreMode === "value" && <Field label={tr("分数（0–100）", "Score (0–100)")}><Input type="number" min={0} max={100} step="any" required value={fields.score} onChange={(e) => setFields({ ...fields, score: e.target.value })} /></Field>}
          <Field label={tr("精选", "Top pick")}>
            <Select value={fields.selected} onChange={(e) => setFields({ ...fields, selected: e.target.value })}>
              <option value="">{tr("按模型", "Use model decision")}</option>
              <option value="true">{tr("强制入选", "Force selection")}</option>
              <option value="false">{tr("强制不选", "Force exclusion")}</option>
            </Select>
          </Field>
          <Field label={tr("推送", "Notifications")}>
            <Select value={fields.silent} onChange={(e) => setFields({ ...fields, silent: e.target.value })}>
              <option value="">{tr("正常", "Normal")}</option>
              <option value="true">{tr("静默（入选也不推送）", "Mute even if selected")}</option>
              <option value="false">{tr("取消静默", "Unmute")}</option>
            </Select>
          </Field>
        </div>
      </ReasonDialog>

      <ReasonDialog
        open={dialog === "analyze"}
        title={tr("对当前修订重新评估", "Re-evaluate this revision")}
        description={tr("会发起一次新的模型调用（计费并记录回执）。同一次提交重复点击不会重复收费。", "This queues a billed model call with a receipt. Repeating the same submission does not bill twice.")}
        requireReason={false}
        confirmLabel={tr("重新评估", "Re-evaluate")}
        busy={pending === "analyze"}
        onClose={() => setDialog(null)}
        onSubmit={async () => (await run("POST", `${base}/rerun`, { step: "analyze" }, { label: "analyze", success: tr("已加入评估队列", "Queued for evaluation") })) !== null}
      />
      <ReasonDialog
        open={dialog === "presentation"}
        title={tr("刷新正文展示", "Refresh body display")}
        description={tr("先检查原网页的图片、链接和排版变化。文字内容相同时保留现有摘要、译文、精选和事件归属。", "Check source images, links and layout. If its wording is unchanged, retain its summary, translations, selection and story.")}
        requireReason={false}
        confirmLabel={presentation?.ready && presentation.changed ? tr("应用展示更新", "Apply display update") : tr("预览变化", "Preview changes")}
        busy={pending === "presentation"}
        onClose={() => setDialog(null)}
        onSubmit={async () => {
          const apply = presentation?.ready && presentation.changed;
          const result = await run<AdminPresentationRefresh>("POST", `${base}/rerun`,
            { step: "presentation", ...(apply ? { version: presentation.version } : { preview: true }) },
            { label: "presentation", revalidate: !!apply, ...(apply ? { success: tr("正文展示已更新", "Body display updated") } : {}) });
          if (!result) { setPresentation(null); return false; }
          setPresentation(result);
          return result.applied;
        }}
      >
        {presentation && <div className="space-y-2 text-ui-label text-ink-2">
          <p>{tr("图片", "Images")} {presentation.images.before} → {presentation.images.after}{tr("，链接", ", links")} {presentation.links.before} → {presentation.links.after}{tr("。", ".")}</p>
          <p>{presentation.reason ?? (presentation.changed ? tr("可以应用本次展示更新。", "The display update can be applied.") : tr("当前正文展示无需更新。", "The current body display is up to date."))}</p>
          {presentation.translation === "reused" && <p>{tr("中文译文会保留原有文字，并同步图片和链接。", "The Chinese translation retains its wording and receives the new images and links.")}</p>}
        </div>}
      </ReasonDialog>
      <ReasonDialog
        open={dialog === "extract"}
        title={tr("重新抽取正文", "Extract body again")}
        requireReason={false}
        confirmLabel={tr("重新抽取", "Extract again")}
        busy={pending === "extract"}
        onClose={() => setDialog(null)}
        onSubmit={async () => (await run("POST", `${base}/rerun`, { step: "extract" }, { label: "extract", success: tr("已加入抽取队列", "Queued for extraction") })) !== null}
      />
      <ReasonDialog
        open={dialog === "group"}
        title={tr("重新归组", "Regroup")}
        description={tr("人工归组的成员关系不会被覆盖。", "Manual story assignments stay in place.")}
        requireReason={false}
        confirmLabel={tr("重新归组", "Regroup")}
        busy={pending === "group"}
        onClose={() => setDialog(null)}
        onSubmit={async () => (await run("POST", `${base}/rerun`, { step: "group" }, { label: "group", success: tr("已加入归组队列", "Queued for regrouping") })) !== null}
      />
      <ReasonDialog
        open={dialog === "detach"}
        title={tr("移出事件", "Remove from story")}
        description={tr("这条内容会作为独立内容展示，事件页随之更新。", "This item will appear on its own and the story will update.")}
        danger
        confirmLabel={tr("移出", "Remove")}
        busy={pending === "detach"}
        onClose={() => setDialog(null)}
        onSubmit={async (reason) => (await run("POST", `${base}/detach`, { reason }, { label: "detach", success: tr("已移出事件", "Removed from story") })) !== null}
      />
      <ReasonDialog
        open={dialog === "merge"}
        title={tr("合并事件", "Merge stories")}
        description={tr(`把事件 #${story?.story_id}（${story?.story_title ?? ""}）并入另一个事件；旧链接会跳转到新事件。`, `Merge story #${story?.story_id} (${story?.story_title ?? ""}) into another story. Existing links will redirect.`)}
        danger
        confirmLabel={tr("合并", "Merge")}
        busy={pending === "merge"}
        onClose={() => setDialog(null)}
        onSubmit={async (reason) => {
          if (!/^\d+$/.test(mergeInto.trim())) return false;
          return (await run("POST", "/api/admin/stories/merge", { from: story!.story_id, into: Number(mergeInto), reason }, { label: "merge", success: tr("事件已合并", "Stories merged") })) !== null;
        }}
      >
        <Field label={tr("并入的目标事件编号", "Destination story ID")} hint={tr("在目标事件任一内容的诊断页里可以看到 #编号", "Find the numeric ID on the diagnostics page of an item in the destination story")}>
          <Input inputMode="numeric" value={mergeInto} onChange={(e) => setMergeInto(e.target.value)} placeholder={tr("例如 1234", "For example, 1234")} />
        </Field>
      </ReasonDialog>
    </AdminPage>
  );
}
