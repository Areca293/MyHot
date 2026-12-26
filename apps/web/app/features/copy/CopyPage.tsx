import type { ReactNode } from "react";
import type { CopyDocument, RenderedCopy } from "../../lib/markdown";
import { ArticleLayout, RailSection } from "../../components/ui/Page";
import { PhoneBar } from "../../components/shell/PhoneBar";
import { Link } from "../../lib/link";
import { useT } from "../../lib/i18n";
import { jumpTo } from "../../lib/motion";

interface CopyPageProps {
  eyebrow?: ReactNode;
  footer?: ReactNode;
}

export function CopyPage({ doc, rendered, ...props }: CopyPageProps & { doc: CopyDocument; rendered: RenderedCopy }) {
  const t = useT();
  const keys = t(["版本", "生效日期", "运营主体", "联系方式", "备案号"], ["Version", "Effective date", "Operator", "Contact", "Registration"]);
  const facts = keys.filter((k) => doc.meta[k]).map((label) => ({ label, value: doc.meta[label] }));
  return (
    <CopyPageLayout {...props} title={doc.title} intro={doc.intro} facts={facts} outline={rendered.outline}>
      <div className="prose prose-compact" dangerouslySetInnerHTML={{ __html: rendered.html }} />
    </CopyPageLayout>
  );
}

interface CopyPageLayoutProps extends CopyPageProps {
  title: string;
  intro: ReactNode;
  facts: Array<{ label: string; value: ReactNode }>;
  outline: RenderedCopy["outline"];
  children: ReactNode;
}

/**
 * Legal and policy pages, read like articles: the document on the page in one column, its facts in the
 * left rail and its outline in the right (phones and narrow desktops get the facts above the text and no
 * outline).
 */
export function CopyPageLayout({ title, intro, facts, outline, eyebrow, footer, children }: CopyPageLayoutProps) {
  const t = useT();
  const info = facts.length > 0 && (
    <RailSection title={t("文档信息", "Document info")}>
      <dl className="space-y-2 text-ui-caption-lg">
        {facts.map(({ label, value }) => (
          <div key={label}>
            <dt className="text-ink-4">{label}</dt>
            <dd className="mt-0.5 text-ink-2">{value}</dd>
          </div>
        ))}
      </dl>
    </RailSection>
  );
  const contents = outline.length > 2 && (
    <RailSection title={t("目录", "Contents")}>
      <nav aria-label={t("目录", "Contents")}>
        <ol className="-ml-px space-y-0.5 border-l border-line">
          {outline.map((o) => (
            <li key={o.id}>
              <a href={`#${o.id}`} onClick={(e) => jumpTo(e, o.id)} className="-ml-px block border-l border-transparent py-1 pl-3 text-ui-caption-lg leading-snug text-ink-3 transition-colors hover:border-accent hover:text-ink">
                {o.text}
              </a>
            </li>
          ))}
        </ol>
      </nav>
    </RailSection>
  );
  return (
    <>
    <PhoneBar back={{ to: "/more", label: t("我的", "More") }} title={title} />
    <ArticleLayout
      left={info}
      right={
        <>
          <div className="space-y-8 2xl:hidden">{info}</div>
          {contents}
        </>
      }
    >
      <article className="pb-14 pt-3 lg:pt-2">
        {eyebrow && <div className="mb-2.5 text-ui-caption font-semibold text-accent">{eyebrow}</div>}
        <h1 data-page-title="" className="text-ui-title-2 font-bold leading-[1.35] text-ink lg:text-ui-title-6 xl:text-ui-display-2 xl:leading-[1.3]">{title}</h1>
        {intro && <p className="mt-4 text-ui-body leading-[1.8] text-ink-3 xl:text-ui-body-lg">{intro}</p>}
        {facts.length > 0 && (
          <dl className="mt-5 grid grid-cols-1 border-y border-line text-ui-caption-lg sm:grid-cols-2 side:hidden">
            {facts.map(({ label, value }) => (
              <div key={label} className="flex gap-4 border-b border-line-soft py-2.5 last:border-b-0 sm:[&:nth-last-child(-n+2)]:border-b-0">
                <dt className="w-16 shrink-0 text-ink-4">{label}</dt>
                <dd className="min-w-0 text-ink-2">{value}</dd>
              </div>
            ))}
          </dl>
        )}
        <div className="mt-6 lg:mt-8">{children}</div>
        {footer && <div className="mt-12 border-t border-line pt-5 text-ui-caption-lg text-ink-3">{footer}</div>}
      </article>
    </ArticleLayout>
    </>
  );
}

export function LegalFooterLinks({ links, note }: { links: Array<{ to: string; label: string; id?: string }>; note?: string }) {
  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
      {links.map((l) => (
        <Link key={l.to} id={l.id} to={l.to} className="text-accent hover:underline">{l.label}</Link>
      ))}
      {note && <span className="text-ink-4">{note}</span>}
    </div>
  );
}
