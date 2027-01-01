// The back office's shell for the modules' admin pages (ModulePage.admin) on sites without the engine
// admin (ADMIN === null): its own sidebar, listing those pages by their nav names, with shared locale
// switching and toast notifications. Only the admins a site module names get past its loader; everyone
// else gets the site's 404.
import { data, Outlet, useNavigation } from "react-router";
import { SITE } from "@aihot/site";
import { LogoMark, Wordmark } from "@aihot/site/brand/Logo.tsx";
import { MODULES } from "@aihot/site/modules";
import { NavigationProgress } from "../../components/shell/Chrome";
import { AdminLanguageSwitch, AdminLocaleProvider, adminLocaleFrom, useAdminLocale, useAdminT } from "../../features/admin/locale";
import { Toaster } from "../../features/admin/toast";
import { adminPageAccess, GRAY_HEADERS } from "../../lib/admin.server";
import type { Locale } from "../../lib/i18n";
import { Link, NavLink } from "../../lib/link";

/** The sidebar: every admin page without parameters in its address, in the order the site lists its modules. */
const NAV = MODULES.flatMap((m) => (m.pages ?? []).flatMap((p) => ("layout" in p || !p.admin || p.path.includes(":") ? [] : [{ to: `/admin/${p.path}`, nav: p.nav ?? p.path }])));

// Plain types, not the generated ones: a site with the engine admin (or without module admin pages) omits this route.
export async function loader({ request }: { request: Request }) {
  const access = await adminPageAccess(request);
  return data({ ...access, adminLocale: adminLocaleFrom(request) }, { headers: GRAY_HEADERS });
}

export const headers = () => ({ ...GRAY_HEADERS, "X-Robots-Tag": "noindex, nofollow" });

export const meta = () => [{ title: `${SITE.name} Admin` }, { name: "robots", content: "noindex, nofollow" }];

export default function ModuleAdminLayout({ loaderData }: { loaderData: { name: string; adminLocale: Locale } }) {
  return (
    <AdminLocaleProvider initialLocale={loaderData.adminLocale}>
      <ModuleAdminShell name={loaderData.name} />
    </AdminLocaleProvider>
  );
}

function ModuleAdminShell({ name }: { name: string }) {
  const t = useAdminT();
  const locale = useAdminLocale();
  const navigation = useNavigation();
  const back = t(`回到 ${SITE.name}`, `Back to ${SITE.name}`);
  return (
    <div lang={locale === "zh" ? "zh-CN" : "en"} className="flex min-h-dvh bg-bg">
      <NavigationProgress active={navigation.state === "loading"} />
      <aside className="sticky top-0 hidden h-dvh w-[216px] shrink-0 flex-col border-r border-line bg-bg-sunk/50 px-3 py-4 lg:flex">
        <a href="/" className="mb-5 flex items-center gap-2 px-2">
          <Wordmark size={22} />
          <span className="rounded-mark bg-accent/10 px-1.5 text-ui-caption-sm font-medium text-accent">{t("后台", "Admin")}</span>
        </a>
        <nav className="scrollbar-thin flex-1 space-y-0.5 overflow-y-auto">
          {NAV.map((i) => (
            <NavLink key={i.to} to={i.to}
              className={({ isActive }) => `block rounded-control px-3 py-[7px] text-ui-label-lg transition-colors ${isActive ? "bg-surface font-medium text-ink shadow-sm ring-1 ring-line" : "text-ink-3 hover:text-ink"}`}>
              {t(i.nav)}
            </NavLink>
          ))}
        </nav>
        <div className="mt-3 border-t border-line px-2 pt-3 text-ui-caption-lg">
          <div className="truncate text-ink-3">{name}</div>
          <AdminLanguageSwitch className="mt-2" />
          <Link to="/" className="mt-1.5 inline-block text-ink-4 transition-colors hover:text-ink-2">{back}</Link>
        </div>
      </aside>
      <div className="flex min-w-0 flex-1 flex-col">
        <div className="sticky top-0 z-40 border-b border-line bg-bg/85 backdrop-blur lg:hidden">
          <div className="flex flex-wrap items-center gap-2 px-4 py-2.5">
            <LogoMark className="size-5 shrink-0" />
            <span className="text-ui-body-sm font-semibold text-ink">{t("后台", "Admin")}</span>
            <AdminLanguageSwitch className="ml-auto" />
            <Link to="/" className="inline-flex min-h-9 items-center px-2 text-ui-caption-lg text-ink-3 hover:text-ink">{back}</Link>
          </div>
          {NAV.length > 1 && (
            <nav className="flex flex-wrap gap-1 px-3 pb-2">
              {NAV.map((i) => (
                <NavLink key={i.to} to={i.to}
                  className={({ isActive }) => `rounded-full px-2.5 py-1 text-ui-caption-lg leading-tight ${isActive ? "bg-ink text-bg" : "text-ink-3 hover:text-ink"}`}>
                  {t(i.nav)}
                </NavLink>
              ))}
            </nav>
          )}
        </div>
        <main className="min-w-0 flex-1">
          <Outlet />
        </main>
      </div>
      <Toaster />
    </div>
  );
}
