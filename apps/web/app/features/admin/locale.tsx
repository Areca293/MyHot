import { createContext, useContext, useState, type ReactNode } from "react";
import { translator, zh, type Locale } from "../../lib/i18n";

const COOKIE = "myhot_admin_locale";
const AdminLocale = createContext<{ locale: Locale; setLocale: (locale: Locale) => void }>({ locale: "en", setLocale: () => {} });

export function adminLocaleFrom(request: Request): Locale {
  return request.headers.get("cookie")?.split(";").some(part => part.trim() === `${COOKIE}=zh`) ? "zh" : "en";
}

export function AdminLocaleProvider({ initialLocale, children }: { initialLocale: Locale; children: ReactNode }) {
  const [locale, setLocale] = useState(initialLocale);
  const select = (value: Locale) => {
    document.cookie = `${COOKIE}=${value}; Path=/admin; Max-Age=31536000; SameSite=Lax${location.protocol === "https:" ? "; Secure" : ""}`;
    setLocale(value);
  };
  return <AdminLocale.Provider value={{ locale, setLocale: select }}>{children}</AdminLocale.Provider>;
}

export function useAdminLocale() {
  return useContext(AdminLocale).locale;
}

export function useAdminT() {
  return translator(useAdminLocale());
}

export function AdminLanguageSwitch({ className = "" }: { className?: string }) {
  const { locale, setLocale } = useContext(AdminLocale);
  const t = translator(locale);
  const options = [{ key: "en", label: "EN", lang: "en" }, { key: "zh", label: zh("中文"), lang: "zh-CN" }] as const;
  return (
    <div role="group" aria-label={t("后台语言", "Admin language")} className={`inline-flex rounded-full border border-line bg-bg-sunk p-0.5 ${className}`}>
      {options.map(option => (
        <button key={option.key} type="button" lang={option.lang} aria-pressed={option.key === locale} onClick={() => setLocale(option.key)}
          className={`min-h-7 min-w-9 rounded-full px-2 text-ui-caption-md font-medium focus-visible:outline focus-visible:outline-accent ${option.key === locale ? "bg-surface text-ink shadow-sm" : "text-ink-3 hover:text-ink"}`}>
          {option.label}
        </button>
      ))}
    </div>
  );
}
