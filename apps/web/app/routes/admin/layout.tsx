import { AdminLanguageSwitch, AdminLocaleProvider, adminLocaleFrom, useAdminLocale, useAdminT } from "../../features/admin/locale";
import type { Translate } from "../../lib/i18n";
import { Suspense } from "react";
import { ADMIN, SITE } from "@aihot/site";
import { MODULES } from "@aihot/site/modules";
import { Await, data, Outlet, useLocation, useNavigation, type ShouldRevalidateFunction } from "react-router";
import type { Route } from "./+types/layout";
import { LogoMark, Wordmark } from "@aihot/site/brand/Logo.tsx";
import { NavigationProgress } from "../../components/shell/Chrome";
import type { AdminMe, AdminNavCounts } from "@aihot/contracts/admin";
import type { AdminNavBadgeTone, AdminNavGroup } from "@aihot/contracts/modules";
import { Toaster } from "../../features/admin/toast";
import { adminGet } from "../../lib/admin.server";
import { NavLink } from "../../lib/link";

type EngineNavCountKey = "feedback" | "sources" | "runs";

interface AdminNavEntry {
  to: string;
  label: string;
  /** The badge: one of the engine navigation counts or a module count key in AdminNavCounts.modules. */
  count?: EngineNavCountKey;
  moduleCount?: string;
  tone?: AdminNavBadgeTone;
}

const MODULE_ADMIN_NAV = MODULES.flatMap((m) =>
  (m.pages ?? []).flatMap((p) =>
    "layout" in p || !p.admin || p.path.includes(":")
      ? []
      : [{
          to: `/admin/${p.path}`,
          nav: p.nav ?? p.path,
          group: (p.navGroup ?? "content") as AdminNavGroup,
          moduleCount: p.navCountKey,
          tone: (p.navCountTone ?? "accent") as AdminNavBadgeTone,
        }],
  ),
);

const moduleNavItems = (group: AdminNavGroup, t: Translate): AdminNavEntry[] =>
  MODULE_ADMIN_NAV.filter((p) => p.group === group).map((p) => ({
    to: p.to,
    label: t(p.nav),
    moduleCount: p.moduleCount,
    tone: p.tone,
  }));

export async function loader({ request }: Route.LoaderArgs) {
  // A site without admin pages (null ADMIN settings) has no admin API behind them either.
  if (!ADMIN) throw data({ message: "not_found" }, { status: 404 });
  const counts = adminGet<AdminNavCounts>(request, "/api/admin/nav-counts").catch((): AdminNavCounts => ({}));
  const me = await adminGet<AdminMe>(request, "/api/admin/me");
  // Reset the badge boundaries so a navigation transition never keeps the old page waiting on them.
  return { me, counts, countsKey: crypto.randomUUID(), adminLocale: adminLocaleFrom(request) };
}

// Verify identity and update badges on every navigation/command; badges do not hold up the page.
export const shouldRevalidate: ShouldRevalidateFunction = () => true;

export const meta: Route.MetaFunction = () => [{ title: `${SITE.name} Admin` }, { name: "robots", content: "noindex, nofollow" }];

export const headers: Route.HeadersFunction = () => ({ "Cache-Control": "no-store", "X-Robots-Tag": "noindex, nofollow", "X-Accel-Buffering": "no" });

const nav = (t: Translate): Array<{ group: string; items: AdminNavEntry[] }> => [
  {
    group: t("内容", "Content"),
    items: [
      { to: "/admin/content", label: t("内容诊断", "Content diagnostics") },
      { to: "/admin/sources", label: t("信源", "Sources"), count: "sources", tone: "bad" },
      { to: "/admin/feedback", label: t("反馈", "Feedback"), count: "feedback", tone: "accent" },
      ...moduleNavItems("content", t),
    ],
  },
  {
    group: t("系统", "System"),
    items: [
      { to: "/admin/runs", label: t("运行", "Runs"), count: "runs", tone: "bad" },
      { to: "/admin/models", label: t("模型与用量", "Models and usage") },
      { to: "/admin/settings", label: t("设置", "Settings") },
      { to: "/admin/audit", label: t("审计记录", "Audit log") },
      ...moduleNavItems("system", t),
    ],
  },
];

type Counts = Pick<Route.ComponentProps["loaderData"], "counts" | "countsKey">;

function NavCount({
  counts,
  countsKey,
  name,
  moduleName,
  className,
}: Counts & { name: EngineNavCountKey | undefined; moduleName?: string; className: string }) {
  if (!name && !moduleName) return null;
  return (
    <Suspense key={countsKey} fallback={null}>
      <Await resolve={counts} errorElement={null}>
        {(resolved: AdminNavCounts) => {
          const value = name ? resolved[name] : moduleName ? resolved.modules?.[moduleName] : undefined;
          return value ? <span className={className}>{value}</span> : null;
        }}
      </Await>
    </Suspense>
  );
}

