import { useAdminLocale, useAdminT } from "../../features/admin/locale";
import { L, type Text, type Translate } from "../../lib/i18n";
import { SITE } from "@aihot/site";
import { Fragment, useState } from "react";
import { useSearchParams } from "react-router";
import { categoryLabel, isCategoryKey } from "@aihot/contracts/taxonomy";
import type { Route } from "./+types/selectbench-run";
import type { AdminSelectBenchCases, AdminSelectBenchDecision } from "@aihot/contracts/admin";
import { adminGet } from "../../lib/admin.server";
import { useAdminTime, pct, useAdminFormats } from "../../features/admin/format";
import { AdminPage, Badge, Card, Empty, FilterChips, Select } from "../../features/admin/ui";
import { Link, useNavigate } from "../../lib/link";


export async function loader({ request, params }: Route.LoaderArgs) {
  return adminGet<AdminSelectBenchCases>(request, `/api/admin/selectbench/${encodeURIComponent(params.runId)}${new URL(request.url).search}`);
}

export const meta: Route.MetaFunction = ({ loaderData }) => [{ title: `${loaderData?.run.label ?? "SelectBench"} · ${SITE.name} Admin` }];

const GOLD: Record<string, [Text, "accent" | "muted" | "info"]> = { select: [L("应入选", "Select"), "accent"], reject: [L("不选", "Reject"), "muted"], either: [L("两可", "Ambiguous"), "info"] };

function verdict(d: AdminSelectBenchDecision | undefined, gold: string, tr: Translate) {
  if (!d) return <span className="text-ink-4">—</span>;
  if (d.decision === null) return <Badge tone="bad" title={d.error ?? undefined}>{tr("失败", "Failed")}</Badge>;
  const right = gold === "either" || d.decision === gold;
  return (
    <span className="inline-flex items-center gap-1.5">
      <Badge tone={right ? (d.decision === "select" ? "ok" : "muted") : "bad"}>{d.decision === "select" ? tr("入选", "Selected") : tr("不选", "Rejected")}</Badge>
      <span className="num text-ui-caption text-ink-3">{d.score ?? "—"}</span>
    </span>
  );
}

