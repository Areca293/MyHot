import { useAdminT } from "../../features/admin/locale";
import { ADMIN, SITE } from "@aihot/site";
import { useState } from "react";
import { Form, useSearchParams } from "react-router";
import type { Route } from "./+types/feedback";
import type { AdminFeedback, AdminFeedbackRow } from "@aihot/contracts/admin";
import { adminGet } from "../../lib/admin.server";
import { useAdminAction } from "../../features/admin/action";
import { useAdminTime } from "../../features/admin/format";
import { FEEDBACK_KIND, FEEDBACK_STATUS } from "../../features/admin/labels";
import { AdminPage, Badge, Button, Card, Empty, FilterChips, Input, Pager, ReasonDialog, Select, Textarea, Time } from "../../features/admin/ui";



export async function loader({ request }: Route.LoaderArgs) {
  return adminGet<AdminFeedback>(request, `/api/admin/feedback${new URL(request.url).search}`);
}

export const meta: Route.MetaFunction = () => [{ title: `Feedback · ${SITE.name} Admin` }];

const TONE: Record<string, "accent" | "warn" | "ok" | "muted"> = { new: "accent", triaged: "warn", replied: "ok", resolved: "ok", spam: "muted" };
/** The pool's names, offered while naming a suggestion so the same idea keeps one name. */
const IDEAS_LIST = "feedback-ideas";

