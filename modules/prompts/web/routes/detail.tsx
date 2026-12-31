// Prompt & Agent template detail page with interactive variable slots and live preview (/prompts/:slug & /zh/prompts/:slug).
import { useEffect, useMemo, useState } from "react";
import { useLoaderData } from "react-router";
import { SITE } from "@aihot/site";
import { IconBookmark, IconCheck, IconChevronRight, IconDownload } from "@aihot/web/components/icons";
import { BackLink } from "@aihot/web/components/shell/BackLink";
import { PhoneBar } from "@aihot/web/components/shell/PhoneBar";
import type { Screen } from "@aihot/web/components/shell/screens";
import { Badge } from "@aihot/web/components/ui/Badge";
import { buttonClass } from "@aihot/web/components/ui/Controls";
import { IntentLink } from "@aihot/web/components/ui/IntentLink";
import { AsideCard } from "@aihot/web/components/ui/Page";
import { cachedPage, loadOr404 } from "@aihot/web/lib/api.server";
import { useHydrated } from "@aihot/web/lib/hydration";
import { L, localeOf, localizePath, translator, useLocale, useT } from "@aihot/web/lib/i18n";
import { breadcrumbLd, pageMeta, siteUrl } from "@aihot/web/lib/seo";
import {
  PROMPT_AUDIENCE_META,
  PROMPT_KIND_META,
  RELATED_TOPIC_LABELS,
} from "../../catalog.ts";
import { buildDownloadMarkdown, exampleValuesFor, renderPromptTemplate } from "../../render.ts";
import type { PublicPromptDetailResponse } from "../../schema.ts";
import { PromptAudienceBadge, PromptCopyButton, PromptCopyIconButton, PromptKindBadge } from "../components.tsx";
import { toggleSavedPrompt, useIsPromptSaved } from "../storage.ts";

export const handle: Screen = { tab: "me", name: L("提示词与模板", "Prompts") };
export { pageHeaders as headers } from "@aihot/web/lib/api.server";

export async function loader({ params, request }: { params: { slug?: string }; request: Request }) {
  const slug = (params.slug ?? "").trim();
  if (!slug) throw new Response("Not Found", { status: 404 });
  const payload = await loadOr404<PublicPromptDetailResponse>(
    `/api/v1/prompts/${encodeURIComponent(slug)}`,
    { signal: request.signal },
  );
  return cachedPage(300, payload);
}

export function meta({
  loaderData,
  location,
}: {
  loaderData?: PublicPromptDetailResponse;
  location: { pathname: string };
}) {
  const locale = localeOf(location.pathname);
  const t = translator(locale);
  const template = loaderData?.item;
  if (!template) {
    return pageMeta({
      locale,
      title: t("找不到这个模板", "Template not found"),
      path: "/prompts",
      noindex: true,
    });
  }
  const path = `/prompts/${template.slug}`;
  const base = siteUrl();
  const url = (p: string) => `${base}${localizePath(p, locale)}`;
  return pageMeta({
    locale,
    title: t(template.title),
    description: t(template.summary),
    path,
    image: "/og/pages/agent.png",
    jsonLd: [
      {
        "@context": "https://schema.org",
        "@type": "CreativeWork",
        "@id": `${url(path)}#template`,
        url: url(path),
        name: t(template.title),
        description: t(template.summary),
        inLanguage: locale === "zh" ? "zh-CN" : "en",
        isPartOf: { "@id": `${url("/")}#website` },
        isAccessibleForFree: true,
      },
      breadcrumbLd(
        [
          { name: SITE.name, path: "/" },
          { name: L("提示词与模板", "Prompts"), path: "/prompts" },
          { name: template.title, path },
        ],
        locale,
      ),
    ],
  });
}

function formatDateDay(iso: string | null | undefined): string | null {
  if (!iso) return null;
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return null;
  return date.toISOString().slice(0, 10);
}

