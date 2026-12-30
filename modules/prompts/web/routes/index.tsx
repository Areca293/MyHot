// Prompt & Agent template library index page (/prompts & /zh/prompts).
import { useMemo, useState } from "react";
import { useSearchParams } from "react-router";
import { SITE } from "@aihot/site";
import { IconArrowRight, IconBookmark, IconClose, IconPlug, IconSearch } from "@aihot/web/components/icons";
import { PhoneBar } from "@aihot/web/components/shell/PhoneBar";
import type { Screen } from "@aihot/web/components/shell/screens";
import { buttonClass, ToggleChip } from "@aihot/web/components/ui/Controls";
import { IntentLink } from "@aihot/web/components/ui/IntentLink";
import { Kicker } from "@aihot/web/components/ui/Kicker";
import { EmptyState } from "@aihot/web/components/ui/Page";
import { PillTabs } from "@aihot/web/components/ui/Tabs";
import { edgeTtl } from "@aihot/web/lib/api.server";
import { useHydrated } from "@aihot/web/lib/hydration";
import { L, localeOf, localizePath, translator, useLocale, useT } from "@aihot/web/lib/i18n";
import { breadcrumbLd, listPath, pageMeta, siteUrl } from "@aihot/web/lib/seo";
import {
  PROMPT_KIND_META,
  PROMPT_KINDS,
  PROMPT_SCENARIO_LIST,
  PROMPT_TEMPLATES,
  type PromptKind,
  type PromptTemplate,
} from "../../catalog.ts";
import {
  filterPromptTemplates,
  isPromptAudienceFilter,
  isPromptKind,
  type PromptAudienceFilter,
  type PromptKindFilter,
} from "../../render.ts";
import { PromptAudienceBadge, PromptCopyButton, PromptKindBadge } from "../components.tsx";
import { toggleSavedPrompt, useSavedPromptSlugs } from "../storage.ts";

export const handle: Screen = { tab: "me", name: L("提示词与模板", "Prompts") };

export function headers() {
  return edgeTtl(3600);
}

const VALID_SCENARIOS = new Set(PROMPT_SCENARIO_LIST.map((s) => s.key));

function readQueryFilters(search: string): {
  audience: PromptAudienceFilter;
  kind: PromptKindFilter;
  scenario: string | null;
  q: string;
} {
  const params = new URLSearchParams(search);
  const rawAudience = params.get("audience");
  const rawKind = params.get("kind");
  const rawScenario = params.get("scenario")?.trim().toLowerCase() || null;
  const q = (params.get("q") ?? "").trim().slice(0, 120);
  return {
    audience: isPromptAudienceFilter(rawAudience) ? rawAudience : "all",
    kind: isPromptKind(rawKind) ? rawKind : "all",
    scenario: rawScenario && VALID_SCENARIOS.has(rawScenario) ? rawScenario : null,
    q,
  };
}

export function meta({ location }: { location: { pathname: string; search: string } }) {
  const locale = localeOf(location.pathname);
  const t = translator(locale);
  const f = readQueryFilters(location.search);
  const filtered = f.audience !== "all" || f.kind !== "all" || !!f.scenario || !!f.q;
  const path = listPath("/prompts", {
    audience: f.audience === "all" ? null : f.audience,
    kind: f.kind === "all" ? null : f.kind,
    scenario: f.scenario,
    q: f.q || null,
  });
  const base = siteUrl();
  const url = (p: string) => `${base}${localizePath(p, locale)}`;
  const title = t("提示词与 Agent 模板库", "Prompt & Agent Template Library");
  const description = t(
    `精选 ${PROMPT_TEMPLATES.length} 套中英文提示词、系统指令、AGENTS.md / SKILL.md 配置与多步工作流，覆盖大众效率与研发工程，支持在线填槽、一键复制与下载。`,
    `${PROMPT_TEMPLATES.length} curated bilingual prompts, system prompts, AGENTS.md / SKILL.md configs, and workflows for everyday productivity and engineering—fill slots, copy, or download.`,
  );
  return pageMeta({
    locale,
    title,
    description,
    path,
    image: "/og/pages/agent.png",
    noindex: filtered,
    jsonLd: filtered
      ? undefined
      : [
          {
            "@context": "https://schema.org",
            "@type": "CollectionPage",
            "@id": `${url("/prompts")}#collection`,
            url: url("/prompts"),
            name: title,
            description,
            inLanguage: locale === "zh" ? "zh-CN" : "en",
            isPartOf: { "@id": `${url("/")}#website` },
            mainEntity: {
              "@type": "ItemList",
              numberOfItems: PROMPT_TEMPLATES.length,
              itemListElement: PROMPT_TEMPLATES.map((tpl, idx) => ({
                "@type": "ListItem",
                position: idx + 1,
                name: t(tpl.title),
                url: url(`/prompts/${tpl.slug}`),
              })),
            },
          },
          breadcrumbLd([{ name: SITE.name, path: "/" }, { name: L("提示词与模板", "Prompts"), path: "/prompts" }], locale),
        ],
  });
}