export default function SelectBenchRun({ loaderData: d }: Route.ComponentProps) {
  const { num } = useAdminFormats();
  const tr = useAdminT();
  const locale = useAdminLocale();
  const stamp = useAdminTime();
  const [sp] = useSearchParams();
  const navigate = useNavigate();
  const [open, setOpen] = useState<string | null>(null);
  const model = sp.get("model") ?? d.run.models[0]!;
  const set = (k: string, v: string | null) => {
    const next = new URLSearchParams(sp);
    if (v) next.set(k, v);
    else next.delete(k);
    navigate(`?${next}`, { preventScrollReset: true });
  };
  return (
    <AdminPage
      title={d.run.label}
      subtitle={<>{stamp(d.run.created_at, true)} · {d.run.split ?? "—"} · {num(d.run.sample_size)} {tr("条 · 提示", " samples · Prompt")} {d.run.prompt_version ?? tr("未记录", "Unrecorded")} · <Link className="text-accent" to="/admin/selectbench">{tr("全部运行", "All runs")}</Link></>}
    >
      <div className="mb-5 grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        {d.run.models.map((m) => {
          const s = d.run.summary[m] ?? {};
          return (
            <button key={m} onClick={() => set("model", m)} className={`rounded-panel p-4 text-left ring-1 transition-colors ${m === model ? "bg-accent-softer ring-accent/40" : "bg-surface ring-line hover:bg-bg-sunk/60"}`}>
              <div className="text-ui-label-lg font-semibold text-ink">{m}</div>
              <div className="num mt-1.5 text-ui-heading-lg-sm font-semibold tracking-tight text-ink">{tr("有效输出 F1", "Valid-output F1")} {pct(s.f1)}</div>
              <div className="num mt-0.5 text-ui-caption text-ink-3">{tr("有效输出准确", "Valid-output accuracy")} {pct(s.accuracy)} {tr("· 覆盖", "· Coverage")} {pct(s.coverage)} {tr("· 完整准确", "· Overall accuracy")} {pct(s.completeAccuracy)}</div>
              <div className="num mt-0.5 text-ui-caption text-ink-3">{tr("精确", "Precision")} {pct(s.precision)} {tr("· 召回", "· Recall")} {pct(s.recall)} {tr("· 金标入选", "· Gold positives")} {pct(s.goldSelectRate)}</div>
              <div className="num mt-0.5 text-ui-caption text-ink-4">{tr("误选", "False positives")} {s.fp ?? "—"} {tr("· 漏选", "· False negatives")} {s.fn ?? "—"} · {s.decisiveErrors !== undefined ? <>{tr("决定失败", "Decision failed")} {s.decisiveErrors}{s.eitherErrors ? tr(` · 两可失败 ${s.eitherErrors}`, ` · Ambiguous failures ${s.eitherErrors}`) : ""}</> : <>{tr("失败", "Failed")} {s.errors ?? 0}</>}</div>
            </button>
          );
        })}
      </div>
      <div className="mb-4 flex flex-wrap items-center gap-3">
        <FilterChips
          param="outcome"
          options={[
            { value: "", label: tr("全部", "All") },
            { value: "fp", label: tr("误选", "False positive") },
            { value: "fn", label: tr("漏选", "False negative") },
            { value: "tp", label: tr("选对", "True positive") },
            { value: "tn", label: tr("正确不选", "True negative") },
            { value: "either", label: tr("两可", "Ambiguous") },
            { value: "error", label: tr("失败", "Failed") },
          ]}
        />
        <Select className="!w-auto" aria-label={tr("样本分层", "Sample stratum")} value={sp.get("stratum") ?? ""} onChange={(e) => set("stratum", e.target.value || null)}>
          <option value="">{tr("全部分层", "All strata")}</option>
          {d.strata.map((s) => <option key={s.stratum ?? "none"} value={s.stratum ?? ""}>{s.stratum ?? tr("未分层", "Unassigned")}{tr("（", " (")}{s.n}{tr("）", ")")}</option>)}
        </Select>
        <label className="inline-flex items-center gap-2 text-ui-label text-ink-2">
          <input type="checkbox" className="size-4 accent-[var(--accent)]" checked={sp.get("disagree") === "1"} onChange={(e) => set("disagree", e.target.checked ? "1" : null)} />
          {tr("只看模型之间有分歧的", "Only show disagreements between models")}
        </label>
        <span className="text-ui-caption-lg text-ink-4">{d.rows.length === 400 ? tr("仅显示前 400 条", "First 400 shown") : tr(`${d.rows.length} 条`, `${d.rows.length} samples`)} {tr("· 筛选按", "· Filter by")} {model}</span>
      </div>
      <Card pad={false}>
        {d.rows.length ? (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[760px] text-ui-label">
              <thead>
                <tr className="border-b border-line text-left text-ui-caption text-ink-3">
                  <th className="px-3 py-2 font-medium">{tr("样本", "Sample")}</th>
                  <th className="px-3 py-2 font-medium">{tr("金标", "Gold label")}</th>
                  {d.run.models.map((m) => <th key={m} className="px-3 py-2 font-medium">{m}</th>)}
                </tr>
              </thead>
              <tbody>
                {d.rows.map((r) => (
                  <Fragment key={r.case_id}>
                    <tr className="cursor-pointer border-b border-line/70 hover:bg-bg-sunk/50" onClick={() => setOpen(open === r.case_id ? null : r.case_id)}>
                      <td className="max-w-[420px] px-3 py-2.5">
                        <div className="line-clamp-2 text-ink">{r.title}</div>
                        <div className="mt-0.5 text-ui-caption-md text-ink-4">{r.stratum ?? "—"} · {r.case_id}</div>
                      </td>
                      <td className="px-3 py-2.5"><Badge tone={GOLD[r.gold]?.[1] ?? "muted"}>{tr(GOLD[r.gold]?.[0] ?? r.gold)}</Badge></td>
                      {d.run.models.map((m) => <td key={m} className="px-3 py-2.5">{verdict(r.by_model[m], r.gold, tr)}</td>)}
                    </tr>
                    {open === r.case_id && (
                      <tr className="border-b border-line/70 bg-bg-sunk/40">
                        <td colSpan={2 + d.run.models.length} className="px-3 py-3">
                          <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
                            {d.run.models.map((m) => {
                              const x = r.by_model[m];
                              return (
                                <div key={m} className="rounded-control bg-surface p-3 ring-1 ring-line">
                                  <div className="mb-1 flex items-center justify-between text-ui-caption text-ink-3"><span className="font-medium text-ink-2">{m}</span>{x?.category && <span>{(isCategoryKey(x.category) ? categoryLabel(x.category, locale) : x.category)}</span>}</div>
                                  <div className="text-ui-caption-lg leading-relaxed text-ink-2">{x?.error ?? x?.reason ?? tr("（没有理由）", "(No reason)")}</div>
                                  <div className="mt-1 text-ui-caption-md text-ink-4">{tr("相关性", "Relevance")} {x?.relevance ?? "—"}{x?.receiptId ? tr(` · 回执 #${x.receiptId}`, ` · Receipt #${x.receiptId}`) : ""}</div>
                                </div>
                              );
                            })}
                          </div>
                        </td>
                      </tr>
                    )}
                  </Fragment>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <Empty>{tr("没有符合条件的样本", "No matching samples")}</Empty>
        )}
      </Card>
    </AdminPage>
  );
}
