import { useState } from "react";
import { useAdminT } from "../../features/admin/locale";
import { SITE } from "@aihot/site";
import { Form, useSearchParams } from "react-router";
import type { Route } from "./+types/audit";
import type { AdminAudit } from "@aihot/contracts/admin";
import { adminGet } from "../../lib/admin.server";
import { useAdminTime } from "../../features/admin/format";
import { AdminPage, Badge, Button, ButtonLink, Card, Empty, Input, Pager } from "../../features/admin/ui";
import { Link } from "../../lib/link";


export async function loader({ request }: Route.LoaderArgs) {
  return adminGet<AdminAudit>(request, `/api/admin/audit${new URL(request.url).search}`);
}

export const meta: Route.MetaFunction = () => [{ title: `Audit log · ${SITE.name} Admin` }];

function actionTone(action: string): "ok" | "warn" | "bad" | "accent" | "info" {
  if (/(delete|erase|ban|withdraw|revoke|disable)/.test(action)) return "bad";
  if (/(release|retry|requeue|pause)/.test(action)) return "warn";
  if (/(enable|resume|ok)/.test(action)) return "ok";
  if (/(merge|switch|sync|create)/.test(action)) return "accent";
  return "info";
}

function subjectLink(subject: string | null) {
  if (!subject) return null;
  const colon = subject.indexOf(":");
  const kind = colon > 0 ? subject.slice(0, colon) : "";
  const id = colon > 0 ? subject.slice(colon + 1) : subject;
  if (kind === "content") return <Link className="font-mono text-ui-caption text-accent hover:underline break-all" to={`/admin/content/${id}`}>{subject}</Link>;
  if (kind === "source") return <Link className="font-mono text-ui-caption text-accent hover:underline break-all" to={`/admin/sources/${encodeURIComponent(id)}`}>{subject}</Link>;
  return <span className="font-mono text-ui-caption text-ink-2 break-all">{subject}</span>;
}

function AuditRow({ r }: { r: AdminAudit["rows"][number] }) {
  const tr = useAdminT();
  const stamp = useAdminTime();
  const [open, setOpen] = useState(false);
  const hasDiff = r.before !== null && r.before !== undefined || r.after !== null && r.after !== undefined;
  const hasBefore = r.before !== null && r.before !== undefined;
  const hasAfter = r.after !== null && r.after !== undefined;

  return (
    <div className="px-4 py-3">
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1.5">
        <div className="flex min-w-0 flex-wrap items-center gap-x-2.5 gap-y-1">
          <Badge tone={actionTone(r.action)}>
            <span className="font-mono">{r.action}</span>
          </Badge>
          {subjectLink(r.subject)}
          <Badge tone="muted">{r.actor}</Badge>
        </div>
        <div className="flex shrink-0 items-center gap-2.5">
          <span className="num whitespace-nowrap text-ui-caption text-ink-3">{stamp(r.created_at, true)}</span>
          {hasDiff && (
            <Button size="sm" tone={open ? "accent" : "secondary"} aria-expanded={open} onClick={() => setOpen((v) => !v)}>
              {open ? tr("收起前后", "Hide diff") : tr("前后变化", "Before & after")}
            </Button>
          )}
        </div>
      </div>
      {r.reason && (
        <p className="mt-2 text-ui-label leading-relaxed text-ink-2 break-words">{r.reason}</p>
      )}
      {open && hasDiff && (
        <div className={`mt-2.5 grid gap-3 rounded-control bg-bg-sunk/70 p-3 ring-1 ring-line ${hasBefore && hasAfter ? "lg:grid-cols-2" : ""}`}>
          {hasBefore && (
            <div className="min-w-0">
              <div className="text-ui-caption-md font-medium text-ink-3">{tr("改动前", "Before")}</div>
              <pre className="mt-1 whitespace-pre-wrap break-all font-mono text-ui-caption-md leading-relaxed text-ink-2">{JSON.stringify(r.before, null, 2)}</pre>
            </div>
          )}
          {hasAfter && (
            <div className="min-w-0">
              <div className="text-ui-caption-md font-medium text-ink-3">{tr("改动后", "After")}</div>
              <pre className="mt-1 whitespace-pre-wrap break-all font-mono text-ui-caption-md leading-relaxed text-ink-2">{JSON.stringify(r.after, null, 2)}</pre>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

export default function Audit({ loaderData }: Route.ComponentProps) {
  const tr = useAdminT();
  const [sp] = useSearchParams();
  const hasFilter = Boolean(sp.get("action") || sp.get("subject"));
  return (
    <AdminPage title={tr("审计记录", "Audit log")} subtitle={tr("所有人工操作：谁、何时、改了什么、为什么。", "Who made each change, when, and why.")}>
      <Form method="get" className="mb-4 flex flex-col gap-2 sm:max-w-2xl sm:flex-row sm:items-center">
        <Input name="action" defaultValue={sp.get("action") ?? ""} placeholder={tr("操作前缀，例如 content. 或 source.", "Action prefix, such as content. or source.")} aria-label={tr("按操作筛选", "Filter by action")} />
        <Input name="subject" defaultValue={sp.get("subject") ?? ""} placeholder={tr("对象，例如 source:openai-blog", "Object, such as source:openai-blog")} aria-label={tr("按对象筛选", "Filter by object")} />
        <div className="flex shrink-0 items-center gap-2">
          <Button type="submit" tone="primary">{tr("筛选", "Filter")}</Button>
          {hasFilter && <ButtonLink to="/admin/audit" tone="ghost">{tr("清除", "Clear")}</ButtonLink>}
        </div>
      </Form>
      <Card pad={false}>
        {loaderData.rows.length ? (
          <div className="divide-y divide-line/80">
            {loaderData.rows.map((r) => <AuditRow key={r.id} r={r} />)}
          </div>
        ) : (
          <Empty>{tr("没有记录", "No records")}</Empty>
        )}
      </Card>
      <Pager page={loaderData.page} hasMore={loaderData.rows.length === 100} />
    </AdminPage>
  );
}
