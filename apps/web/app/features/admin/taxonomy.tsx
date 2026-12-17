import { displayTagIn, domainTags, sourceTagLabel } from "@aihot/contracts/taxonomy";
import { DOMAINS, SOURCE_TAGS } from "@aihot/industry/taxonomy";
import { useAdminLocale, useAdminT } from "./locale";
import { Badge } from "./ui";

export const parseTags = (value: string) => value.split(/[,，]/).map((tag) => tag.trim()).filter(Boolean);

export function DomainOptions() {
  const locale = useAdminLocale();
  const t = useAdminT();
  return <>
    <option value="">{t("全部领域", "All domains")}</option>
    <option value="pending">{t("领域待识别", "Domain pending")}</option>
    {DOMAINS.map(({ tag, label, en }) => <option key={tag} value={tag}>{locale === "en" ? en : label}</option>)}
  </>;
}

export function DomainBadges({ tags, source = false }: { tags: string[]; source?: boolean }) {
  const locale = useAdminLocale();
  const t = useAdminT();
  const domains = domainTags(tags);
  return <>
    {domains.length ? domains.map(tag => <Badge key={tag}>{displayTagIn(tag, locale)}</Badge>) : <Badge>{t("领域待识别", "Domain pending")}</Badge>}
    {source && SOURCE_TAGS.filter(({ tag }) => tags.includes(tag)).map(({ tag }) => <Badge tone="info" key={tag}>{sourceTagLabel(tag, locale)}</Badge>)}
  </>;
}

export function TaxonomyChoices({ tags, onChange, source = false }: { tags: string[]; onChange: (value: string) => void; source?: boolean }) {
  const locale = useAdminLocale();
  const t = useAdminT();
  return (
    <fieldset className="min-w-0 space-y-2 sm:col-span-2">
      <legend className="text-ui-label-lg font-medium text-ink">{source ? t("领域与发布渠道", "Domains & release channels") : t("领域标签", "Domain tags")}</legend>
      <div className="flex flex-wrap gap-x-4 gap-y-2 text-ui-label text-ink-2">
        {[...DOMAINS, ...(source ? SOURCE_TAGS : [])].map(({ tag, label, en }) => (
          <label key={tag} className="inline-flex max-w-full items-center gap-1.5">
            <input type="checkbox" className="size-4 shrink-0 accent-[var(--accent)]" checked={tags.includes(tag)}
              onChange={(e) => onChange((e.target.checked ? [...tags, tag] : tags.filter(value => value !== tag)).join(", "))} />
            <span>{locale === "en" ? en : label}</span>
          </label>
        ))}
      </div>
    </fieldset>
  );
}