const BACK = { to: "/more", label: L("我的", "More") };

function PromptCard({
  template,
  saved,
  hydrated,
  bumped,
  onToggleSave,
}: {
  template: PromptTemplate;
  saved: boolean;
  hydrated: boolean;
  bumped: number;
  onToggleSave: (slug: string) => void;
}) {
  const t = useT();
  const locale = useLocale();
  const isSaved = hydrated && saved;
  const varCount = template.variables.length;

  return (
    <article className="card card-hover group flex h-full flex-col p-5">
      <div className="flex items-start justify-between gap-2">
        <div className="flex min-w-0 flex-wrap items-center gap-1.5">
          <PromptKindBadge kind={template.kind} />
          <PromptAudienceBadge audience={template.audience} />
        </div>
        <button
          type="button"
          aria-pressed={isSaved}
          aria-label={isSaved ? t("取消收藏模板", "Remove template from saved") : t("收藏模板", "Save template")}
          title={isSaved ? t("取消收藏", "Unsave") : t("收藏", "Save")}
          onClick={() => onToggleSave(template.slug)}
          className={`-mr-2 -mt-2 grid size-11 shrink-0 place-items-center rounded-control press lg:mr-0 lg:mt-0 lg:size-8 touch:size-11 ${
            isSaved ? "text-accent" : "text-ink-4 hover:bg-bg-sunk hover:text-ink-2"
          }`}
        >
          <span key={bumped} className={`flex ${bumped > 0 ? "anim-bump" : ""}`}>
            <IconBookmark size={16} filled={isSaved} />
          </span>
        </button>
      </div>

      <h2 className="mt-3 text-ui-body-xl font-semibold leading-[1.45] text-ink">
        <IntentLink
          viewTransition
          to={`/prompts/${template.slug}`}
          className="transition-colors hover:text-accent"
        >
          {t(template.title)}
        </IntentLink>
      </h2>

      <p className="mt-2 line-clamp-2 flex-1 text-ui-body-sm leading-[1.7] text-ink-3">
        {t(template.summary)}
      </p>

      <div className="mt-3.5 flex flex-wrap items-center gap-1.5">
        {template.scenarios.map((scenario) => (
          <span key={scenario.key} className="chip">
            {t(scenario.label)}
          </span>
        ))}
        {template.kind === "agent-config" && (
          <span className="mono rounded-mark border border-line-soft bg-bg-sunk px-2 py-0.5 text-ui-caption-sm text-ink-3">
            {template.filename}
          </span>
        )}
      </div>

      <div className="mt-4 flex flex-wrap items-center justify-between gap-2 border-t border-line-soft pt-3.5">
        <span className="text-ui-caption text-ink-4">
          {t(
            <>
              <span className="num font-medium text-ink-3">{varCount}</span> 个变量槽位
            </>,
            <>
              <span className="num font-medium text-ink-3">{varCount}</span> {varCount === 1 ? "variable" : "variables"}
            </>,
          )}
        </span>
        <div className="flex items-center gap-2">
          <PromptCopyButton
            text={template.body[locale]}
            label={t("复制", "Copy")}
            variant="secondary"
            size="sm"
          />
          <IntentLink
            viewTransition
            to={`/prompts/${template.slug}`}
            className="inline-flex h-11 items-center gap-1 rounded-full px-2.5 text-ui-caption-lg font-semibold text-accent transition-colors hover:text-accent-ink lg:h-8 touch:h-11"
          >
            {t("在线填槽", "Customize")}
            <IconArrowRight size={13} />
          </IntentLink>
        </div>
      </div>
    </article>
  );
}