function FeedbackCard({ f }: { f: AdminFeedbackRow }) {
  const tr = useAdminT();
  const { run, pending } = useAdminAction();
  const [note, setNote] = useState(f.note ?? "");
  const [idea, setIdea] = useState(f.idea ?? "");
  const [dialog, setDialog] = useState<null | "ban" | "email-ban" | "erase">(null);
  const base = `/api/admin/feedback/${f.id}`;
  const version = new Date(f.updated_at).toISOString();
  const edited = note !== (f.note ?? "") || idea !== (f.idea ?? "");
  return (
    <article className="rounded-panel bg-surface p-4 ring-1 ring-line">
      <div className="flex flex-wrap items-center gap-2 text-ui-caption-lg text-ink-3">
        <span className="num font-medium text-ink-2">#{f.id}</span>
        <Badge tone={TONE[f.status] ?? "muted"}>{tr(FEEDBACK_STATUS[f.status] ?? f.status)}</Badge>
        {f.kind && <Badge tone="info">{tr(FEEDBACK_KIND[f.kind] ?? f.kind)}</Badge>}
        {f.idea && <Badge tone="muted" title={tr("归入建议池的这一条", "Example assigned to this suggestion")}>{f.idea}</Badge>}
        <Time at={f.created_at} />
        {f.email && <a className="text-accent" href={`mailto:${f.email}`}>{f.email}</a>}
        {f.page_url && <a className="max-w-[320px] truncate hover:text-accent" href={f.page_url} target="_blank" rel="noreferrer">{f.page_url}</a>}
        {f.from_source > 1 && <Badge tone="info" title={tr("同一来源（IP 与浏览器家族的不可逆标识）", "Same origin (an irreversible identifier derived from IP and browser family)")}>{tr("同来源", "Same origin")} {f.from_source} {tr("条", "submissions")}</Badge>}
        {f.banned && <Badge tone="bad">{tr("来源已封禁", "Origin blocked")}</Badge>}
        {f.email_banned && <Badge tone="bad">{tr("邮箱已临时封禁", "Email temporarily blocked")}</Badge>}
        {!f.forwarded_at && f.status === "new" && (
          <Badge tone="warn" title={f.forward_error && f.forward_error !== "pending" ? tr(`还没有转发到内部飞书群：${f.forward_error}`, `Awaiting forwarding to the internal Feishu group: ${f.forward_error}`) : tr("还没有转发到内部飞书群", "Awaiting forwarding to the internal Feishu group")}>{tr("未转发", "Not forwarded")}</Badge>
        )}
      </div>
      <p className="mt-2.5 whitespace-pre-wrap text-ui-body-sm leading-relaxed text-ink">{f.content}</p>
      {f.screenshot === "local" && (
        <a href={`${base}/screenshot`} target="_blank" rel="noreferrer" className="mt-2 inline-block">
          <img src={`${base}/screenshot`} alt={tr("反馈截图", "Feedback screenshot")} loading="lazy" className="max-h-48 rounded-control ring-1 ring-line" />
        </a>
      )}
      {f.screenshot === "feishu" && <p className="mt-2 text-ui-caption-lg text-ink-4">{tr("截图已随反馈转到内部飞书群。", "The screenshot was forwarded with the feedback.")}</p>}
      {f.screenshot === "gone" && <p className="mt-2 text-ui-caption-lg text-ink-4">{tr("截图未能转到飞书，已删除。", "The screenshot was removed after forwarding failed.")}</p>}
      <div className="mt-3 grid gap-2 sm:grid-cols-[180px_1fr_auto] sm:items-start">
        <div className="grid gap-2">
          <Select
            aria-label={tr("处理状态", "Status")}
            value={f.status}
            disabled={!!pending}
            onChange={(e) => run("PATCH", base, { status: e.target.value, version }, { label: "status", success: tr("状态已更新", "Status updated") })}
          >
            {Object.entries(FEEDBACK_STATUS).map(([k, v]) => <option key={k} value={k}>{tr(v)}</option>)}
          </Select>
          <Select
            aria-label={tr("类型", "Type")}
            value={f.kind ?? ""}
            disabled={!!pending}
            onChange={(e) => run("PATCH", base, { kind: e.target.value || null, version }, { label: "kind", success: tr("类型已更新", "Type updated") })}
          >
            <option value="">{tr("未分类", "Unclassified")}</option>
            {Object.entries(FEEDBACK_KIND).map(([k, v]) => <option key={k} value={k}>{tr(v)}</option>)}
          </Select>
        </div>
        <div className="grid gap-2">
          <Textarea rows={1} className="!min-h-[38px]" placeholder={tr("处理备注（仅内部可见）", "Internal notes")} value={note} onChange={(e) => setNote(e.target.value)} />
          {f.kind === "suggestion" && (
            <Input list={IDEAS_LIST} aria-label={tr("归入的建议", "Suggestion group")} placeholder={tr("归入的建议（同一需求用同一个名字）", "Use the same name for feedback about the same request")} value={idea} onChange={(e) => setIdea(e.target.value)} />
          )}
        </div>
        <div className="flex flex-wrap gap-1.5">
          <Button size="md" disabled={!edited} busy={pending === "note"} onClick={() => run("PATCH", base, { note: note || null, ...(f.kind === "suggestion" ? { idea: idea || null } : {}), version }, { label: "note", success: tr("已保存", "Saved") })}>
            {tr("保存", "Save")}
          </Button>
          <Button tone="ghost" onClick={() => setDialog(f.banned ? null : "ban")} disabled={f.banned} title={tr("拒绝这个来源的后续反馈", "Reject future feedback from this origin")}>{tr("封禁来源", "Block origin")}</Button>
          {f.email && <Button tone="ghost" onClick={() => setDialog("email-ban")} disabled={f.email_banned} title={tr("拒绝填写这个邮箱的反馈，48 小时后自动解除", "Reject feedback using this email for 48 hours")}>{tr("临时封禁邮箱", "Temporarily block email")}</Button>}
          <Button tone="ghost" onClick={() => setDialog("erase")} title={tr("按隐私说明删除提交者的资料", "Erase the sender's details under the privacy notice")}>{tr("删除资料", "Erase details")}</Button>
        </div>
      </div>
      <ReasonDialog
        open={dialog === "ban"}
        title={tr("封禁这个反馈来源", "Block this feedback origin")}
        description={tr(`同一来源之后提交反馈会被拒绝。来源标识不可还原成 IP。${ADMIN?.banNote ?? ""}`, `Future submissions from this origin will be rejected. Its identifier cannot be reversed to reveal the IP. ${ADMIN?.banNote ?? ""}`)}
        danger
        confirmLabel={tr("封禁", "Block")}
        onClose={() => setDialog(null)}
        onSubmit={async (reason) => (await run("POST", "/api/admin/feedback-bans", { sourceHash: f.source_hash, reason }, { label: "ban", success: tr("已封禁", "Blocked") })) !== null}
      />
      <ReasonDialog
        open={dialog === "email-ban"}
        title={tr("临时封禁这个反馈邮箱", "Temporarily block this email")}
        description={tr("填写这个邮箱的反馈将暂停 48 小时，换网络或浏览器也生效。邮箱未经验证，请只在确认持续滥用后使用；不会连带封禁其他邮箱或访问网页。", "Feedback using this unverified email will be rejected for 48 hours across networks and browsers. Use this only for sustained abuse. The block applies to this address only.")}
        danger
        confirmLabel={tr("封禁 48 小时", "Block for 48 hours")}
        onClose={() => setDialog(null)}
        onSubmit={async (reason) => (await run("POST", "/api/admin/feedback-bans", { feedbackId: f.id, reason }, { label: "email-ban", success: tr("邮箱已临时封禁 48 小时", "Email blocked for 48 hours") })) !== null}
      />
      <ReasonDialog
        open={dialog === "erase"}
        title={tr("删除提交者资料", "Erase sender details")}
        description={tr("删除正文、邮箱、页面地址和截图，只保留处理记录。不可恢复。", "Permanently remove the message, email, page address and screenshot. Keep the handling record.")}
        danger
        confirmLabel={tr("删除", "Erase")}
        onClose={() => setDialog(null)}
        onSubmit={async (reason) => (await run("POST", `${base}/erase`, { reason }, { label: "erase", success: tr("资料已删除", "Details erased") })) !== null}
      />
    </article>
  );
}

