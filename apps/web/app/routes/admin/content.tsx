import { useAdminT } from "../../features/admin/locale";
import { SITE } from "@aihot/site";
import { Form, useSearchParams } from "react-router";
import type { Route } from "./+types/content";
import type { AdminContentRow, AdminContentSearch } from "@aihot/contracts/admin";
import { adminGet } from "../../lib/admin.server";
import { VISIBILITY_LABEL } from "../../features/admin/labels";
import { AdminPage, Badge, Button, Card, DataTable, Empty, Input, Time } from "../../features/admin/ui";
import { Link, useNavigate } from "../../lib/link";


export async function loader({ request }: Route.LoaderArgs) {
  const q = new URL(request.url).searchParams.get("q")?.trim() ?? "";
  if (!q) return { q, rows: [] as AdminContentRow[] };
  const { rows } = await adminGet<AdminContentSearch>(request, `/api/admin/content?q=${encodeURIComponent(q)}`);
  return { q, rows };
}

export const meta: Route.MetaFunction = () => [{ title: `Content diagnostics · ${SITE.name} Admin` }];

export default function Content({ loaderData }: Route.ComponentProps) {
  const tr = useAdminT();
  const { q, rows } = loaderData;
  const [sp] = useSearchParams();
  const navigate = useNavigate();
  return (
    <AdminPage title={tr("内容诊断", "Content diagnostics")} subtitle={tr("按 ID、原文链接或标题找到任何一条内容，看它从信源到公开出口的完整链路；下架、仅摘要、人工修正和重处理都在详情页。", "Find an item by ID, original URL or title and inspect its path from source to publication. Open the item to withdraw, correct or reprocess it.")}>
      <Form method="get" className="mb-5 flex flex-col gap-2 sm:max-w-2xl sm:flex-row">
        <Input name="q" defaultValue={sp.get("q") ?? ""} placeholder={tr("内容 ID、URL 或标题关键词", "Item ID, URL or title keyword")} aria-label={tr("搜索内容", "Search content")} autoFocus />
        <Button type="submit" tone="primary">{tr("查找", "Search")}</Button>
      </Form>
      {q && (
        <Card pad={false} title={tr(`“${q}” 的结果`, `Results for “${q}”`)} right={<span>{rows.length === 50 ? tr("仅显示最近 50 条", "Latest 50 results") : tr(`${rows.length} 条`, `${rows.length} results`)}</span>}>
          <DataTable
            rows={rows}
            rowKey={(r) => r.id}
            onRowClick={(r) => navigate(`/admin/content/${r.id}`)}
            empty={tr("没有找到。URL 会先规范化再比对；标题支持中英文片段。", "No matches. URLs are normalized and title fragments can be Chinese or English.")}
            columns={[
              {
                key: "t",
                role: "primary",
                label: tr("标题", "Title"),
                render: (r) => (
                  <div className="min-w-0">
                    <Link to={`/admin/content/${r.id}`} className="font-medium text-ink hover:text-accent break-words" onClick={(e) => e.stopPropagation()}>{r.title}</Link>
                    <div className="font-mono text-ui-caption-md text-ink-4 break-all">{r.id}</div>
                  </div>
                ),
              },
              { key: "src", label: tr("信源", "Source"), render: (r) => <span className="break-words">{r.source}</span> },
              {
                key: "st",
                role: "status",
                label: tr("状态", "Status"),
                render: (r) => (
                  <span className="flex flex-wrap gap-1">
                    {r.selected && <Badge tone="accent">{tr("精选", "Top pick")}</Badge>}
                    {r.visibility && <Badge tone={r.visibility === "public" ? "muted" : "warn"}>{tr(VISIBILITY_LABEL[r.visibility] ?? r.visibility)}</Badge>}
                    {!r.visibility && <Badge>{r.processing_state}</Badge>}
                  </span>
                ),
              },
              { key: "sc", label: tr("分数", "Score"), align: "right", render: (r) => r.score ?? "—" },
              { key: "d", label: tr("发现", "Discovered"), render: (r) => <Time at={r.discovered_at} /> },
            ]}
          />
        </Card>
      )}
      {!q && <Empty>{tr("输入 ID、链接或标题开始查找。", "Enter an ID, URL or title to start.")}</Empty>}
    </AdminPage>
  );
}
