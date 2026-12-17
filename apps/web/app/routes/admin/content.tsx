import { CATEGORY_KEYS, categoryLabel, isCategoryKey } from "@aihot/contracts/taxonomy";
import { DomainBadges, DomainOptions } from "../../features/admin/taxonomy";
import { useAdminLocale, useAdminT } from "../../features/admin/locale";
import { SITE } from "@aihot/site";
import { Form } from "react-router";
import type { Route } from "./+types/content";
import type { AdminContentRow, AdminContentSearch } from "@aihot/contracts/admin";
import { adminGet } from "../../lib/admin.server";
import { VISIBILITY_LABEL } from "../../features/admin/labels";
import { AdminPage, Badge, Button, Card, DataTable, Empty, Input, Select, Time } from "../../features/admin/ui";
import { Link, useNavigate } from "../../lib/link";


export async function loader({ request }: Route.LoaderArgs) {
  const query = new URL(request.url).searchParams;
  const q = query.get("q")?.trim() ?? "";
  const category = query.get("category") ?? "";
  const domain = query.get("domain") ?? "";
  if (!q && !category && !domain) return { q, category, domain, rows: [] as AdminContentRow[] };
  const { rows } = await adminGet<AdminContentSearch>(request, `/api/admin/content?${new URLSearchParams({ q, category, domain })}`);
  return { q, category, domain, rows };
}

export const meta: Route.MetaFunction = () => [{ title: `Content diagnostics · ${SITE.name} Admin` }];

export default function Content({ loaderData }: Route.ComponentProps) {
  const tr = useAdminT();
  const { q, category, domain, rows } = loaderData;
  const locale = useAdminLocale();
  const filtered = Boolean(q || category || domain);
  const navigate = useNavigate();
  return (
    <AdminPage title={tr("内容诊断", "Content diagnostics")} subtitle={tr("按 ID、原文链接或标题找到任何一条内容，看它从信源到公开出口的完整链路；下架、仅摘要、人工修正和重处理都在详情页。", "Find an item by ID, original URL or title and inspect its path from source to publication. Open the item to withdraw, correct or reprocess it.")}>
      <Form method="get" key={JSON.stringify([q, category, domain])} className="mb-5 grid gap-2 md:grid-cols-[minmax(12rem,1fr)_minmax(0,12rem)_minmax(0,15rem)_auto]">
        <Input name="q" defaultValue={q} placeholder={tr("内容 ID、URL 或标题关键词", "Item ID, URL or title keyword")} aria-label={tr("搜索内容", "Search content")} />
        <Select name="category" aria-label={tr("主分类", "Primary category")} defaultValue={category}>
          <option value="">{tr("全部分类", "All categories")}</option>
          <option value="pending">{tr("未分类", "Uncategorized")}</option>
          {CATEGORY_KEYS.map(key => <option key={key} value={key}>{categoryLabel(key, locale)}</option>)}
        </Select>
        <Select name="domain" aria-label={tr("领域", "Domain")} defaultValue={domain}><DomainOptions /></Select>
        <Button type="submit" tone="primary">{tr("查找", "Search")}</Button>
      </Form>
      {filtered && (
        <Card pad={false} title={q ? tr(`“${q}” 的结果`, `Results for “${q}”`) : tr("筛选结果", "Filtered results")} right={<span>{rows.length === 50 ? tr("仅显示最近 50 条", "Latest 50 results") : tr(`${rows.length} 条`, `${rows.length} results`)}</span>}>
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
                    <div className="mt-1 flex flex-wrap gap-1">
                      <Badge tone="accent">{isCategoryKey(r.category) ? categoryLabel(r.category, locale) : r.category ?? tr("未分类", "Uncategorized")}</Badge>
                      <DomainBadges tags={r.tags} />
                    </div>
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
      {!filtered && <Empty>{tr("输入 ID、链接、标题，或选择分类与领域。", "Enter an ID, URL, or title, or filter by category and domain.")}</Empty>}
    </AdminPage>
  );
}
