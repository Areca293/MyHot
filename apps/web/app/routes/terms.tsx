import { POLICY, SITE } from "@aihot/site";
import { ENGLISH } from "@aihot/contracts/english";
import chinese from "@aihot/site/pages/terms.md?raw";
import english from "@aihot/site/pages/terms.en.md?raw";
import type { Route } from "./+types/terms";
import { edgeTtl } from "../lib/api.server";
import { pageMeta } from "../lib/seo";
import { prepareCopy } from "../lib/site-copy";
import { CopyPage, LegalFooterLinks } from "../features/copy/CopyPage";
import { licenses } from "../components/shell/nav";
import type { Screen } from "../components/shell/screens";
import { localeOf, translator, useLocale, useT } from "../lib/i18n";
import { webModules } from "../site-modules";

export const handle: Screen = { tab: "me" };
const TERMS = { zh: prepareCopy(chinese), en: prepareCopy(english) };

export function headers() {
  return edgeTtl(86_400);
}

export function meta({ location }: Route.MetaArgs) {
  const locale = localeOf(location.pathname);
  const t = translator(locale);
  return pageMeta({
    locale, title: TERMS[locale].doc.title, path: "/terms", image: "/og/pages/terms.png",
    description: t(POLICY.terms.description, "Terms for using the website, RSS, public API and MCP."),
  });
}

export default function TermsPage() {
  const locale = useLocale();
  const t = useT();
  const copy = TERMS[locale];
  return (
    <CopyPage
      {...copy}
      eyebrow={SITE.name}
      footer={
        <LegalFooterLinks
          links={[
            { to: "/privacy", label: t("隐私说明", ENGLISH?.policyLinks.privacy ?? "Privacy") },
            { to: licenses.to, label: t(licenses.label) },
            { to: "/agent", label: t("Agent 接入页", "For Agents") },
            ...(locale === "zh" ? webModules().flatMap((m) => m.termsLinks ?? []) : []),
          ]}
          note={t(`${POLICY.terms.name} ${copy.doc.meta["版本"] ?? ""} · ${copy.doc.meta["生效日期"] ?? ""}`, "") || undefined}
        />
      }
    />
  );
}
