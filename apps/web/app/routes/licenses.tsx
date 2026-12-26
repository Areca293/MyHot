import { Fragment } from "react";
import { POLICY, SITE } from "@aihot/site";
import { ENGLISH } from "@aihot/contracts/english";
import { downloadLabel, intro, licenseUrl, maintainer, notices } from "@aihot/site/pages/licenses.ts";
import type { Route } from "./+types/licenses";
import { edgeTtl } from "../lib/api.server";
import { pageMeta } from "../lib/seo";
import { CopyPageLayout, LegalFooterLinks } from "../features/copy/CopyPage";
import { licenses } from "../components/shell/nav";
import type { Screen } from "../components/shell/screens";
import { localeOf, translator, useT } from "../lib/i18n";

export const handle: Screen = { tab: "me" };

export function headers() {
  return edgeTtl(86_400);
}

export function meta({ location }: Route.MetaArgs) {
  const locale = localeOf(location.pathname);
  const t = translator(locale);
  return pageMeta({
    locale, title: t(licenses.label), path: licenses.to, image: "/og/pages/about.png",
    description: t(intro),
  });
}

export default function LicensesPage() {
  const t = useT();
  const sections = notices.map(({ id, title, text }) => ({ id, text: t(title), body: text }));
  return (
    <CopyPageLayout
      eyebrow={SITE.name}
      title={t(licenses.label)}
      intro={
        <>
          {t(intro)}
          <a href={licenseUrl} download="LICENSE.txt" className="mt-2 block w-fit text-balance text-accent hover:underline">{t(downloadLabel)}</a>
        </>
      }
      facts={[
        { label: t("维护者", "Maintainer"), value: <a href={maintainer.url} className="text-accent hover:underline">{maintainer.name}</a> },
        { label: t("代码许可", "License"), value: "MIT" },
      ]}
      outline={sections}
      footer={
        <LegalFooterLinks
          links={[
            { to: "/terms", label: t(POLICY.terms.name, ENGLISH?.policyLinks.terms ?? "Terms of Use") },
            { to: "/privacy", label: t("隐私说明", ENGLISH?.policyLinks.privacy ?? "Privacy") },
            { to: "/about", label: t(`关于 ${SITE.name}`, `About ${SITE.name}`) },
            { to: "/feedback", label: t("反馈页", "Feedback") },
          ]}
        />
      }
    >
      <div className="prose prose-compact">
        {sections.map(({ id, text, body }) => (
          <Fragment key={id}>
            <h2 id={id}>{text}</h2>
            <pre lang="en" className="whitespace-pre-wrap">{body}</pre>
          </Fragment>
        ))}
      </div>
    </CopyPageLayout>
  );
}
