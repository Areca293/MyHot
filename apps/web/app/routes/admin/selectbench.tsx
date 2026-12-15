import { useAdminT } from "../../features/admin/locale";
import { SITE } from "@aihot/site";
import { useRef } from "react";
import type { Route } from "./+types/selectbench";
import type { AdminSelectBenchRuns } from "@aihot/contracts/admin";
import { adminGet } from "../../lib/admin.server";
import { useAdminAction } from "../../features/admin/action";
import { useAdminTime, pct, useAdminFormats } from "../../features/admin/format";
import { AdminPage, Badge, Button, Card, Empty } from "../../features/admin/ui";
import { toast } from "../../features/admin/toast";
import { Link } from "../../lib/link";


export async function loader({ request }: Route.LoaderArgs) {
  return adminGet<AdminSelectBenchRuns>(request, "/api/admin/selectbench");
}

export const meta: Route.MetaFunction = () => [{ title: `SelectBench · ${SITE.name} Admin` }];

export default function SelectBench({ loaderData }: Route.ComponentProps) {
  const { num } = useAdminFormats();
  const tr = useAdminT();
  const stamp = useAdminTime();
  const { run, pending } = useAdminAction();
  const file = useRef<HTMLInputElement>(null);
  return (
    <AdminPage
      title="SelectBench"
      subtitle={tr("精选判断的模型对比：同一批人工金标样本，逐条比较各模型的入选决定。运行由 scripts/eval-selection.ts 产生并自动导入；也可以上传报告文件。", "Compare selection decisions across models on the same human-labeled samples. Runs from scripts/eval-selection.ts import automatically. You can also upload a report.")}
      actions={
        <>
          <input
            ref={file}
            type="file"
            accept="application/json"
            className="hidden"
            onChange={async (e) => {
              const f = e.target.files?.[0];
              e.target.value = "";
              if (!f) return;
              try {
                const report = JSON.parse(await f.text());
                await run("POST", "/api/admin/selectbench/import", { label: f.name.replace(/\.json$/, ""), report }, { label: "import", success: tr("已导入", "Imported") });
              } catch {
                toast(tr("文件不是合法的报告 JSON", "The file is not a valid JSON report"), "error");
              }
            }}
          />
          <Button busy={pending === "import"} onClick={() => file.current?.click()}>{tr("导入报告", "Import report")}</Button>
        </>
      }
    >
      {loaderData.runs.length ? (
        <div className="space-y-4">
          {loaderData.runs.map((r) => {
            const best = [...r.models].sort((a, b) => (r.summary[b]?.f1 ?? 0) - (r.summary[a]?.f1 ?? 0))[0];
            return (
              <Card
                key={r.id}
                title={<Link to={`/admin/selectbench/${r.id}`} className="hover:text-accent">{r.label}</Link>}
                right={<span>{stamp(r.created_at, true)} · {r.split ?? "—"} · {num(r.sample_size)} {tr("条 ·", " samples ·")} {r.prompt_version ?? tr("提示版本未记录", "Prompt version unrecorded")}</span>}
                pad={false}
              >
                <div className="overflow-x-auto">
                  <table className="w-full min-w-[900px] text-ui-label">
                    <thead>
                      <tr className="border-b border-line text-left text-ui-caption text-ink-3">
                        {[tr("模型", "Model"), tr("有效输出准确率", "Valid-output accuracy"), tr("覆盖率", "Coverage"), tr("完整准确率", "Overall accuracy"), tr("精确率", "Precision"), tr("召回率", "Recall"), "F1", tr("入选比例", "Selection rate"), tr("金标入选", "Gold positives"), tr("失败", "Failures"), tr("平均耗时", "Average latency"), tr("输入/输出 tokens", "Input / output tokens")].map((h) => <th key={h} className="px-3 py-2 font-medium">{h}</th>)}
                      </tr>
                    </thead>
                    <tbody>
                      {r.models.map((m) => {
                        const s = r.summary[m] ?? {};
                        return (
                          <tr key={m} className="border-b border-line/70 last:border-0">
                            <td className="px-3 py-2 font-medium text-ink">{m} {m === best && r.models.length > 1 && <Badge tone="accent">{tr("有效输出 F1 最高", "Highest valid-output F1")}</Badge>}</td>
                            <td className="num px-3 py-2">{pct(s.accuracy)}</td>
                            <td className="num px-3 py-2">{pct(s.coverage)}</td>
                            <td className="num px-3 py-2 font-semibold text-ink">{pct(s.completeAccuracy)}</td>
                            <td className="num px-3 py-2">{pct(s.precision)}</td>
                            <td className="num px-3 py-2">{pct(s.recall)}</td>
                            <td className="num px-3 py-2 font-semibold text-ink">{pct(s.f1)}</td>
                            <td className="num px-3 py-2">{pct(s.selectedRate)}</td>
                            <td className="num px-3 py-2">{pct(s.goldSelectRate)}</td>
                            <td className="num px-3 py-2">{s.errors ? <span className="text-hot">{s.errors}</span> : 0}</td>
                            <td className="num px-3 py-2">{s.avgLatencyMs ? `${(s.avgLatencyMs / 1000).toFixed(1)}s` : "—"}</td>
                            <td className="num px-3 py-2 text-ink-3">{num(s.tokensIn)} / {num(s.tokensOut)}</td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
                <div className="flex items-center justify-between border-t border-line px-4 py-2 text-ui-caption-lg text-ink-3">
                  <span>{r.cases ? tr(`${num(r.cases)} 条逐条结果`, `${num(r.cases)} per-sample results`) : tr("只有汇总", "Summary only")}</span>
                  {r.cases > 0 && <Link className="text-accent" to={`/admin/selectbench/${r.id}`}>{tr("逐条浏览", "Browse samples")}</Link>}
                </div>
              </Card>
            );
          })}
        </div>
      ) : (
        <Card><Empty>{tr("还没有对比运行。运行 scripts/eval-selection.ts 后会自动出现在这里。", "No comparison runs yet. Run scripts/eval-selection.ts to import one automatically.")}</Empty></Card>
      )}
    </AdminPage>
  );
}
