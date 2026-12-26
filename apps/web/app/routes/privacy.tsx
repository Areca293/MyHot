import { POLICY, SITE } from "@aihot/site";
import { ENGLISH } from "@aihot/contracts/english";
import chinese from "@aihot/site/pages/privacy.md?raw";
import english from "@aihot/site/pages/privacy.en.md?raw";
import type { Route } from "./+types/privacy";
import { edgeTtl } from "../lib/api.server";
import { pageMeta } from "../lib/seo";
import { prepareCopy } from "../lib/site-copy";
import { CopyPage, LegalFooterLinks } from "../features/copy/CopyPage";
import { licenses } from "../components/shell/nav";
import type { Screen } from "../components/shell/screens";
import { localeOf, translator, useLocale, useT } from "../lib/i18n";

export const handle: Screen = { tab: "me" };
const PRIVACY = { zh: prepareCopy(chinese), en: prepareCopy(english) };

export function headers() {
  return edgeTtl(86_400);
}

export function meta({ location }: Route.MetaArgs) {
  const locale = localeOf(location.pathname);
  const t = translator(locale);
  return pageMeta({
    locale, title: PRIVACY[locale].doc.title, path: "/privacy", image: "/og/pages/privacy.png",
    description: t(POLICY.privacy.description, "How MyHOT handles browser data, feedback and access logs."),
  });
}

export default function PrivacyPage() {
  const locale = useLocale();
  const t = useT();
  const copy = PRIVACY[locale];
  return (
    <CopyPage
      {...copy}
      eyebrow={SITE.name}
      footer={<LegalFooterLinks
        links={[
          { to: "/terms", label: t(POLICY.terms.name, ENGLISH?.policyLinks.terms ?? "Terms of Use") },
          { to: licenses.to, label: t(licenses.label) },
          { to: "/feedback", label: t("反馈页", "Feedback") },
        ]}
        note={t(`隐私说明 ${copy.doc.meta["版本"] ?? ""} · ${copy.doc.meta["生效日期"] ?? ""}`, "") || undefined}
      />}
    />
  );
}
