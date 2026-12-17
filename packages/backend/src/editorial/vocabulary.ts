// Tag normalization and company identity over the industry pack's vocabulary (industry/taxonomy.ts),
// which the topics (industry/topics.json) are built on.
import { CATEGORIES, CATEGORY_TAGS, DOMAINS, ENTITIES, ENTITY_TAGS, PRIMARY_CATEGORY_TAGS, RELEASE, TAG_SYNONYMS, TOPIC_TAGS } from "@aihot/industry/taxonomy";

export { CATEGORY_TAGS, ENTITIES, ENTITY_TAGS, ITEM_TYPES, TOPIC_TAGS } from "@aihot/industry/taxonomy";

const ALLOWED_TAGS = new Map<string, string>([...CATEGORY_TAGS, ...TOPIC_TAGS, ...ENTITY_TAGS].map((tag) => [tag.toLowerCase(), tag]));
for (const { tag, label, en } of DOMAINS) {
  for (const alias of [tag, label, en]) ALLOWED_TAGS.set(alias.toLowerCase(), tag);
}

/**
 * Known tags only, synonyms mapped, duplicates dropped, at most six; the category tag goes first, and a
 * list without one gets the pack's last category tag (其他).
 */
export function normalizeTags(v: unknown, categoryKey: string | null = null): string[] {
  const raw = Array.isArray(v) ? v : typeof v === "string" ? v.split(/[,，]/g) : [];
  const tags: string[] = [];
  for (const x of raw) {
    const t = String(x ?? "").normalize("NFKC").trim().replace(/^#/, "").toLowerCase();
    const synonym = Object.hasOwn(TAG_SYNONYMS, t) ? TAG_SYNONYMS[t]! : t;
    const tag = ALLOWED_TAGS.get(synonym.toLowerCase());
    if (tag && !tags.includes(tag)) tags.push(tag);
  }
  const isCategory = (t: string) => (CATEGORY_TAGS as readonly string[]).includes(t);
  const prescribed = categoryKey && Object.hasOwn(PRIMARY_CATEGORY_TAGS, categoryKey) ? PRIMARY_CATEGORY_TAGS[categoryKey] : null;
  const category = prescribed ?? tags.find(isCategory) ?? CATEGORY_TAGS[CATEGORY_TAGS.length - 1]!;
  const rest = tags.filter(t => t !== category && (!prescribed || !isCategory(t)));
  return [category, ...rest.filter((tag) => tag.startsWith("domain:")), ...rest.filter((tag) => !tag.startsWith("domain:"))].slice(0, 6);
}

/** The category boundaries the structure step reads, one line per category. */
export const CATEGORY_GUIDE = CATEGORIES.map((c) => `- ${c.key}（${c.label}）：${c.guide}`).join("\n");
export const DOMAIN_GUIDE = DOMAINS.map(({ tag, label }) => `${tag}（${label}）`).join("、");

/** The industry's headline launch (RELEASE): narrower than its category, which also holds prices and benchmarks. */
export const isRelease = (category: string | null, tags: readonly string[]) => RELEASE !== null && category === RELEASE.category && tags.includes(RELEASE.tag);

/** Every name the vocabulary knows a company by. */
export const entityNames = (e: (typeof ENTITIES)[string]) => [e.name, ...e.aliases, ...(e.orgNames ?? []), ...(e.otherNames ?? [])];

const key = (value: string) => value.normalize("NFKC").trim().toLowerCase().replace(/\s+/g, "");
/** Exact entity/alias only: mentions embedded in a sentence are not ownership. */
export function entityIdentity(value: string | null | undefined): string | null {
  if (!value?.trim()) return null;
  const normalized = key(value);
  const matches = Object.entries(ENTITIES).filter(([id, entity]) => [id, ...entityNames(entity)].some((alias) => key(alias) === normalized));
  return matches.length > 1 ? null : matches[0]?.[0] ?? null;
}