export default function FeedbackAdmin({ loaderData }: Route.ComponentProps) {
  const tr = useAdminT();
  const stamp = useAdminTime();
  const { rows, counts, kinds, ideas, bans, page } = loaderData;
  const [sp] = useSearchParams();
  const { run } = useAdminAction();
  const total = Object.values(counts).reduce((a, b) => a + b, 0);
  return (
    <AdminPage title={tr("反馈", "Feedback")} subtitle={ADMIN?.feedbackNote}>
      <div className="mb-4 flex flex-col gap-3 lg:flex-row lg:items-start lg:justify-between">
        <div className="flex flex-col gap-2">
          <FilterChips
            param="status"
            options={[{ value: "", label: tr("全部", "All statuses"), count: total }, ...Object.entries(FEEDBACK_STATUS).map(([k, v]) => ({ value: k, label: tr(v), count: counts[k] ?? 0 }))]}
          />
          <FilterChips
            param="kind"
            resets={["idea"]}
            options={[{ value: "", label: tr("全部类型", "All types") }, ...Object.entries(FEEDBACK_KIND).map(([k, v]) => ({ value: k, label: tr(v), count: kinds[k] ?? 0 }))]}
          />
        </div>
        <Form method="get" className="w-full max-w-xs">
          {["status", "kind", "idea"].map((k) => sp.get(k) && <input key={k} type="hidden" name={k} value={sp.get(k)!} />)}
          <Input name="q" defaultValue={sp.get("q") ?? ""} placeholder={tr("搜索内容、邮箱、页面", "Search message, email or page")} aria-label={tr("搜索反馈", "Search feedback")} />
        </Form>
      </div>
      {sp.get("kind") === "suggestion" && ideas.length > 0 && (
        <Card className="mb-4" title={tr("建议池", "Suggestions")} right={tr("按提出人数排序", "By number of people requesting")}>
          <FilterChips param="idea" options={[{ value: "", label: tr("全部建议", "All suggestions") }, ...ideas.map((i) => ({ value: i.idea, label: i.idea, count: i.people }))]} />
        </Card>
      )}
      <datalist id={IDEAS_LIST}>{ideas.map((i) => <option key={i.idea} value={i.idea} />)}</datalist>
      <div className="space-y-3">
        {rows.length ? rows.map((f) => <FeedbackCard key={`${f.id}-${f.updated_at}`} f={f} />) : <Card><Empty>{tr("没有符合条件的反馈", "No matching feedback")}</Empty></Card>}
      </div>
      <Pager page={page} hasMore={rows.length === 50} />
      {bans.length > 0 && (
        <Card className="mt-8" title={tr("反馈封禁", "Feedback blocks")}>
          <ul className="space-y-2 text-ui-label">
            {bans.map((b) => (
              <li key={b.source_hash} className="flex flex-wrap items-center justify-between gap-2">
                <span>
                  {b.source_hash.startsWith("email:") ? tr("邮箱", "Email") : tr("来源", "Origin")} · <span className="break-all font-mono text-ui-caption text-ink-3">{b.source_hash}</span> · {b.reason} · {b.created_by} · {stamp(b.created_at, true)}
                  {b.expires_at && <span> · {stamp(b.expires_at, true)} {tr("自动解除", "Expires automatically")}</span>}
                </span>
                <Button size="sm" tone="ghost" onClick={() => run("DELETE", `/api/admin/feedback-bans/${encodeURIComponent(b.source_hash)}`, undefined, { label: `unban-${b.source_hash}`, success: tr("已解除封禁", "Block lifted") })}>
                  {tr("解除", "Unblock")}
                </Button>
              </li>
            ))}
          </ul>
        </Card>
      )}
    </AdminPage>
  );
}