export default function PromptsIndexPage() {
  const t = useT();
  const [params, setParams] = useSearchParams();
  const hydrated = useHydrated();
  const savedSlugs = useSavedPromptSlugs();
  const savedSet = useMemo(() => new Set(savedSlugs), [savedSlugs]);

  const rawAudience = params.get("audience");
  const rawKind = params.get("kind");
  const rawScenario = params.get("scenario")?.trim().toLowerCase() || null;
  const audience: PromptAudienceFilter = isPromptAudienceFilter(rawAudience) ? rawAudience : "all";
  const kind: PromptKindFilter = isPromptKind(rawKind) ? rawKind : "all";
  const scenario = rawScenario && VALID_SCENARIOS.has(rawScenario) ? rawScenario : null;
  const q = params.get("q") ?? "";

  const [savedOnly, setSavedOnly] = useState(false);
  const [bumped, setBumped] = useState<Record<string, number>>({});

  function updateQuery(patch: Partial<Record<"audience" | "kind" | "scenario" | "q", string | null>>) {
    const next = new URLSearchParams(params);
    for (const [key, value] of Object.entries(patch)) {
      const cleaned = value?.trim() ?? "";
      if (!cleaned || cleaned === "all") next.delete(key);
      else next.set(key, cleaned);
    }
    setParams(next, { replace: true, preventScrollReset: true });
  }

  function resetAllFilters() {
    setSavedOnly(false);
    setParams(new URLSearchParams(), { replace: true, preventScrollReset: true });
  }

  function handleToggleSave(slug: string) {
    const nowSaved = toggleSavedPrompt(slug);
    if (nowSaved) {
      setBumped((prev) => ({ ...prev, [slug]: (prev[slug] ?? 0) + 1 }));
    }
  }

  const audienceCounts = useMemo(
    () => ({
      all: PROMPT_TEMPLATES.length,
      general: filterPromptTemplates(PROMPT_TEMPLATES, { audience: "general" }).length,
      builder: filterPromptTemplates(PROMPT_TEMPLATES, { audience: "builder" }).length,
    }),
    [],
  );

  const kindCounts = useMemo(() => {
    const scoped = filterPromptTemplates(PROMPT_TEMPLATES, { audience });
    const counts: Record<PromptKindFilter, number> = {
      all: scoped.length,
      prompt: 0,
      system: 0,
      "agent-config": 0,
      workflow: 0,
    };
    for (const tpl of scoped) counts[tpl.kind]++;
    return counts;
  }, [audience]);

  const visible = useMemo(
    () =>
      filterPromptTemplates(PROMPT_TEMPLATES, {
        audience,
        kind,
        scenario,
        q,
        savedOnly: hydrated && savedOnly,
        savedSlugs: savedSet,
      }),
    [audience, kind, scenario, q, hydrated, savedOnly, savedSet],
  );

  const hasFilters = audience !== "all" || kind !== "all" || !!scenario || q.trim().length > 0 || savedOnly;
  const chip = "inline-flex h-7 items-center gap-1.5 rounded-full border border-line bg-surface px-2.5 text-ui-caption text-ink-3";

  return (
    <div className="pb-14 lg:pt-2">
      <PhoneBar back={BACK} title={t("提示词与模板", "Prompts")} />

      <header className="pt-4 lg:pt-0">
        <Kicker>{t("提示词与模板库", "Prompt & Agent Library")}</Kicker>
        <h1
          data-page-title=""
          className="mt-4 text-ui-title-4 font-semibold leading-[1.28] tracking-[-0.02em] text-ink sm:text-ui-title-6"
        >
          {t("拿来就能用的提示词与 Agent 模板", "Ready-to-use prompts & agent templates")}
        </h1>
        <p className="mt-3 max-w-[44em] text-ui-body leading-[1.8] text-ink-3">
          {t(
            "覆盖日常提效、深度调研、代码评审与 Coding Agent 工程规范（AGENTS.md / SKILL.md）。纯本地填槽预览，不登录、不调模型，改完直接复制或下载 Markdown。",
            "Curated for everyday knowledge work, deep research, code review, and coding-agent specs (AGENTS.md / SKILL.md). Fill variables locally with zero sign-in or model calls, then copy or download Markdown.",
          )}
        </p>
        <div className="mt-4 flex flex-wrap items-center gap-2">
          <span className={chip}>
            {t(
              <>
                <span className="num font-semibold text-ink-2">{PROMPT_TEMPLATES.length}</span> 套双语精选
              </>,
              <>
                <span className="num font-semibold text-ink-2">{PROMPT_TEMPLATES.length}</span> bilingual templates
              </>,
            )}
          </span>
          <span className={chip}>{t("本地填槽 · 一键复制 / 下载", "Local variable slots · Copy or download")}</span>
          <IntentLink
            viewTransition
            to="/agent"
            className="inline-flex h-7 items-center gap-1.5 rounded-full border border-line bg-surface px-2.5 text-ui-caption text-accent transition-colors hover:border-accent/40 hover:bg-accent-softer"
          >
            <IconPlug size={13} />
            {t("也支持 MCP 工具读取", "Also available via MCP")}
          </IntentLink>
        </div>
      </header>

      <section
        aria-label={t("筛选与搜索", "Filter and search")}
        className="card mt-7 space-y-3.5 p-4 sm:p-5"
      >
        <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
          <PillTabs
            layoutId="prompts-audience"
            size="sm"
            label={t("适用人群", "Audience")}
            active={audience}
            onSelect={(key) => updateQuery({ audience: key })}
            items={[
              { key: "all", label: t("全部人群", "All"), count: audienceCounts.all },
              { key: "general", label: t("效率通用", "Everyday"), count: audienceCounts.general },
              { key: "builder", label: t("研发与 Agent", "Developers & Agents"), count: audienceCounts.builder },
            ]}
          />

          <div className="group relative w-full lg:w-72">
            <label htmlFor="prompts-search" className="sr-only">
              {t("搜索模板标题、场景或关键词", "Search templates by title, scenario, or keyword")}
            </label>
            <IconSearch
              size={16}
              className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 text-ink-4 transition-colors group-focus-within:text-accent"
            />
            <input
              id="prompts-search"
              type="search"
              value={q}
              onChange={(e) => updateQuery({ q: e.target.value.slice(0, 120) })}
              placeholder={t("搜索标题、AGENTS.md、代码评审…", "Search title, AGENTS.md, code review…")}
              autoComplete="off"
              className="h-11 w-full rounded-full bg-well pl-10 pr-10 text-ui-body-sm text-ink outline-none ring-1 ring-inset ring-line-soft placeholder:text-ink-4 hover:ring-line-strong focus:bg-surface focus:shadow-[0_0_0_3px_var(--accent-soft)] focus:ring-accent lg:h-9 touch:h-11"
            />
            {q && (
              <button
                type="button"
                aria-label={t("清空搜索", "Clear search")}
                onClick={() => updateQuery({ q: null })}
                className="absolute right-2 top-1/2 grid size-8 -translate-y-1/2 place-items-center rounded-full text-ink-4 hover:bg-bg-sunk hover:text-ink touch:size-11"
              >
                <IconClose size={14} />
              </button>
            )}
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2.5">
          <PillTabs
            layoutId="prompts-kind"
            size="xs"
            pinFirst
            label={t("模板形态", "Template kind")}
            active={kind}
            onSelect={(key) => updateQuery({ kind: key as PromptKind | "all" })}
            items={[
              { key: "all", label: t("全部形态", "All kinds"), count: kindCounts.all },
              ...PROMPT_KINDS.map((k) => ({
                key: k,
                label: t(PROMPT_KIND_META[k].label),
                count: kindCounts[k],
              })),
            ]}
          />

          <ToggleChip on={hydrated && savedOnly} onToggle={() => setSavedOnly((v) => !v)}>
            {t(
              <>
                仅看已收藏
                {hydrated && savedSlugs.length > 0 && <span className="num text-ink-4">({savedSlugs.length})</span>}
              </>,
              <>
                Saved only
                {hydrated && savedSlugs.length > 0 && <span className="num text-ink-4">({savedSlugs.length})</span>}
              </>,
            )}
          </ToggleChip>
        </div>

        <div className="flex flex-wrap items-center gap-1.5 border-t border-line-soft pt-3">
          <span className="mr-1 text-ui-caption font-medium text-ink-4">{t("场景", "Scenario")}</span>
          {PROMPT_SCENARIO_LIST.map((item) => {
            const active = scenario === item.key;
            return (
              <button
                key={item.key}
                type="button"
                aria-pressed={active}
                onClick={() => updateQuery({ scenario: active ? null : item.key })}
                className={`inline-flex h-11 items-center rounded-full border px-3 text-ui-caption-lg font-medium press lg:h-7 touch:h-11 ${
                  active
                    ? "border-accent/40 bg-accent-soft text-accent"
                    : "border-line-soft bg-bg-sunk text-ink-3 hover:border-line-strong hover:text-ink"
                }`}
              >
                {t(item.label)}
              </button>
            );
          })}
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-line-soft pt-2.5 text-ui-caption-lg text-ink-4">
          <span>
            {t(
              <>
                当前显示 <span className="num font-semibold text-ink-2">{visible.length}</span> / {PROMPT_TEMPLATES.length} 套模板
              </>,
              <>
                Showing <span className="num font-semibold text-ink-2">{visible.length}</span> of {PROMPT_TEMPLATES.length} templates
              </>,
            )}
          </span>
          {hasFilters && (
            <button
              type="button"
              onClick={resetAllFilters}
              className="inline-flex min-h-11 items-center gap-1 font-medium text-accent transition-colors hover:text-accent-ink lg:min-h-0 touch:min-h-11"
            >
              <IconClose size={13} />
              {t("重置筛选", "Reset filters")}
            </button>
          )}
        </div>
      </section>

      {visible.length === 0 ? (
        <div className="card mt-6">
          <EmptyState
            title={savedOnly && savedSlugs.length === 0 ? t("还没有收藏的模板", "No saved templates yet") : t("没有匹配的模板", "No matching templates")}
            action={
              <button type="button" onClick={resetAllFilters} className={buttonClass("secondary", "md")}>
                {t("查看全部模板", "Show all templates")}
              </button>
            }
          >
            {savedOnly && savedSlugs.length === 0
              ? t(
                  "点击任意模板卡片右上角的书签图标即可收藏到本机浏览器，方便随时回看。",
                  "Select the bookmark icon on any template card to save it locally in this browser.",
                )
              : t(
                  "试试放宽受众或形态筛选，或换一个更简短的关键词。",
                  "Try broadening your audience or kind filter, or search with a shorter keyword.",
                )}
          </EmptyState>
        </div>
      ) : (
        <ul className="mt-6 grid grid-cols-1 gap-3.5 md:grid-cols-2 xl:grid-cols-3">
          {visible.map((tpl) => (
            <li key={tpl.slug} className="min-w-0">
              <PromptCard
                template={tpl}
                saved={savedSet.has(tpl.slug)}
                hydrated={hydrated}
                bumped={bumped[tpl.slug] ?? 0}
                onToggleSave={handleToggleSave}
              />
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