function NavItem({ to, label, count, moduleCount, counts, countsKey, tone }: AdminNavEntry & Counts) {
  return (
    <NavLink
      to={to}
      className={({ isActive }) =>
        `flex items-center justify-between rounded-control px-3 py-[7px] text-ui-label-lg transition-colors ${isActive ? "bg-surface font-medium text-ink shadow-sm ring-1 ring-line" : "text-ink-3 hover:text-ink"}`
      }
    >
      <span>{label}</span>
      <NavCount counts={counts} countsKey={countsKey} name={count} moduleName={moduleCount} className={`num min-w-5 rounded-full px-1.5 text-center text-ui-caption-sm font-semibold leading-5 ${tone === "bad" ? "bg-hot text-white" : "bg-accent-soft text-accent"}`} />
    </NavLink>
  );
}

export default function AdminLayout({ loaderData }: Route.ComponentProps) {
  return <AdminLocaleProvider initialLocale={loaderData.adminLocale}><AdminShell loaderData={loaderData} /></AdminLocaleProvider>;
}

function AdminShell({ loaderData }: Pick<Route.ComponentProps, "loaderData">) {
  const t = useAdminT();
  const locale = useAdminLocale();
  const { me, counts, countsKey } = loaderData;
  const navigation = useNavigation();
  const location = useLocation();
  const groups = nav(t);
  const flat = groups.flatMap((g) => g.items);
  return (
    <div lang={locale === "zh" ? "zh-CN" : "en"} className="flex min-h-dvh bg-bg">
      <NavigationProgress active={navigation.state === "loading"} />
      <aside className="sticky top-0 hidden h-dvh w-[216px] shrink-0 flex-col border-r border-line bg-bg-sunk/50 px-3 py-4 lg:flex">
        <a href="/" className="mb-5 flex items-center gap-2 px-2">
          <Wordmark size={22} />
          <span className="rounded-mark bg-accent/10 px-1.5 text-ui-caption-sm font-medium text-accent">{t("后台", "Admin")}</span>
        </a>
        <nav className="scrollbar-thin flex-1 space-y-4 overflow-y-auto">
          {groups.map((g) => (
            <div key={g.group}>
              <div className="mb-1 px-3 text-ui-caption-md font-medium tracking-wide text-ink-4">{g.group}</div>
              <div className="space-y-0.5">
                {g.items.map((i) => (
                  <NavItem key={i.to} {...i} counts={counts} countsKey={countsKey} />
                ))}
              </div>
            </div>
          ))}
        </nav>
        <div className="mt-3 border-t border-line px-2 pt-3 text-ui-caption-lg text-ink-3">
          <div className="flex items-center justify-between gap-2">
            <span className="truncate">{me.name}</span>
            {me.dev && <span className="rounded-mark bg-amber/15 px-1.5 text-ui-caption-sm font-medium text-amber">{t("开发", "Dev")}</span>}
          </div>
          <AdminLanguageSwitch className="mt-2" />
          <form method="post" action="/api/auth/logout" className="mt-1.5">
            <button type="submit" className="text-ink-4 hover:text-ink-2">{t("退出登录", "Sign out")}</button>
          </form>
        </div>
      </aside>
      <div className="flex min-w-0 flex-1 flex-col">
        <div className="sticky top-0 z-40 border-b border-line bg-bg/85 backdrop-blur lg:hidden">
          <div className="flex flex-wrap items-center gap-2 px-4 pt-3">
            <LogoMark className="size-5 shrink-0" />
            <span className="text-ui-body-sm font-semibold text-ink">{t("后台", "Admin")}</span>
            {me.dev && <span className="rounded-mark bg-amber/15 px-1.5 text-ui-caption-sm font-medium text-amber">{t("开发", "Dev")}</span>}
            <AdminLanguageSwitch className="ml-auto" />
          </div>
          <nav className="flex flex-wrap gap-1 px-3 py-2">
            {flat.map((i) => {
              const active = location.pathname === i.to || location.pathname.startsWith(`${i.to}/`);
              return (
                <NavLink key={i.to} to={i.to} className={`rounded-full px-2.5 py-1 text-ui-caption-lg leading-tight ${active ? "bg-ink text-bg" : "text-ink-3 hover:text-ink"}`}>
                  {i.label}
                  <NavCount counts={counts} countsKey={countsKey} name={i.count} moduleName={i.moduleCount} className="num ml-1 text-ui-caption-sm opacity-70" />
                </NavLink>
              );
            })}
          </nav>
        </div>
        <main className="min-w-0 flex-1">
          <Outlet />
        </main>
      </div>
      <Toaster />
    </div>
  );
}
