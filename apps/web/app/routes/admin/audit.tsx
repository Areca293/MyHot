import { useAdminT } from "../../features/admin/locale";
import { SITE } from "@aihot/site";
import { Form, useSearchParams } from "react-router";
import type { Route } from "./+types/audit";
import type { AdminAudit } from "@aihot/contracts/admin";
import { adminGet } from "../../lib/admin.server";
import { useAdminTime } from "../../features/admin/format";
import { AdminPage, Card, DataTable, Input, Json, Pager } from "../../features/admin/ui";
import { Link } from "../../lib/link";


export async function loader({ request }: Route.LoaderArgs) {
  return adminGet<AdminAudit>(request, `/api/admin/audit${new URL(request.url).search}`);
}

export const meta: Route.MetaFunction = () => [{ title: `Audit log · ${SITE.name} Admin` }];

function subjectLink(subject: string | null) {
  if (!subject) return null;
  const [kind, id] = [subject.slice(0, subject.indexOf(":")), subject.slice(subject.indexOf(":") + 1)];
  if (kind === "content") return <Link className="text-accent [overflow-wrap:anywhere]" to={`/admin/content/${id}`}>{subject}</Link>;
  if (kind === "source") return <Link className="text-accent [overflow-wrap:anywhere]" to={`/admin/sources/${encodeURIComponent(id)}`}>{subject}</Link>;
  return <span className="font-mono text-ui-caption [overflow-wrap:anywhere]">{subject}</span>;
}

export default function Audit({ loaderData }: Route.ComponentProps) {
  const tr = useAdminT();
  const stamp = useAdminTime();
  const [sp] = useSearchParams();
  return (
    <AdminPage title={tr("审计记录", "Audit log")} subtitle={tr("所有人工操作：谁、何时、改了什么、为什么。", "Who made each change, when, and why.")}>
      <Form method="get" className="mb-4 flex flex-col gap-2 sm:max-w-xl sm:flex-row">
        <Input name="action" defaultValue={sp.get("action") ?? ""} placeholder={tr("操作前缀，例如 content. 或 source.", "Action prefix, such as content. or source.")} aria-label={tr("按操作筛选", "Filter by action")} />
        <Input name="subject" defaultValue={sp.get("subject") ?? ""} placeholder={tr("对象，例如 source:openai-blog", "Object, such as source:openai-blog")} aria-label={tr("按对象筛选", "Filter by object")} />
      </Form>
      <Card pad={false}>
        <DataTable
          rows={loaderData.rows}
          rowKey={(r) => r.id}
          empty={tr("没有记录", "No records")}
          columns={[
            { key: "t", label: tr("时间", "Time"), render: (r) => <span className="num whitespace-nowrap">{stamp(r.created_at, true)}</span> },
            { key: "a", role: "primary", label: tr("操作", "Action"), render: (r) => <span className="font-mono text-ui-caption-lg text-ink">{r.action}</span> },
            { key: "s", label: tr("对象", "Object"), render: (r) => subjectLink(r.subject) },
            { key: "who", label: tr("操作人", "Actor"), render: (r) => r.actor },
            { key: "r", role: "block", label: tr("原因", "Reason"), render: (r) => (r.reason ? <span className="text-ink-2 break-words">{r.reason}</span> : null) },
            { key: "d", role: "block", label: tr("变化", "Changes"), render: (r) => (r.before || r.after ? <Json value={{ before: r.before, after: r.after }} label={tr("前后", "Before and after")} /> : null) },
          ]}
        />
      </Card>
      <Pager page={loaderData.page} hasMore={loaderData.rows.length === 100} />
    </AdminPage>
  );
}
