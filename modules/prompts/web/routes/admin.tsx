// Admin management UI for modules/prompts at /admin/prompts.
// Uses adminPageGet + GRAY_HEADERS, shares the main admin locale/toast shell, and sends x-csrf-token on all writes.
import { useMemo, useState } from "react";
import { data, useLoaderData, useRevalidator } from "react-router";
import { SITE } from "@aihot/site";
import { useAdminLocale, useAdminT } from "@aihot/web/features/admin/locale";
import { toast } from "@aihot/web/features/admin/toast";
import {
  AdminPage,
  Badge,
  Button,
  Card,
  DataTable,
  Empty,
  Field,
  Input,
  ReasonDialog,
  Select,
  Stat,
  Textarea,
  Time,
  type Column,
} from "@aihot/web/features/admin/ui";
import { adminPageGet, GRAY_HEADERS } from "@aihot/web/lib/admin.server";
import { L } from "@aihot/web/lib/i18n";
import { Link } from "@aihot/web/lib/link";
import {
  PROMPT_AUDIENCE_META,
  PROMPT_AUDIENCES,
  PROMPT_KIND_META,
  PROMPT_KINDS,
  PROMPT_SCENARIO_LIST,
  type PromptAudience,
  type PromptKind,
  type PromptVariable,
} from "../../catalog.ts";
import { exampleValuesFor, extractPlaceholders, renderPromptTemplate } from "../../render.ts";
import {
  resolvePromptScenarios,
  validatePromptTemplateInput,
  type AdminPromptProposal,
  type AdminPromptTemplate,
  type AdminPromptsPayload,
  type AdminProposalsPayload,
  type PromptImportItemResult,
  type PromptImportResponse,
  type PromptRiskLevel,
  type PromptStatus,
  type PromptTemplateInput,
  type ProposalKind,
  type ProposalStatus,
} from "../../schema.ts";

export async function loader({ request }: { request: Request }) {
  const [prompts, proposals] = await Promise.all([
    adminPageGet<AdminPromptsPayload>(request, "/api/admin/prompts"),
    adminPageGet<AdminProposalsPayload>(request, "/api/admin/prompts/proposals"),
  ]);
  return data({ prompts, proposals }, { headers: GRAY_HEADERS });
}

export const headers = () => ({ ...GRAY_HEADERS, "X-Robots-Tag": "noindex, nofollow" });

export const meta = () => [
  { title: `Prompt templates · ${SITE.name} Admin` },
  { name: "robots", content: "noindex, nofollow" },
];

type TabKey = "templates" | "proposals";

interface EditorDraft {
  mode: "create" | "edit" | "proposal";
  proposalId?: number;
  slug: string;
  kind: PromptKind;
  audience: PromptAudience;
  status: PromptStatus;
  titleZh: string;
  titleEn: string;
  summaryZh: string;
  summaryEn: string;
  scenarios: string[];
  modelFitZh: string;
  modelFitEn: string;
  modelEra: string;
  filename: string;
  variables: PromptVariable[];
  bodyZh: string;
  bodyEn: string;
  tips: Array<{ zh: string; en: string }>;
  relatedTopics: string[];
  sourceUrlsText: string;
  sortOrder: number;
}

function emptyDraft(): EditorDraft {
  return {
    mode: "create",
    slug: "",
    kind: "prompt",
    audience: "both",
    status: "draft",
    titleZh: "",
    titleEn: "",
    summaryZh: "",
    summaryEn: "",
    scenarios: ["distill"],
    modelFitZh: "",
    modelFitEn: "",
    modelEra: "2026-q4",
    filename: "my-template.md",
    variables: [
      {
        key: "topic",
        label: L("主题", "Topic"),
        placeholder: L("输入主题", "Enter topic"),
        example: L("示例主题", "Example topic"),
        required: true,
      },
    ],
    bodyZh: "{{topic}}",
    bodyEn: "{{topic}}",
    tips: [{ zh: "", en: "" }],
    relatedTopics: [],
    sourceUrlsText: "",
    sortOrder: 100,
  };
}

function templateToDraft(tpl: AdminPromptTemplate): EditorDraft {
  return {
    mode: "edit",
    slug: tpl.slug,
    kind: tpl.kind,
    audience: tpl.audience,
    status: tpl.status,
    titleZh: tpl.title.zh,
    titleEn: tpl.title.en,
    summaryZh: tpl.summary.zh,
    summaryEn: tpl.summary.en,
    scenarios: tpl.scenarios.map((s) => s.key),
    modelFitZh: tpl.modelFit.zh,
    modelFitEn: tpl.modelFit.en,
    modelEra: tpl.modelEra ?? "",
    filename: tpl.filename,
    variables: tpl.variables.map((v) => ({ ...v, label: { ...v.label }, placeholder: { ...v.placeholder }, example: { ...v.example } })),
    bodyZh: tpl.body.zh,
    bodyEn: tpl.body.en,
    tips: tpl.tips.map((tip) => ({ zh: tip.zh, en: tip.en })),
    relatedTopics: [...tpl.relatedTopics],
    sourceUrlsText: (tpl.sourceUrls ?? []).join("\n"),
    sortOrder: tpl.sortOrder ?? 100,
  };
}

function proposalToDraft(proposal: AdminPromptProposal): EditorDraft {
  const d = proposal.draft;
  return {
    mode: "proposal",
    proposalId: proposal.id,
    slug: proposal.targetSlug ?? d.slug,
    kind: d.kind,
    audience: d.audience,
    status: "published",
    titleZh: d.title.zh,
    titleEn: d.title.en,
    summaryZh: d.summary.zh,
    summaryEn: d.summary.en,
    scenarios: [...d.scenarios],
    modelFitZh: d.modelFit.zh,
    modelFitEn: d.modelFit.en,
    modelEra: d.modelEra ?? "",
    filename: d.filename,
    variables: d.variables.map((v) => ({ ...v, label: { ...v.label }, placeholder: { ...v.placeholder }, example: { ...v.example } })),
    bodyZh: d.body.zh,
    bodyEn: d.body.en,
    tips: d.tips.map((tip) => ({ zh: tip.zh, en: tip.en })),
    relatedTopics: [...d.relatedTopics],
    sourceUrlsText: (d.sourceUrls ?? proposal.sourceUrls ?? []).join("\n"),
    sortOrder: d.sortOrder ?? 100,
  };
}

function draftToInput(draft: EditorDraft, statusOverride?: PromptStatus): PromptTemplateInput {
  return {
    slug: draft.slug.trim(),
    kind: draft.kind,
    audience: draft.audience,
    status: statusOverride ?? draft.status,
    title: L(draft.titleZh.trim(), draft.titleEn.trim()),
    summary: L(draft.summaryZh.trim(), draft.summaryEn.trim()),
    scenarios: draft.scenarios,
    modelFit: L(draft.modelFitZh.trim(), draft.modelFitEn.trim()),
    modelEra: draft.modelEra.trim(),
    filename: draft.filename.trim(),
    variables: draft.variables.map((v) => ({
      key: v.key.trim(),
      label: L(v.label.zh.trim(), v.label.en.trim()),
      placeholder: L(v.placeholder.zh.trim(), v.placeholder.en.trim()),
      example: L(v.example.zh.trim(), v.example.en.trim()),
      ...(v.multiline ? { multiline: true } : {}),
      ...(v.required ? { required: true } : {}),
      ...(v.options?.length
        ? { options: v.options.map((o) => ({ value: o.value, label: L(o.label.zh, o.label.en) })) }
        : {}),
    })),
    body: L(draft.bodyZh, draft.bodyEn),
    tips: draft.tips
      .filter((tip) => tip.zh.trim() || tip.en.trim())
      .map((tip) => L(tip.zh.trim(), tip.en.trim())),
    relatedTopics: draft.relatedTopics,
    sourceUrls: draft.sourceUrlsText
      .split(/\r?\n/)
      .map((u) => u.trim())
      .filter(Boolean),
    sortOrder: Number.isFinite(draft.sortOrder) ? draft.sortOrder : 100,
  };
}