export default function PromptDetailPage() {
  const { item: template, related } = useLoaderData<typeof loader>();
  const t = useT();
  const locale = useLocale();
  const hydrated = useHydrated();
  const saved = useIsPromptSaved(template.slug);
  const isSaved = hydrated && saved;

  const [values, setValues] = useState<Record<string, string>>({});
  const [bump, setBump] = useState(0);

  // Reset form values whenever navigating to a different template.
  useEffect(() => {
    setValues({});
  }, [template.slug]);

  const rendered = useMemo(() => renderPromptTemplate(template, values, locale), [template, values, locale]);
  const hasAnyInput = useMemo(() => Object.values(values).some((v) => v.trim().length > 0), [values]);
  const canCopy = rendered.missingCount === 0;
  const reviewedDay = formatDateDay(template.reviewedAt);

  function setVariable(key: string, nextValue: string) {
    setValues((prev) => ({ ...prev, [key]: nextValue }));
  }

  function fillExamples() {
    setValues(exampleValuesFor(template, locale));
  }

  function clearValues() {
    setValues({});
  }

  function handleToggleSave() {
    const nowSaved = toggleSavedPrompt(template.slug);
    if (nowSaved) setBump((n) => n + 1);
  }

  function handleDownload() {
    const content = buildDownloadMarkdown(template, values, locale);
    const blob = new Blob([content], { type: "text/markdown; charset=utf-8" });
    const href = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = href;
    anchor.download = template.filename;
    anchor.click();
    URL.revokeObjectURL(href);
  }

  const aside = (
    <>
      <AsideCard title={t("收藏与信息", "Save & details")}>
        <button
          type="button"
          aria-pressed={isSaved}
          onClick={handleToggleSave}
          className={`${buttonClass(isSaved ? "primary" : "secondary", "md")} w-full`}
        >
          <span key={bump} className={`inline-flex ${bump > 0 ? "anim-bump" : ""}`}>
            <IconBookmark size={16} filled={isSaved} />
          </span>
          {isSaved ? t("已收藏到本机", "Saved locally") : t("收藏这条模板", "Save this template")}
        </button>
        <p className="mt-2.5 text-ui-caption leading-relaxed text-ink-4">
          {t("收藏仅保存在当前浏览器，无需登录。", "Saved locally in this browser—no account required.")}
        </p>

        <dl className="mt-4 space-y-2.5 border-t border-line-soft pt-3.5 text-ui-caption-lg">
          <div className="flex items-baseline justify-between gap-2">
            <dt className="shrink-0 text-ink-4">{t("形态", "Kind")}</dt>
            <dd className="font-medium text-ink-2">{t(PROMPT_KIND_META[template.kind].label)}</dd>
          </div>
          <div className="flex items-baseline justify-between gap-2">
            <dt className="shrink-0 text-ink-4">{t("适用人群", "Audience")}</dt>
            <dd className="font-medium text-ink-2">{t(PROMPT_AUDIENCE_META[template.audience].label)}</dd>
          </div>
          <div className="flex items-baseline justify-between gap-2">
            <dt className="shrink-0 text-ink-4">{t("变量槽位", "Variables")}</dt>
            <dd className="num font-medium text-ink-2">{template.variables.length}</dd>
          </div>
          {template.modelEra && (
            <div className="flex items-baseline justify-between gap-2">
              <dt className="shrink-0 text-ink-4">{t("适配代际", "Model era")}</dt>
              <dd className="mono font-medium text-ink-2">{template.modelEra}</dd>
            </div>
          )}
          {reviewedDay && (
            <div className="flex items-baseline justify-between gap-2">
              <dt className="shrink-0 text-ink-4">{t("最近复核", "Reviewed")}</dt>
              <dd className="num font-medium text-ink-2">{reviewedDay}</dd>
            </div>
          )}
          <div className="space-y-1.5 pt-0.5">
            <dt className="text-ink-4">{t("推荐文件名", "Filename")}</dt>
            <dd className="flex items-center gap-1 rounded-control border border-line-soft bg-bg-sunk/60 py-1 pl-2.5 pr-1">
              <code
                title={template.filename}
                className="mono min-w-0 flex-1 truncate text-ui-caption text-ink-2"
              >
                {template.filename}
              </code>
              <PromptCopyIconButton
                text={template.filename}
                label={t("复制文件名", "Copy filename")}
              />
            </dd>
          </div>
        </dl>
      </AsideCard>

      <AsideCard title={t("适配模型与使用技巧", "Model fit & usage tips")}>
        <div className="well rounded-tile px-3.5 py-2.5 text-ui-caption-lg leading-relaxed text-ink-2">
          <span className="block text-ui-caption font-semibold text-ink-4">{t("推荐模型", "Recommended models")}</span>
          <span className="mt-0.5 block">{t(template.modelFit)}</span>
        </div>
        <ul className="mt-3.5 space-y-2.5 text-ui-label leading-[1.7] text-ink-3">
          {template.tips.map((tip, idx) => (
            <li key={idx} className="flex gap-2">
              <span className="num mt-0.5 text-ui-caption font-semibold text-accent">{idx + 1}.</span>
              <span>{t(tip)}</span>
            </li>
          ))}
        </ul>
      </AsideCard>

      {template.relatedTopics.length > 0 && (
        <AsideCard title={t("相关动态主题", "Related live topics")}>
          <p className="text-ui-caption leading-relaxed text-ink-4">
            {t("前往主题页查看该方向的最新行业进展与精选报道。", "Jump to live topic hubs for the latest industry coverage.")}
          </p>
          <ul className="-mx-2 mt-2.5 space-y-0.5">
            {template.relatedTopics.map((topicSlug) => {
              const label = RELATED_TOPIC_LABELS[topicSlug];
              return (
                <li key={topicSlug}>
                  <IntentLink
                    viewTransition
                    to={`/topics/${topicSlug}`}
                    className="group flex min-h-11 items-center justify-between gap-2 rounded-control px-2 py-2 text-ui-label-lg text-ink-2 transition-colors hover:bg-bg-sunk hover:text-accent lg:min-h-0 touch:min-h-11"
                  >
                    <span className="truncate">{label ? t(label) : topicSlug}</span>
                    <IconChevronRight size={14} className="shrink-0 text-ink-4 transition-colors group-hover:text-accent" />
                  </IntentLink>
                </li>
              );
            })}
          </ul>
        </AsideCard>
      )}

      {related.length > 0 && (
        <AsideCard title={t("同方向推荐模板", "Related templates")}>
          <ul className="-mx-2 space-y-1">
            {related.map((other) => (
              <li key={other.slug}>
                <IntentLink
                  viewTransition
                  to={`/prompts/${other.slug}`}
                  className="group block rounded-control px-2 py-2 transition-colors hover:bg-bg-sunk"
                >
                  <span className="flex items-center gap-1.5">
                    <PromptKindBadge kind={other.kind} />
                  </span>
                  <span className="mt-1.5 block text-ui-label-lg font-medium leading-snug text-ink-2 transition-colors group-hover:text-accent">
                    {t(other.title)}
                  </span>
                </IntentLink>
              </li>
            ))}
          </ul>
        </AsideCard>
      )}
    </>
  );

  return (
    <>
      <PhoneBar back={{ to: "/prompts", label: L("提示词与模板", "Prompts") }} title={t(template.title)} />
      <div className="mx-auto grid max-w-[var(--page-max-reading)] items-start gap-8 pb-14 pt-5 lg:pt-0 side:grid-cols-[minmax(0,1fr)_300px] side:gap-10 2xl:grid-cols-[minmax(0,1fr)_340px]">
        <div className="min-w-0">
          <BackLink to="/prompts" label={L("返回提示词与模板", "Back to Prompts")} />

          <header className="mt-2 lg:mt-3">
            <div className="flex flex-wrap items-center gap-1.5">
              <PromptKindBadge kind={template.kind} />
              <PromptAudienceBadge audience={template.audience} />
              {template.scenarios.map((scenario) => (
                <span key={scenario.key} className="chip">
                  {t(scenario.label)}
                </span>
              ))}
            </div>
            <h1
              data-page-title=""
              className="mt-3.5 text-ui-title-4 font-semibold leading-[1.3] tracking-[-0.02em] text-ink sm:text-ui-title-5"
            >
              {t(template.title)}
            </h1>
            <p className="mt-3 text-ui-body leading-[1.8] text-ink-3">{t(template.summary)}</p>
          </header>

          <section aria-labelledby="variables-heading" className="card mt-7 p-5">
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-line-soft pb-4">
              <div className="flex flex-wrap items-center gap-2">
                <h2 id="variables-heading" className="text-ui-subheading-sm font-semibold text-ink">
                  {t("交互式变量填槽", "Fill variable slots")}
                </h2>
                <Badge tone={rendered.missingCount === 0 ? "ok" : "neutral"}>
                  {t(
                    `已填 ${rendered.filledCount} / ${rendered.totalVars}`,
                    `${rendered.filledCount} / ${rendered.totalVars} filled`,
                  )}
                </Badge>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <button type="button" onClick={fillExamples} className={buttonClass("secondary", "sm")}>
                  {t("填入示例", "Fill examples")}
                </button>
                <button
                  type="button"
                  onClick={clearValues}
                  disabled={!hasAnyInput}
                  className={buttonClass("secondary", "sm")}
                >
                  {t("清空重置", "Clear")}
                </button>
              </div>
            </div>

            <div className="mt-4 space-y-4">
              {template.variables.map((variable) => {
                const inputId = `var-${template.slug}-${variable.key}`;
                const current = values[variable.key] ?? "";
                const filled = current.trim().length > 0;
                const statusMark = filled ? (
                  <span className="inline-flex items-center text-ok" title={t("已填", "Filled")}>
                    <IconCheck size={14} strokeWidth={2.4} className="anim-swap-in" />
                    <span className="sr-only">{t("已填", "Filled")}</span>
                  </span>
                ) : (
                  <span className="inline-flex items-center font-semibold text-hot" title={t("待填", "Required")}>
                    <span aria-hidden="true">*</span>
                    <span className="sr-only">{t("待填", "Required")}</span>
                  </span>
                );
                return (
                  <div key={variable.key}>
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      {variable.options?.length ? (
                        <span id={inputId} className="inline-flex items-center gap-1.5 text-ui-label-lg font-medium text-ink">
                          <span>{t(variable.label)}</span>
                          {statusMark}
                        </span>
                      ) : (
                        <label htmlFor={inputId} className="inline-flex items-center gap-1.5 text-ui-label-lg font-medium text-ink">
                          <span>{t(variable.label)}</span>
                          {statusMark}
                        </label>
                      )}
                      <code className="mono rounded-mark bg-bg-sunk px-1.5 py-0.5 text-ui-caption-sm text-ink-4">
                        {`{{${variable.key}}}`}
                      </code>
                    </div>

                    {variable.options?.length ? (
                      <div role="group" aria-labelledby={inputId} className="mt-2 flex flex-wrap gap-2">
                        {variable.options.map((opt) => {
                          const selected = current === opt.value || current === opt.label.zh || current === opt.label.en;
                          return (
                            <button
                              key={opt.value}
                              type="button"
                              aria-pressed={selected}
                              onClick={() => setVariable(variable.key, selected ? "" : opt.value)}
                              className={`inline-flex h-11 items-center rounded-full border px-3.5 text-ui-label font-medium press lg:h-8 touch:h-11 ${
                                selected
                                  ? "border-accent/45 bg-accent-soft text-accent"
                                  : "border-line-strong bg-surface text-ink-2 hover:border-ink-4 hover:text-ink"
                              }`}
                            >
                              {t(opt.label)}
                            </button>
                          );
                        })}
                      </div>
                    ) : variable.multiline ? (
                      <textarea
                        id={inputId}
                        rows={4}
                        value={current}
                        onChange={(e) => setVariable(variable.key, e.target.value)}
                        placeholder={t(variable.placeholder)}
                        className="mt-2 w-full rounded-control border border-line bg-bg-sunk/60 px-3.5 py-2.5 text-ui-body-sm leading-[1.7] text-ink outline-none placeholder:text-ink-4 hover:border-line-strong focus:border-accent focus:bg-surface focus:shadow-[0_0_0_3px_var(--accent-soft)]"
                      />
                    ) : (
                      <input
                        id={inputId}
                        type="text"
                        value={current}
                        onChange={(e) => setVariable(variable.key, e.target.value)}
                        placeholder={t(variable.placeholder)}
                        className="mt-2 h-11 w-full rounded-control border border-line bg-bg-sunk/60 px-3.5 text-ui-body-sm text-ink outline-none placeholder:text-ink-4 hover:border-line-strong focus:border-accent focus:bg-surface focus:shadow-[0_0_0_3px_var(--accent-soft)] lg:h-10 touch:h-11"
                      />
                    )}
                  </div>
                );
              })}
            </div>
          </section>

          <section aria-labelledby="preview-heading" className="card mt-6 overflow-hidden">
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-line-soft bg-surface-2 px-4 py-3.5 sm:px-5">
              <div className="flex min-w-0 flex-wrap items-center gap-2">
                <h2 id="preview-heading" className="text-ui-subheading-sm font-semibold text-ink">
                  {t("实时渲染预览", "Live preview")}
                </h2>
                <code className="mono rounded-mark border border-line-soft bg-surface px-2 py-0.5 text-ui-caption-sm text-ink-3">
                  {template.filename}
                </code>
                {rendered.missingCount > 0 && (
                  <Badge tone="amber">
                    {t(
                      `还有 ${rendered.missingCount} 个占位符未填`,
                      `${rendered.missingCount} ${rendered.missingCount === 1 ? "slot" : "slots"} unfilled`,
                    )}
                  </Badge>
                )}
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <PromptCopyButton
                  text={rendered.text}
                  disabled={!canCopy}
                  title={
                    canCopy
                      ? t("复制渲染后的完整内容", "Copy rendered prompt")
                      : t(
                          `请先填完剩余 ${rendered.missingCount} 个变量后再复制`,
                          `Fill the remaining ${rendered.missingCount} ${rendered.missingCount === 1 ? "slot" : "slots"} before copying`,
                        )
                  }
                  label={canCopy ? t("一键复制", "Copy prompt") : t("填完变量后复制", "Fill slots to copy")}
                  variant="primary"
                  size="sm"
                />
                <button type="button" onClick={handleDownload} className={buttonClass("secondary", "sm")}>
                  <IconDownload size={14} />
                  {t(`下载 ${template.filename}`, `Download ${template.filename}`)}
                </button>
              </div>
            </div>

            <pre className="mono whitespace-pre-wrap break-words bg-bg-sunk/60 px-4 py-4 text-ui-label leading-[1.8] text-ink-2 dark:bg-bg-muted/40 sm:px-5 sm:py-5">
              {rendered.segments.map((segment, index) => {
                if (segment.type === "missing") {
                  return (
                    <mark
                      key={index}
                      className="rounded-mark bg-amber-soft px-1 py-0.5 font-semibold text-amber-ink"
                    >
                      {segment.text}
                    </mark>
                  );
                }
                if (segment.type === "filled") {
                  return (
                    <mark
                      key={index}
                      className="rounded-mark bg-accent-soft px-1 py-0.5 text-ink"
                    >
                      {segment.text}
                    </mark>
                  );
                }
                return <span key={index}>{segment.text}</span>;
              })}
            </pre>
          </section>
        </div>
        <aside className="min-w-0 space-y-4">{aside}</aside>
      </div>
    </>
  );
}