function statusTone(status: PromptStatus): "ok" | "warn" | "muted" {
  return status === "published" ? "ok" : status === "draft" ? "warn" : "muted";
}

function proposalStatusTone(status: ProposalStatus): "warn" | "ok" | "muted" {
  return status === "pending" ? "warn" : status === "approved" ? "ok" : "muted";
}

function riskTone(level: PromptRiskLevel | null | undefined): "ok" | "warn" | "bad" | "muted" {
  if (level === "low") return "ok";
  if (level === "medium") return "warn";
  if (level === "high") return "bad";
  return "muted";
}

function scoreTone(score: number | null | undefined): "ok" | "bad" | "muted" {
  if (score === null || score === undefined) return "muted";
  return score >= 60 ? "ok" : "bad";
}

const DIMENSION_LABELS = [
  { key: "utility", weight: "30%", label: L("实用复用", "Utility") },
  { key: "differentiation", weight: "20%", label: L("差异增量", "Differentiation") },
  { key: "bilingual", weight: "20%", label: L("双语质量", "Bilingual") },
  { key: "faithfulness", weight: "15%", label: L("证据忠实", "Faithfulness") },
  { key: "safety", weight: "15%", label: L("安全合规", "Safety") },
] as const;

export default function PromptsAdminPage() {
  const { prompts, proposals } = useLoaderData<typeof loader>();
  const revalidator = useRevalidator();
  const t = useAdminT();
  const locale = useAdminLocale();

  const [tab, setTab] = useState<TabKey>("templates");
  const [statusFilter, setStatusFilter] = useState<PromptStatus | "all">("all");
  const [kindFilter, setKindFilter] = useState<PromptKind | "all">("all");
  const [search, setSearch] = useState("");
  const [proposalStatusFilter, setProposalStatusFilter] = useState<ProposalStatus | "all">(
    proposals.counts.pending > 0 ? "pending" : "all",
  );
  const [proposalKindFilter, setProposalKindFilter] = useState<ProposalKind | "all">("all");

  const [editor, setEditor] = useState<EditorDraft | null>(null);
  const [previewLang, setPreviewLang] = useState<"zh" | "en">(locale);
  const [editorErrors, setEditorErrors] = useState<string[]>([]);

  const [importOpen, setImportOpen] = useState(false);
  const [importText, setImportText] = useState("");
  const [importResult, setImportResult] = useState<PromptImportResponse | null>(null);

  const [rejectTarget, setRejectTarget] = useState<AdminPromptProposal | null>(null);
  const [rollbackTarget, setRollbackTarget] = useState<AdminPromptTemplate | null>(null);
  const [busyKey, setBusyKey] = useState<string | null>(null);

  function openEditor(draft: EditorDraft) {
    setEditorErrors([]);
    setPreviewLang(locale);
    setEditor(draft);
  }

  function importActionLabel(action: PromptImportItemResult["action"]): string {
    if (action === "inserted") return t("已新增", "Inserted");
    if (action === "updated") return t("已更新", "Updated");
    if (action === "skipped") return t("已跳过", "Skipped");
    if (action === "valid") return t("校验通过", "Valid");
    return action ?? "";
  }

  async function mutate<T = unknown>(
    key: string,
    method: "POST" | "PUT",
    path: string,
    body?: unknown,
    successText?: string,
  ): Promise<T | null> {
    setBusyKey(key);
    try {
      const res = await fetch(path, {
        method,
        credentials: "same-origin",
        headers: {
          ...(body === undefined ? {} : { "content-type": "application/json" }),
          "x-csrf-token": prompts.csrf,
        },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      if (res.status === 401) {
        window.location.href = `/api/auth/login?return=${encodeURIComponent(window.location.pathname + window.location.search)}`;
        return null;
      }
      const raw = await res.text();
      const parsed = raw ? (JSON.parse(raw) as Record<string, unknown>) : null;
      if (!res.ok) {
        const detail = typeof parsed?.detail === "string" ? parsed.detail : t(`请求失败（${res.status}）`, `Request failed (${res.status}).`);
        toast(detail, "error");
        return null;
      }
      if (successText) toast(successText, "ok");
      revalidator.revalidate();
      return (parsed ?? {}) as T;
    } catch {
      toast(t("网络错误，请稍后重试。", "Network error. Please try again."), "error");
      return null;
    } finally {
      setBusyKey(null);
    }
  }

  const filteredTemplates = useMemo(() => {
    const q = search.trim().toLowerCase();
    return prompts.templates.filter((item) => {
      if (statusFilter !== "all" && item.status !== statusFilter) return false;
      if (kindFilter !== "all" && item.kind !== kindFilter) return false;
      if (!q) return true;
      return (
        item.slug.toLowerCase().includes(q)
        || item.title.zh.toLowerCase().includes(q)
        || item.title.en.toLowerCase().includes(q)
        || item.filename.toLowerCase().includes(q)
      );
    });
  }, [prompts.templates, statusFilter, kindFilter, search]);

  const filteredProposals = useMemo(() => {
    return proposals.items.filter((item) => {
      if (proposalStatusFilter !== "all" && item.status !== proposalStatusFilter) return false;
      if (proposalKindFilter !== "all" && item.proposalKind !== proposalKindFilter) return false;
      return true;
    });
  }, [proposals.items, proposalStatusFilter, proposalKindFilter]);

  const previewData = useMemo(() => {
    if (!editor) return null;
    const input = draftToInput(editor);
    const tpl = {
      ...input,
      scenarios: resolvePromptScenarios(input.scenarios),
    };
    const examples = exampleValuesFor(tpl, previewLang);
    const rendered = renderPromptTemplate(tpl, examples, previewLang);
    const zhPh = extractPlaceholders(editor.bodyZh);
    const enPh = extractPlaceholders(editor.bodyEn);
    const declared = new Set(editor.variables.map((v) => v.key.trim()).filter(Boolean));
    const missingDecl = [...new Set([...zhPh, ...enPh])].filter((k) => !declared.has(k));
    const unusedDecl = [...declared].filter((k) => !zhPh.includes(k) || !enPh.includes(k));
    return { rendered, missingDecl, unusedDecl };
  }, [editor, previewLang]);

  async function handleSaveEditor(publish: boolean) {
    if (!editor) return;
    const targetStatus: PromptStatus = publish ? "published" : "draft";
    const input = draftToInput(editor, targetStatus);
    const check = validatePromptTemplateInput(input);
    if (!check.ok) {
      setEditorErrors(check.errors);
      return;
    }
    setEditorErrors([]);

    if (editor.mode === "proposal" && editor.proposalId) {
      const ok = await mutate(
        "save-proposal",
        "POST",
        `/api/admin/prompts/proposals/${editor.proposalId}/approve`,
        { draft: check.data, publish },
        publish
          ? t("提案已采纳并公开发布。", "Proposal approved and published.")
          : t("提案已采纳并保存为草稿。", "Proposal approved and saved as draft."),
      );
      if (ok) setEditor(null);
      return;
    }

    if (editor.mode === "create") {
      const ok = await mutate(
        "create-template",
        "POST",
        "/api/admin/prompts",
        check.data,
        publish ? t("模板已创建并发布。", "Template created and published.") : t("草稿已保存。", "Draft saved."),
      );
      if (ok) setEditor(null);
    } else {
      const ok = await mutate(
        "update-template",
        "PUT",
        `/api/admin/prompts/${encodeURIComponent(editor.slug)}`,
        check.data,
        publish ? t("模板已更新并发布。", "Template updated and published.") : t("修改已保存。", "Changes saved."),
      );
      if (ok) setEditor(null);
    }
  }

  async function handleStatusAction(slug: string, action: "publish" | "draft" | "archive" | "review") {
    const labelMap = {
      publish: t("模板已发布，公开缓存已刷新。", "Published and cache invalidated."),
      draft: t("模板已退回草稿。", "Moved back to draft."),
      archive: t("模板已归档下架。", "Template archived."),
      review: t("已标记为最新复核。", "Marked as reviewed."),
    };
    await mutate(`status-${slug}-${action}`, "POST", `/api/admin/prompts/${encodeURIComponent(slug)}/status`, { action }, labelMap[action]);
  }

  async function handleSeed() {
    const res = await mutate<{ inserted: number; skipped: number }>(
      "seed",
      "POST",
      "/api/admin/prompts/seed",
      undefined,
    );
    if (res) {
      toast(
        t(
          `种子导入完成：新增 ${res.inserted} 条，跳过已存在 ${res.skipped} 条。`,
          `Seed complete: ${res.inserted} inserted, ${res.skipped} skipped.`,
        ),
        "ok",
      );
    }
  }

  async function handleImport(dryRun: boolean) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(importText);
    } catch {
      toast(t("JSON 格式无效，请检查语法。", "Invalid JSON syntax."), "error");
      return;
    }
    const items = Array.isArray(parsed) ? parsed : [parsed];
    const res = await mutate<PromptImportResponse>(
      dryRun ? "import-dry" : "import-run",
      "POST",
      "/api/admin/prompts/import",
      { items, dryRun, mode: "upsert" },
      dryRun ? undefined : t("批量导入已完成。", "Batch import completed."),
    );
    if (res) setImportResult(res);
  }

  function handleExportJson() {
    const payload = prompts.templates.map((tpl) => ({
      slug: tpl.slug,
      kind: tpl.kind,
      audience: tpl.audience,
      status: tpl.status,
      title: tpl.title,
      summary: tpl.summary,
      scenarios: tpl.scenarios.map((s) => s.key),
      modelFit: tpl.modelFit,
      modelEra: tpl.modelEra,
      filename: tpl.filename,
      variables: tpl.variables,
      body: tpl.body,
      tips: tpl.tips,
      relatedTopics: tpl.relatedTopics,
      sourceUrls: tpl.sourceUrls,
      sortOrder: tpl.sortOrder,
    }));
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json; charset=utf-8" });
    const href = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = href;
    a.download = "myhot-prompts-export.json";
    a.click();
    URL.revokeObjectURL(href);
  }

  const columns: Column<AdminPromptTemplate>[] = [
    {
      key: "title",
      label: t("模板 / slug", "Template / slug"),
      role: "primary",
      render: (row) => (
        <div className="min-w-0">
          <div className="font-medium text-ink">{locale === "zh" ? row.title.zh : row.title.en}</div>
          <div className="mt-0.5 text-ui-caption text-ink-3">{locale === "zh" ? row.title.en : row.title.zh}</div>
          <div className="mt-1 flex flex-wrap items-center gap-1.5">
            <code className="mono rounded-mark bg-bg-sunk px-1.5 py-0.5 text-ui-caption-sm text-ink-3">{row.slug}</code>
            {row.status === "published" && (
              <Link
                to={locale === "zh" ? `/zh/prompts/${row.slug}` : `/prompts/${row.slug}`}
                className="text-ui-caption-md text-accent hover:underline"
              >
                {t("查看公开页", "View public")}
              </Link>
            )}
          </div>
        </div>
      ),
    },
    {
      key: "kind",
      label: t("类型 / 受众", "Kind / Audience"),
      render: (row) => (
        <div className="space-y-1">
          <Badge tone="accent">{t(PROMPT_KIND_META[row.kind].short)}</Badge>
          <div className="text-ui-caption text-ink-3">{t(PROMPT_AUDIENCE_META[row.audience].label)}</div>
        </div>
      ),
    },
    {
      key: "status",
      label: t("状态", "Status"),
      role: "status",
      render: (row) => (
        <div className="space-y-1">
          <Badge tone={statusTone(row.status)}>
            {row.status === "published" ? t("已发布", "Published") : row.status === "draft" ? t("草稿", "Draft") : t("已归档", "Archived")}
          </Badge>
          <div className="num text-ui-caption text-ink-4">v{row.version} · #{row.sortOrder}</div>
        </div>
      ),
    },
    {
      key: "review",
      label: t("代际 / 复核", "Era / Reviewed"),
      render: (row) => (
        <div className="space-y-0.5 text-ui-caption">
          <div className="mono text-ink-2">{row.modelEra || "—"}</div>
          <div className="text-ink-4"><Time at={row.reviewedAt} /></div>
        </div>
      ),
    },
    {
      key: "actions",
      label: t("操作", "Actions"),
      role: "action",
      render: (row) => (
        <div className="flex flex-wrap gap-1.5">
          <Button size="sm" onClick={() => openEditor(templateToDraft(row))}>
            {t("编辑", "Edit")}
          </Button>
          {row.status !== "published" ? (
            <Button size="sm" tone="ok" busy={busyKey === `status-${row.slug}-publish`} onClick={() => handleStatusAction(row.slug, "publish")}>
              {t("发布", "Publish")}
            </Button>
          ) : (
            <>
              <Button size="sm" tone="secondary" busy={busyKey === `status-${row.slug}-review`} onClick={() => handleStatusAction(row.slug, "review")}>
                {t("标记已复核", "Mark reviewed")}
              </Button>
              <Button size="sm" tone="warn" busy={busyKey === `status-${row.slug}-archive`} onClick={() => handleStatusAction(row.slug, "archive")}>
                {t("归档", "Archive")}
              </Button>
            </>
          )}
          {row.previousSnapshot && (
            <Button
              size="sm"
              tone="warn"
              busy={busyKey === `rollback-${row.slug}`}
              title={t(`回滚至历史版本 v${row.previousSnapshot.version}`, `Rollback to saved version v${row.previousSnapshot.version}`)}
              onClick={() => setRollbackTarget(row)}
            >
              {t("回滚上一版", "Rollback")}
            </Button>
          )}
        </div>
      ),
    },
  ];

  return (
    <AdminPage
      title={t("提示词与模板管理", "Prompt & Template Management")}
      subtitle={t(
        "管理公开发布的双语提示词、系统指令与 Agent 配置，并审核 AI 发现与保鲜提案。",
        "Manage published bilingual prompts, system prompts, and agent configs, and review AI curation proposals.",
      )}
      actions={
        <>
          <Button size="sm" busy={busyKey === "seed"} onClick={handleSeed}>
            {t("导入内置种子", "Seed built-in")}
          </Button>
          <Button size="sm" onClick={() => { setImportOpen((v) => !v); setImportResult(null); }}>
            {t("JSON 导入", "Import JSON")}
          </Button>
          <Button size="sm" onClick={handleExportJson}>
            {t("导出 JSON", "Export JSON")}
          </Button>
          <Button size="sm" tone="primary" onClick={() => openEditor(emptyDraft())}>
            {t("+ 新建模板", "+ New template")}
          </Button>
        </>
      }
    >
      <div className="mb-6 grid grid-cols-2 gap-3 sm:grid-cols-4">
        <Stat label={t("已发布", "Published")} value={prompts.counts.published} tone="ok" />
        <Stat label={t("草稿", "Draft")} value={prompts.counts.draft} tone={prompts.counts.draft > 0 ? "warn" : undefined} />
        <Stat label={t("已归档", "Archived")} value={prompts.counts.archived} />
        <Stat
          label={t("待审核提案", "Pending proposals")}
          value={prompts.pendingProposalCount}
          tone={prompts.pendingProposalCount > 0 ? "warn" : undefined}
        />
      </div>

      {importOpen && (
        <Card
          title={t("JSON 批量导入（支持试跑校验）", "Batch JSON Import (with dry-run validation)")}
          right={<Button size="sm" tone="ghost" onClick={() => setImportOpen(false)}>{t("关闭", "Close")}</Button>}
          className="mb-6"
        >
          <Field
            label={t("粘贴模板 JSON 数组或单个模板对象", "Paste a JSON array of templates or a single template object")}
            hint={t("先点击「试跑校验」逐条检查占位符与主题合法性，确认无误后再执行正式导入。", "Run dry-run validation first to verify placeholders and topics before importing.")}
          >
            <Textarea
              rows={6}
              value={importText}
              onChange={(e) => setImportText(e.target.value)}
              placeholder='[{"slug": "example-prompt", "kind": "prompt", ...}]'
              className="mono text-ui-caption-lg"
            />
          </Field>
          <div className="mt-3 flex flex-wrap gap-2">
            <Button size="sm" busy={busyKey === "import-dry"} onClick={() => handleImport(true)}>
              {t("试跑校验", "Dry-run validate")}
            </Button>
            <Button size="sm" tone="primary" busy={busyKey === "import-run"} onClick={() => handleImport(false)}>
              {t("正式导入", "Import now")}
            </Button>
          </div>
          {importResult && (
            <div className="mt-4 space-y-2 rounded-control bg-bg-sunk p-3 text-ui-caption-lg">
              <div className="font-medium text-ink">
                {importResult.dryRun
                  ? t(
                      `试跑结果：共 ${importResult.total} 条，通过 ${importResult.validCount} 条，失败 ${importResult.invalidCount} 条`,
                      `Dry run: ${importResult.total} total, ${importResult.validCount} valid, ${importResult.invalidCount} invalid`,
                    )
                  : t(
                      `导入结果：新增 ${importResult.inserted}，更新 ${importResult.updated}，跳过 ${importResult.skipped}，失败 ${importResult.invalidCount}`,
                      `Imported: ${importResult.inserted} inserted, ${importResult.updated} updated, ${importResult.skipped} skipped, ${importResult.invalidCount} invalid`,
                    )}
              </div>
              <ul className="space-y-1">
                {importResult.results.map((r) => (
                  <li key={`${r.index}-${r.slug}`} className={r.ok ? "text-ok" : "text-hot"}>
                    <span className="mono">{r.slug}</span>: {r.ok ? importActionLabel(r.action) : r.errors?.join("; ")}
                  </li>
                ))}
              </ul>
            </div>
          )}
        </Card>
      )}

      {editor ? (
        <Card
          title={
            editor.mode === "create"
              ? t("新建提示词模板", "Create prompt template")
              : editor.mode === "proposal"
                ? t(`审核并编辑提案 #${editor.proposalId}`, `Review & edit proposal #${editor.proposalId}`)
                : t(`编辑模板：${editor.slug}`, `Edit template: ${editor.slug}`)
          }
          right={
            <Button size="sm" tone="ghost" onClick={() => setEditor(null)}>
              {t("返回列表", "Back to list")}
            </Button>
          }
        >
          {editorErrors.length > 0 && (
            <div className="mb-4 rounded-control bg-hot-soft p-3 text-ui-caption-lg text-hot ring-1 ring-hot/25">
              <div className="font-semibold">{t("请修正以下校验错误：", "Please fix these validation errors:")}</div>
              <ul className="mt-1 list-disc pl-5">
                {editorErrors.map((err, i) => <li key={i}>{err}</li>)}
              </ul>
            </div>
          )}

          <div className="grid grid-cols-1 gap-6 lg:grid-cols-[minmax(0,1.25fr)_minmax(0,0.9fr)]">
            <div className="space-y-4">
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <Field label={t("Slug 标识", "Slug")}>
                  <Input
                    value={editor.slug}
                    disabled={editor.mode === "edit"}
                    onChange={(e) => setEditor({ ...editor, slug: e.target.value })}
                    placeholder={t("例如 agents-md-spec", "e.g. agents-md-spec")}
                  />
                </Field>
                <Field label={t("推荐文件名", "Recommended filename")}>
                  <Input
                    value={editor.filename}
                    onChange={(e) => setEditor({ ...editor, filename: e.target.value })}
                    placeholder="AGENTS.md"
                  />
                </Field>
                <Field label={t("模板形态", "Kind")}>
                  <Select value={editor.kind} onChange={(e) => setEditor({ ...editor, kind: e.target.value as PromptKind })}>
                    {PROMPT_KINDS.map((k) => (
                      <option key={k} value={k}>{t(PROMPT_KIND_META[k].label)}</option>
                    ))}
                  </Select>
                </Field>
                <Field label={t("适用人群", "Audience")}>
                  <Select value={editor.audience} onChange={(e) => setEditor({ ...editor, audience: e.target.value as PromptAudience })}>
                    {PROMPT_AUDIENCES.map((a) => (
                      <option key={a} value={a}>{t(PROMPT_AUDIENCE_META[a].label)}</option>
                    ))}
                  </Select>
                </Field>
                <Field label={t("适配代际", "Model era")}>
                  <Input
                    value={editor.modelEra}
                    onChange={(e) => setEditor({ ...editor, modelEra: e.target.value })}
                    placeholder="2026-q4"
                  />
                </Field>
                <Field label={t("排序权重（越小越靠前）", "Sort order (lower first)")}>
                  <Input
                    type="number"
                    value={editor.sortOrder}
                    onChange={(e) => setEditor({ ...editor, sortOrder: Number(e.target.value) || 0 })}
                  />
                </Field>
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <Field label={t("中文标题", "Title (ZH)")}>
                  <Input value={editor.titleZh} onChange={(e) => setEditor({ ...editor, titleZh: e.target.value })} />
                </Field>
                <Field label={t("英文标题", "Title (EN)")}>
                  <Input value={editor.titleEn} onChange={(e) => setEditor({ ...editor, titleEn: e.target.value })} />
                </Field>
                <Field label={t("中文摘要", "Summary (ZH)")}>
                  <Textarea rows={2} value={editor.summaryZh} onChange={(e) => setEditor({ ...editor, summaryZh: e.target.value })} />
                </Field>
                <Field label={t("英文摘要", "Summary (EN)")}>
                  <Textarea rows={2} value={editor.summaryEn} onChange={(e) => setEditor({ ...editor, summaryEn: e.target.value })} />
                </Field>
                <Field label={t("适配模型说明（中文）", "Model fit (ZH)")}>
                  <Input value={editor.modelFitZh} onChange={(e) => setEditor({ ...editor, modelFitZh: e.target.value })} />
                </Field>
                <Field label={t("适配模型说明（英文）", "Model fit (EN)")}>
                  <Input value={editor.modelFitEn} onChange={(e) => setEditor({ ...editor, modelFitEn: e.target.value })} />
                </Field>
              </div>

              <div>
                <div className="mb-1.5 text-ui-caption-lg font-medium text-ink-2">{t("场景标签", "Scenarios")}</div>
                <div className="flex flex-wrap gap-1.5">
                  {PROMPT_SCENARIO_LIST.map((s) => {
                    const active = editor.scenarios.includes(s.key);
                    return (
                      <button
                        key={s.key}
                        type="button"
                        onClick={() =>
                          setEditor({
                            ...editor,
                            scenarios: active ? editor.scenarios.filter((x) => x !== s.key) : [...editor.scenarios, s.key],
                          })
                        }
                        className={`rounded-full px-2.5 py-1 text-ui-caption-md font-medium ring-1 ${
                          active ? "bg-accent-soft text-accent ring-accent/30" : "bg-surface text-ink-3 ring-line hover:bg-bg-sunk"
                        }`}
                      >
                        {t(s.label)}
                      </button>
                    );
                  })}
                </div>
              </div>

              <div>
                <div className="mb-1.5 text-ui-caption-lg font-medium text-ink-2">{t("关联行业主题", "Related topics")}</div>
                <div className="flex max-h-36 flex-wrap gap-1.5 overflow-y-auto rounded-control border border-line p-2">
                  {prompts.topics.map((topic) => {
                    const active = editor.relatedTopics.includes(topic.slug);
                    return (
                      <button
                        key={topic.slug}
                        type="button"
                        onClick={() =>
                          setEditor({
                            ...editor,
                            relatedTopics: active
                              ? editor.relatedTopics.filter((x) => x !== topic.slug)
                              : [...editor.relatedTopics, topic.slug],
                          })
                        }
                        className={`rounded-full px-2.5 py-0.5 text-ui-caption-md ring-1 ${
                          active ? "bg-ink text-bg ring-ink" : "bg-surface text-ink-3 ring-line hover:bg-bg-sunk"
                        }`}
                      >
                        {topic.name} ({topic.slug})
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <span className="text-ui-caption-lg font-medium text-ink-2">{t("变量槽位", "Variable slots")}</span>
                  <Button
                    size="sm"
                    onClick={() =>
                      setEditor({
                        ...editor,
                        variables: [
                          ...editor.variables,
                          {
                            key: `var_${editor.variables.length + 1}`,
                            label: L("", ""),
                            placeholder: L("", ""),
                            example: L("", ""),
                            required: true,
                          },
                        ],
                      })
                    }
                  >
                    {t("+ 添加变量", "+ Add variable")}
                  </Button>
                </div>
                {editor.variables.map((v, idx) => (
                  <div key={idx} className="rounded-control bg-bg-sunk/60 p-3 ring-1 ring-line">
                    <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                      <Input
                        value={v.key}
                        placeholder={t("变量键名", "Variable key")}
                        onChange={(e) => {
                          const next = [...editor.variables];
                          next[idx] = { ...v, key: e.target.value };
                          setEditor({ ...editor, variables: next });
                        }}
                      />
                      <Input
                        value={v.label.zh}
                        placeholder={t("中文名称", "Label (ZH)")}
                        onChange={(e) => {
                          const next = [...editor.variables];
                          next[idx] = { ...v, label: L(e.target.value, v.label.en) };
                          setEditor({ ...editor, variables: next });
                        }}
                      />
                      <Input
                        value={v.label.en}
                        placeholder={t("英文名称", "Label (EN)")}
                        onChange={(e) => {
                          const next = [...editor.variables];
                          next[idx] = { ...v, label: L(v.label.zh, e.target.value) };
                          setEditor({ ...editor, variables: next });
                        }}
                      />
                      <Input
                        value={v.placeholder.zh}
                        placeholder={t("中文占位提示", "Placeholder (ZH)")}
                        onChange={(e) => {
                          const next = [...editor.variables];
                          next[idx] = { ...v, placeholder: L(e.target.value, v.placeholder.en) };
                          setEditor({ ...editor, variables: next });
                        }}
                      />
                      <Input
                        value={v.placeholder.en}
                        placeholder={t("英文占位提示", "Placeholder (EN)")}
                        onChange={(e) => {
                          const next = [...editor.variables];
                          next[idx] = { ...v, placeholder: L(v.placeholder.zh, e.target.value) };
                          setEditor({ ...editor, variables: next });
                        }}
                      />
                      <div className="flex items-center justify-end gap-2">
                        <label className="inline-flex items-center gap-1 text-ui-caption text-ink-3">
                          <input
                            type="checkbox"
                            checked={Boolean(v.multiline)}
                            onChange={(e) => {
                              const next = [...editor.variables];
                              next[idx] = { ...v, multiline: e.target.checked || undefined };
                              setEditor({ ...editor, variables: next });
                            }}
                          />
                          {t("多行", "Multiline")}
                        </label>
                        <Button
                          size="sm"
                          tone="ghost"
                          onClick={() =>
                            setEditor({ ...editor, variables: editor.variables.filter((_, i) => i !== idx) })
                          }
                        >
                          {t("删除", "Remove")}
                        </Button>
                      </div>
                      <Input
                        value={v.example.zh}
                        placeholder={t("中文示例值", "Example (ZH)")}
                        onChange={(e) => {
                          const next = [...editor.variables];
                          next[idx] = { ...v, example: L(e.target.value, v.example.en) };
                          setEditor({ ...editor, variables: next });
                        }}
                      />
                      <Input
                        value={v.example.en}
                        placeholder={t("英文示例值", "Example (EN)")}
                        onChange={(e) => {
                          const next = [...editor.variables];
                          next[idx] = { ...v, example: L(v.example.zh, e.target.value) };
                          setEditor({ ...editor, variables: next });
                        }}
                      />
                    </div>
                  </div>
                ))}
              </div>

              <Field label={t("中文正文（使用 {{key}} 占位符）", "Body ZH (use {{key}} placeholders)")}>
                <Textarea
                  rows={8}
                  value={editor.bodyZh}
                  onChange={(e) => setEditor({ ...editor, bodyZh: e.target.value })}
                  className="mono text-ui-caption-lg"
                />
              </Field>
              <Field label={t("英文正文（使用 {{key}} 占位符）", "Body EN (use {{key}} placeholders)")}>
                <Textarea
                  rows={8}
                  value={editor.bodyEn}
                  onChange={(e) => setEditor({ ...editor, bodyEn: e.target.value })}
                  className="mono text-ui-caption-lg"
                />
              </Field>

              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <span className="text-ui-caption-lg font-medium text-ink-2">{t("使用建议", "Usage tips")}</span>
                  <Button size="sm" onClick={() => setEditor({ ...editor, tips: [...editor.tips, { zh: "", en: "" }] })}>
                    {t("+ 添加建议", "+ Add tip")}
                  </Button>
                </div>
                {editor.tips.map((tip, idx) => (
                  <div key={idx} className="grid grid-cols-1 gap-2 sm:grid-cols-[1fr_1fr_auto]">
                    <Input
                      value={tip.zh}
                      placeholder={t("中文建议", "Tip (ZH)")}
                      onChange={(e) => {
                        const next = [...editor.tips];
                        next[idx] = { ...tip, zh: e.target.value };
                        setEditor({ ...editor, tips: next });
                      }}
                    />
                    <Input
                      value={tip.en}
                      placeholder={t("英文建议", "Tip (EN)")}
                      onChange={(e) => {
                        const next = [...editor.tips];
                        next[idx] = { ...tip, en: e.target.value };
                        setEditor({ ...editor, tips: next });
                      }}
                    />
                    <Button
                      size="sm"
                      tone="ghost"
                      disabled={editor.tips.length <= 1}
                      onClick={() => setEditor({ ...editor, tips: editor.tips.filter((_, i) => i !== idx) })}
                    >
                      {t("删除", "Remove")}
                    </Button>
                  </div>
                ))}
              </div>

              <Field label={t("参考来源链接（每行一条 URL，可选）", "Reference URLs (one per line, optional)")}>
                <Textarea
                  rows={2}
                  value={editor.sourceUrlsText}
                  onChange={(e) => setEditor({ ...editor, sourceUrlsText: e.target.value })}
                />
              </Field>
            </div>

            <div className="space-y-4">
              <div className="rounded-panel bg-bg-sunk/60 p-4 ring-1 ring-line">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-ui-label font-semibold text-ink">{t("实时填槽预览", "Live slot preview")}</span>
                  <div className="flex gap-1">
                    <Button size="sm" tone={previewLang === "zh" ? "primary" : "secondary"} onClick={() => setPreviewLang("zh")}>
                      ZH
                    </Button>
                    <Button size="sm" tone={previewLang === "en" ? "primary" : "secondary"} onClick={() => setPreviewLang("en")}>
                      EN
                    </Button>
                  </div>
                </div>
                {previewData && (previewData.missingDecl.length > 0 || previewData.unusedDecl.length > 0) && (
                  <div className="mt-3 space-y-1 rounded-control bg-amber/10 p-2.5 text-ui-caption text-amber ring-1 ring-amber/25">
                    {previewData.missingDecl.length > 0 && (
                      <div>{t("正文中有未声明变量：", "Undeclared placeholders: ")}{previewData.missingDecl.join(", ")}</div>
                    )}
                    {previewData.unusedDecl.length > 0 && (
                      <div>{t("以下变量未在双语正文中同时使用：", "Unused variables: ")}{previewData.unusedDecl.join(", ")}</div>
                    )}
                  </div>
                )}
                <pre className="mono mt-3 max-h-[520px] overflow-y-auto whitespace-pre-wrap break-words rounded-control bg-surface p-3 text-ui-caption-lg leading-relaxed text-ink-2 ring-1 ring-line">
                  {previewData?.rendered.text ?? ""}
                </pre>
              </div>

              <div className="flex flex-wrap justify-end gap-2">
                <Button tone="ghost" onClick={() => setEditor(null)}>{t("取消", "Cancel")}</Button>
                <Button
                  busy={busyKey === "create-template" || busyKey === "update-template" || busyKey === "save-proposal"}
                  onClick={() => handleSaveEditor(false)}
                >
                  {t("保存为草稿", "Save as draft")}
                </Button>
                <Button
                  tone="primary"
                  busy={busyKey === "create-template" || busyKey === "update-template" || busyKey === "save-proposal"}
                  onClick={() => handleSaveEditor(true)}
                >
                  {t("保存并发布", "Save & publish")}
                </Button>
              </div>
            </div>
          </div>
        </Card>
      ) : (
        <>
          <div className="mb-4 flex flex-wrap items-center gap-2">
            <Button size="sm" tone={tab === "templates" ? "primary" : "secondary"} onClick={() => setTab("templates")}>
              {t(`模板管理 (${prompts.counts.all})`, `Templates (${prompts.counts.all})`)}
            </Button>
            <Button size="sm" tone={tab === "proposals" ? "primary" : "secondary"} onClick={() => setTab("proposals")}>
              {t(`AI 提案队列 (${proposals.counts.pending})`, `AI Proposals (${proposals.counts.pending})`)}
            </Button>
          </div>

          {tab === "templates" ? (
            <Card
              title={t("模板列表", "Template catalog")}
              right={
                <div className="flex w-full flex-wrap items-center gap-2 sm:w-auto">
                  <Select value={statusFilter} onChange={(e) => setStatusFilter(e.target.value as PromptStatus | "all")} className="sm:!w-32">
                    <option value="all">{t("全部状态", "All statuses")}</option>
                    <option value="published">{t("已发布", "Published")}</option>
                    <option value="draft">{t("草稿", "Draft")}</option>
                    <option value="archived">{t("已归档", "Archived")}</option>
                  </Select>
                  <Select value={kindFilter} onChange={(e) => setKindFilter(e.target.value as PromptKind | "all")} className="sm:!w-36">
                    <option value="all">{t("全部形态", "All kinds")}</option>
                    {PROMPT_KINDS.map((k) => (
                      <option key={k} value={k}>{t(PROMPT_KIND_META[k].label)}</option>
                    ))}
                  </Select>
                  <Input
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                    placeholder={t("搜索标题或 slug…", "Search title or slug…")}
                    className="sm:!w-48"
                  />
                </div>
              }
              pad={false}
            >
              <DataTable
                rows={filteredTemplates}
                columns={columns}
                rowKey={(r) => r.slug}
                empty={t("当前筛选下没有模板。可点击右上角「导入内置种子」或「+ 新建模板」。", "No templates match. Click 'Seed built-in' or '+ New template'.")}
              />
            </Card>
          ) : (
            <Card
              title={t("AI 提案队列", "AI proposal queue")}
              right={
                <div className="flex w-full flex-wrap items-center gap-2 sm:w-auto">
                  <Select value={proposalStatusFilter} onChange={(e) => setProposalStatusFilter(e.target.value as ProposalStatus | "all")} className="sm:!w-36">
                    <option value="pending">{t(`待审核 (${proposals.counts.pending})`, `Pending (${proposals.counts.pending})`)}</option>
                    <option value="approved">{t(`已采纳 (${proposals.counts.approved})`, `Approved (${proposals.counts.approved})`)}</option>
                    <option value="rejected">{t(`已忽略 (${proposals.counts.rejected})`, `Rejected (${proposals.counts.rejected})`)}</option>
                    <option value="all">{t("全部", "All")}</option>
                  </Select>
                  <Select value={proposalKindFilter} onChange={(e) => setProposalKindFilter(e.target.value as ProposalKind | "all")} className="sm:!w-32">
                    <option value="all">{t("全部类型", "All types")}</option>
                    <option value="new">{t("新增模板", "New")}</option>
                    <option value="update">{t("保鲜更新", "Update")}</option>
                  </Select>
                  <Button
                    size="sm"
                    disabled={!prompts.curationEnabled}
                    busy={busyKey === "curate-discover"}
                    title={prompts.curationEnabled ? undefined : t("需开启 MODEL_CALLS_ENABLED=true 且 PROMPTS_CURATION_ENABLED=true", "Requires MODEL_CALLS_ENABLED=true and PROMPTS_CURATION_ENABLED=true")}
                    onClick={() => mutate("curate-discover", "POST", "/api/admin/prompts/curate", { mode: "discover" }, t("已加入新模板发现扫描队列。", "Discovery scan queued."))}
                  >
                    {t("扫描新模板", "Scan new")}
                  </Button>
                  <Button
                    size="sm"
                    disabled={!prompts.curationEnabled}
                    busy={busyKey === "curate-refresh"}
                    title={prompts.curationEnabled ? undefined : t("需开启 MODEL_CALLS_ENABLED=true 且 PROMPTS_CURATION_ENABLED=true", "Requires MODEL_CALLS_ENABLED=true and PROMPTS_CURATION_ENABLED=true")}
                    onClick={() => mutate("curate-refresh", "POST", "/api/admin/prompts/curate", { mode: "refresh" }, t("已加入旧模板保鲜检测队列。", "Freshness scan queued."))}
                  >
                    {t("检测保鲜", "Scan refresh")}
                  </Button>
                </div>
              }
            >
              <div className="mb-4 flex flex-col gap-2.5 rounded-control bg-bg-sunk px-3.5 py-3 text-ui-caption-lg text-ink-2 ring-1 ring-line">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-medium text-ink">{t("安全阀状态：", "Safety valves:")}</span>
                  <Badge tone={prompts.curationEnabled ? "ok" : "muted"}>
                    {prompts.curationEnabled ? t("AI 扫描：开启", "AI scan: ON") : t("AI 扫描：关闭", "AI scan: OFF")}
                  </Badge>
                  <Badge tone={prompts.autoReviewEnabled ? "ok" : "muted"}>
                    {prompts.autoReviewEnabled ? t("自动评审：开启", "Auto-review: ON") : t("自动评审：关闭", "Auto-review: OFF")}
                  </Badge>
                  <Badge tone={prompts.autoPublishEnabled ? "ok" : prompts.autoReviewEnabled ? "warn" : "muted"}>
                    {prompts.autoPublishEnabled
                      ? t("全自动发布：开启", "Auto-publish: ON")
                      : prompts.autoReviewEnabled
                        ? t("全自动发布：关闭（评分观察模式）", "Auto-publish: OFF (shadow mode)")
                        : t("全自动发布：关闭", "Auto-publish: OFF")}
                  </Badge>
                </div>
                <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-ui-caption text-ink-3">
                  <span className="num">
                    {t(
                      `滚动 ${prompts.autoPublishQuota.windowDays} 天自动新增配额：${prompts.autoPublishQuota.newUsed} / ${prompts.autoPublishQuota.newLimit}`,
                      `Rolling ${prompts.autoPublishQuota.windowDays}d auto-new quota: ${prompts.autoPublishQuota.newUsed} / ${prompts.autoPublishQuota.newLimit}`,
                    )}
                  </span>
                  <span className="num">
                    {t(
                      `滚动 ${prompts.autoPublishQuota.windowDays} 天自动更新配额：${prompts.autoPublishQuota.updateUsed} / ${prompts.autoPublishQuota.updateLimit}`,
                      `Rolling ${prompts.autoPublishQuota.windowDays}d auto-update quota: ${prompts.autoPublishQuota.updateUsed} / ${prompts.autoPublishQuota.updateLimit}`,
                    )}
                  </span>
                  <span>
                    {t("自动发布门槛：加权总分 ≥ 60 且 安全 ≥ 90", "Auto-publish bar: weighted score >= 60 and safety >= 90")}
                  </span>
                </div>
              </div>

              {filteredProposals.length === 0 ? (
                <Empty>{t("当前筛选下暂无提案。", "No proposals in this view.")}</Empty>
              ) : (
                <div className="space-y-4">
                  {filteredProposals.map((p) => {
                    const reviewDetail = p.reviewDetail;
                    const rollbackCandidate = p.status === "approved"
                      && p.proposalKind === "update"
                      && p.targetCurrent?.previousSnapshot
                      ? p.targetCurrent
                      : null;

                    return (
                      <article key={p.id} className="min-w-0 rounded-panel bg-surface p-4 ring-1 ring-line">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                            <Badge tone={p.proposalKind === "new" ? "accent" : "warn"}>
                              {p.proposalKind === "new" ? t("新增提案", "New template") : t("保鲜更新", "Freshness update")}
                            </Badge>
                            <Badge tone={proposalStatusTone(p.status)}>
                              {p.status === "pending" ? t("待审核", "Pending") : p.status === "approved" ? t("已采纳", "Approved") : t("已忽略", "Rejected")}
                            </Badge>
                            {p.reviewScore !== null && (
                              <Badge tone={scoreTone(p.reviewScore)}>
                                {t(`总分 ${p.reviewScore}`, `Score ${p.reviewScore}`)}
                              </Badge>
                            )}
                            {p.reviewRiskLevel && (
                              <Badge tone={riskTone(p.reviewRiskLevel)}>
                                {p.reviewRiskLevel === "low"
                                  ? t("低风险", "Low risk")
                                  : p.reviewRiskLevel === "medium"
                                    ? t("中风险", "Medium risk")
                                    : t("高风险", "High risk")}
                              </Badge>
                            )}
                            {p.reviewState === "deferred" && (
                              <Badge tone="warn">{t("配额顺延", "Deferred (quota)")}</Badge>
                            )}
                            {p.reviewState === "passed" && p.status === "pending" && (
                              <Badge tone="ok">{t("观察通过", "Shadow pass")}</Badge>
                            )}
                            {p.reviewedBy === "auto:guard" && (
                              <Badge tone="bad">{t("自动执行：auto:guard", "Auto: auto:guard")}</Badge>
                            )}
                            {p.reviewedBy === "auto:llm-review" && (
                              <Badge tone={p.status === "approved" ? "ok" : "bad"}>
                                {t("自动执行：auto:llm-review", "Auto: auto:llm-review")}
                              </Badge>
                            )}
                            <code className="mono break-all text-ui-caption text-ink-3">{p.targetSlug ?? p.draft.slug}</code>
                            {p.modelUsed && <span className="break-all text-ui-caption text-ink-4">{p.modelUsed}</span>}
                          </div>
                          <span className="text-ui-caption text-ink-4"><Time at={p.createdAt} /></span>
                        </div>

                        <h3 className="mt-2.5 break-words text-ui-body-sm font-semibold text-ink">
                          {locale === "zh" ? p.draft.title.zh : p.draft.title.en}{" "}
                          <span className="font-normal text-ink-3">/ {locale === "zh" ? p.draft.title.en : p.draft.title.zh}</span>
                        </h3>
                        {(p.rationale.zh || p.rationale.en) && (
                          <p className="mt-1.5 break-words text-ui-label leading-relaxed text-ink-2">
                            {locale === "zh" ? (p.rationale.zh || p.rationale.en) : (p.rationale.en || p.rationale.zh)}
                          </p>
                        )}

                        {reviewDetail && (
                          <div className="mt-3 min-w-0 space-y-2.5 rounded-control bg-bg-sunk/60 p-3 ring-1 ring-line">
                            <div className="flex flex-wrap items-center justify-between gap-2 text-ui-caption">
                              <span className="min-w-0 break-words font-medium text-ink-2">
                                {t("自动风险评审结果", "Automated risk review")}
                                {reviewDetail.reviewerModel && (
                                  <span className="ml-1.5 font-normal text-ink-4">({reviewDetail.reviewerModel})</span>
                                )}
                              </span>
                              <span className="text-ink-4"><Time at={reviewDetail.reviewedAt} /></span>
                            </div>

                            {reviewDetail.scores && (
                              <div className="grid grid-cols-2 gap-2 sm:grid-cols-5">
                                {DIMENSION_LABELS.map((dim) => {
                                  const val = reviewDetail.scores![dim.key];
                                  const redLineFailed = dim.key === "safety" && val < 90;
                                  return (
                                    <div key={dim.key} className="min-w-0 rounded-mark bg-surface px-2 py-1.5 ring-1 ring-line">
                                      <div className="flex min-w-0 items-center justify-between gap-1 text-ui-caption-sm text-ink-4">
                                        <span className="min-w-0 truncate">{t(dim.label)}</span>
                                        <span className="shrink-0">{dim.weight}</span>
                                      </div>
                                      <div className={`num mt-0.5 text-ui-label font-semibold ${redLineFailed ? "text-hot" : "text-ink"}`}>
                                        {val}
                                        {dim.key === "safety" && (
                                          <span className="ml-1 text-ui-caption-sm font-normal text-ink-4">
                                            {t("≥90", ">=90")}
                                          </span>
                                        )}
                                      </div>
                                    </div>
                                  );
                                })}
                              </div>
                            )}

                            {reviewDetail.riskFlags.length > 0 && (
                              <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                                <span className="text-ui-caption text-ink-3">{t("风险标记：", "Risk flags:")}</span>
                                {reviewDetail.riskFlags.map((flag) => (
                                  <Badge key={flag} tone="bad">
                                    <code className="mono break-all">{flag}</code>
                                  </Badge>
                                ))}
                              </div>
                            )}

                            {reviewDetail.guard.failures.length > 0 && (
                              <ul className="list-disc space-y-0.5 pl-5 text-ui-caption text-hot">
                                {reviewDetail.guard.failures.map((f, idx) => (
                                  <li key={`${f.code}-${idx}`} className="break-words">
                                    <code className="mono mr-1 break-all">{f.code}</code>
                                    {t(f.message)}
                                  </li>
                                ))}
                              </ul>
                            )}

                            {reviewDetail.reason && (reviewDetail.reason.zh || reviewDetail.reason.en) && (
                              <p className="break-words text-ui-caption-lg leading-relaxed text-ink-2">
                                {locale === "zh"
                                  ? (reviewDetail.reason.zh || reviewDetail.reason.en)
                                  : (reviewDetail.reason.en || reviewDetail.reason.zh)}
                              </p>
                            )}
                          </div>
                        )}

                        {(p.sourceArticles?.length || p.sourceUrls.length > 0) && (
                          <div className="mt-2 flex flex-wrap items-center gap-2 text-ui-caption text-ink-3">
                            <span>{t("来源：", "Sources:")}</span>
                            {p.sourceArticles?.map((a) => (
                              <a key={a.id} href={a.url} target="_blank" rel="noreferrer" className="break-words text-accent hover:underline">
                                {a.title}
                              </a>
                            ))}
                            {!p.sourceArticles?.length && p.sourceUrls.map((u) => (
                              <a key={u} href={u} target="_blank" rel="noreferrer" className="break-all text-accent hover:underline">
                                {u}
                              </a>
                            ))}
                          </div>
                        )}

                        {p.proposalKind === "update" && p.targetCurrent && (
                          <div className="mt-3 grid grid-cols-1 gap-3 rounded-control bg-bg-sunk/60 p-3 text-ui-caption-lg ring-1 ring-line sm:grid-cols-2">
                            <div>
                              <div className="font-medium text-ink-3">{t("当前版本", "Current")} ({p.targetCurrent.modelEra || "—"})</div>
                              <div className="mt-1 text-ink-2">{t(p.targetCurrent.modelFit)}</div>
                              <pre className="mono mt-2 max-h-40 overflow-y-auto whitespace-pre-wrap break-words text-ui-caption text-ink-3">{t(p.targetCurrent.body)}</pre>
                            </div>
                            <div>
                              <div className="font-medium text-ok">{t("建议修订", "Proposed")} ({p.draft.modelEra || "—"})</div>
                              <div className="mt-1 text-ink-2">{t(p.draft.modelFit)}</div>
                              <pre className="mono mt-2 max-h-40 overflow-y-auto whitespace-pre-wrap break-words text-ui-caption text-ink">{t(p.draft.body)}</pre>
                            </div>
                          </div>
                        )}

                        {(p.status === "pending" || rollbackCandidate) && (
                          <div className="mt-3.5 flex flex-wrap gap-2">
                            {p.status === "pending" && (
                              <>
                                <Button
                                  size="sm"
                                  tone="primary"
                                  onClick={() => openEditor(proposalToDraft(p))}
                                >
                                  {t("编辑后发布", "Edit & publish")}
                                </Button>
                                <Button
                                  size="sm"
                                  tone="secondary"
                                  busy={busyKey === `approve-draft-${p.id}`}
                                  onClick={() =>
                                    mutate(
                                      `approve-draft-${p.id}`,
                                      "POST",
                                      `/api/admin/prompts/proposals/${p.id}/approve`,
                                      { publish: false },
                                      t("提案已采纳并保存为草稿。", "Proposal saved as draft."),
                                    )
                                  }
                                >
                                  {t("保存为草稿", "Save as draft")}
                                </Button>
                                {prompts.autoReviewEnabled && (
                                  <Button
                                    size="sm"
                                    tone="accent"
                                    busy={busyKey === `review-${p.id}`}
                                    onClick={() =>
                                      mutate(
                                        `review-${p.id}`,
                                        "POST",
                                        `/api/admin/prompts/proposals/${p.id}/review`,
                                        undefined,
                                        t("已加入自动风险评审队列。", "Queued for automated risk review."),
                                      )
                                    }
                                  >
                                    {t("执行自动评审", "Run auto-review")}
                                  </Button>
                                )}
                                <Button size="sm" tone="ghost" onClick={() => setRejectTarget(p)}>
                                  {t("忽略", "Reject")}
                                </Button>
                              </>
                            )}
                            {rollbackCandidate && (
                              <Button
                                size="sm"
                                tone="warn"
                                busy={busyKey === `rollback-${rollbackCandidate.slug}`}
                                onClick={() => setRollbackTarget(rollbackCandidate)}
                              >
                                {t("回滚上一版", "Rollback")}
                              </Button>
                            )}
                          </div>
                        )}
                      </article>
                    );
                  })}
                </div>
              )}
            </Card>
          )}
        </>
      )}

      <ReasonDialog
        open={rejectTarget !== null}
        title={t("忽略这条 AI 提案", "Reject AI proposal")}
        description={rejectTarget ? `${t(rejectTarget.draft.title)} (${rejectTarget.targetSlug ?? rejectTarget.draft.slug})` : undefined}
        confirmLabel={t("确认忽略", "Reject proposal")}
        reasonMode="optional"
        busy={rejectTarget !== null && busyKey === `reject-${rejectTarget.id}`}
        onClose={() => setRejectTarget(null)}
        onSubmit={async (reason) => {
          if (!rejectTarget) return false;
          const ok = await mutate(
            `reject-${rejectTarget.id}`,
            "POST",
            `/api/admin/prompts/proposals/${rejectTarget.id}/reject`,
            { reason: reason || undefined },
            t("提案已忽略。", "Proposal rejected."),
          );
          return ok !== null;
        }}
      />

      <ReasonDialog
        open={rollbackTarget !== null}
        title={t("回滚到上一版快照", "Rollback to previous version")}
        description={
          rollbackTarget?.previousSnapshot
            ? t(
              `将把模板 ${rollbackTarget.slug} 从 v${rollbackTarget.version} 回滚至历史版本 v${rollbackTarget.previousSnapshot.version}，并立即刷新公开页面与缓存。`,
              `Revert ${rollbackTarget.slug} from v${rollbackTarget.version} back to v${rollbackTarget.previousSnapshot.version} and invalidate public caches immediately.`,
            )
            : undefined
        }
        confirmLabel={t("确认回滚", "Confirm rollback")}
        danger
        reasonMode="optional"
        busy={rollbackTarget !== null && busyKey === `rollback-${rollbackTarget.slug}`}
        onClose={() => setRollbackTarget(null)}
        onSubmit={async (reason) => {
          if (!rollbackTarget) return false;
          const ok = await mutate(
            `rollback-${rollbackTarget.slug}`,
            "POST",
            `/api/admin/prompts/${encodeURIComponent(rollbackTarget.slug)}/rollback`,
            { reason: reason || undefined },
            t("模板已回滚到上一版，公开缓存已刷新。", "Template rolled back to previous version and cache invalidated."),
          );
          return ok !== null;
        }}
      >
        {rollbackTarget?.previousSnapshot && (
          <div className="grid grid-cols-1 gap-2.5 rounded-control bg-bg-sunk p-3 text-ui-caption ring-1 ring-line sm:grid-cols-2">
            <div>
              <div className="font-medium text-ink-3">
                {t(`当前线上 (v${rollbackTarget.version})`, `Current live (v${rollbackTarget.version})`)}
              </div>
              <div className="mt-1 font-medium text-ink">{t(rollbackTarget.title)}</div>
              <div className="mt-0.5 mono text-ink-4">{rollbackTarget.modelEra || "—"}</div>
            </div>
            <div>
              <div className="font-medium text-ok">
                {t(`将恢复至 (v${rollbackTarget.previousSnapshot.version})`, `Restore target (v${rollbackTarget.previousSnapshot.version})`)}
              </div>
              <div className="mt-1 font-medium text-ink">{t(rollbackTarget.previousSnapshot.title)}</div>
              <div className="mt-0.5 mono text-ink-4">{rollbackTarget.previousSnapshot.modelEra || "—"}</div>
            </div>
          </div>
        )}
      </ReasonDialog>
    </AdminPage>
  );
}
