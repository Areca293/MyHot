// Model per capability: the code default (the site's choice in site/models.ts, else `default`, the deployment's
// own model), an environment override, and an admin switch kept in settings (every switch is audited).
// Read at call time and cached for a minute, so a switch applies to the next call without a restart; a
// changed model only affects work done from then on (history is not re-judged).
import { READER_WORDING } from "@aihot/industry/wording";
import { DEFAULTS } from "@aihot/site/models";
import { sql } from "../db.ts";
import { serverModules } from "../modules.ts";
import { MODELS, type ModelSpec } from "../providers/llm.ts";
import { isFallbackOnlyRole, MANAGED_MODELS, managedDefault, managedFallback, managedFallbacks, managedFreeOnly, managedPurposeAllowed, managedRouting } from "../providers/model-config.ts";

export interface Capability {
  /** The step's name on the admin page, with an explanation in full-width brackets if it needs one; alerts use the name alone. */
  label: string;
  env: string;
  default: string;
  /** Receipt purposes this capability produces (for the admin statistics). */
  purposes: string[];
  /** The step needs a model that reads images. */
  vision?: boolean;
  /** The step has nothing to do on this site, so a service's outage does not stop it. */
  idle?: () => boolean;
}

export const CAPABILITIES = {
  prefilter: { label: "精选预筛（是否属于这个行业，宽召回）", env: "PREFILTER_MODEL", default: DEFAULTS.prefilter ?? "default", purposes: ["prefilter_article"] },
  score: { label: "精选评分（首票落入临界带时补第二票，按信源分级与类别的门槛）", env: "SCORE_MODEL", default: DEFAULTS.score ?? "default", purposes: ["score_article"] },
  understand: { label: "内容理解（入选和接近入选的标题、摘要、推荐理由，能看图时看首图）", env: "UNDERSTAND_MODEL", default: DEFAULTS.understand ?? "default", purposes: ["understand_article"] },
  summarize: { label: "标题摘要（其余文章的标题与摘要）", env: "SUMMARIZE_MODEL", default: DEFAULTS.summarize ?? "default", purposes: ["summarize_article", "structure_summarize_article"] },
  wording: { label: "改用词（标题、摘要、理由用了本站不用的词时，只改这些词）", env: "WORDING_MODEL", default: DEFAULTS.wording ?? "default", purposes: ["mend_wording"], idle: () => !READER_WORDING.length },
  structure: { label: "结构抽取（分类、标签、主体公司、事件事实，不写读者文字）", env: "STRUCTURE_MODEL", default: DEFAULTS.structure ?? "default", purposes: ["structure_article", "structure_summarize_article"] },
  // Legacy group_* purposes remain only for historical admin usage stats; active Fortytwo purposes live in fortytwo-policy.ts.
  group: { label: "事件归组（编辑灰区仲裁、讨论帖归属、精选新增价值判断）", env: "GROUP_MODEL", default: DEFAULTS.group ?? "default", purposes: ["group_gray", "signal_gray", "selection_value", "independent_echo", "group_article", "group_signal", "group_story", "group_card", "group_review", "group_story_review", "group_card_review"] },
  digest: { label: "事件综述", env: "DIGEST_MODEL", default: DEFAULTS.digest ?? "default", purposes: ["story_digest"] },
  // Dailies are computed by rule; report_lead and report_daily remain for their older receipts.
  report: { label: "周报月报的总述与主题（日报由规则算出，不用模型）", env: "REPORT_MODEL", default: DEFAULTS.report ?? "default", purposes: ["report_weekly", "report_monthly", "report_lead", "report_daily"] },
  translate: { label: "中文翻译（精选全文和引用帖）", env: "TRANSLATE_MODEL", default: DEFAULTS.translate ?? "default", purposes: ["translate_body", "translate_quoted"] },
  translateCopy: { label: "双语短文案翻译（标题、摘要、理由、事件和报告导读）", env: "TRANSLATE_COPY_MODEL", default: DEFAULTS.translateCopy ?? DEFAULTS.translate ?? "default", purposes: ["translate_copy_en", "translate_copy_zh"] },
  feedback: { label: "反馈筛选（过滤无内容的读者反馈）", env: "FEEDBACK_MODEL", default: DEFAULTS.feedback ?? "default", purposes: ["judge_feedback"] },
} satisfies Record<string, Capability>;

export type CapabilityKey = keyof typeof CAPABILITIES;

/** Article analysis steps whose unknown paid receipt stops an article until released (jobs/content.ts). */
const ANALYSIS_CAPABILITIES = ["prefilter", "score", "understand", "summarize", "wording", "structure"] as const satisfies readonly CapabilityKey[];
export const ANALYSIS_PURPOSES: ReadonlySet<string> = new Set(ANALYSIS_CAPABILITIES.flatMap((key) => CAPABILITIES[key].purposes));

/** Every step: the engine's, then the installed modules' (their defaults also from site/models.ts). */
export function capabilities(): Record<string, Capability> {
  const all: Record<string, Capability> = { ...CAPABILITIES };
  for (const m of serverModules()) for (const [key, step] of Object.entries(m.models ?? {})) all[key] = { ...step, default: DEFAULTS[key] ?? "default" };
  return all;
}

/** Names of the active steps currently routed to a service, using the same choices as model calls. */
export async function stepsOnService(service: string, models?: ReadonlySet<string>): Promise<string[]> {
  const current = await modelSources();
  const steps = Object.entries(capabilities())
    .filter(([key, c]) => {
      if (c.idle?.()) return false;
      const primary = current[key]!.model;
      const backup = fallbackModelFor(key, primary);
      return [primary, ...managedFallbacks(primary, backup)].some(key => {
        const model = key && MODELS[key];
        return model && capabilityAcceptsModel(c, model) && model.service === service && (!models || models.has(model.model));
      });
    })
    .map(([, c]) => c.label.split("（")[0]!);
  return [...new Set(steps)];
}

let cache: { at: number; switches: Record<string, string> } | null = null;

/** The name each admin switch holds, registered or not. */
async function switches(): Promise<Record<string, string>> {
  if (cache && Date.now() - cache.at < 60_000) return cache.switches;
  const rows = await sql<{ key: string; value: { model?: string } }[]>`SELECT key, value FROM settings WHERE key LIKE 'models.%'`;
  const map: Record<string, string> = {};
  for (const r of rows) if (r.value?.model) map[r.key.slice("models.".length)] = r.value.model;
  cache = { at: Date.now(), switches: map };
  return map;
}

export function invalidateModelCache() {
  cache = null;
}

/**
 * Persists or clears the admin model override for one capability in settings (`models.<capability>`).
 * Cache invalidation is process-local; other processes refresh on their 1-minute cache TTL.
 */
export async function setModelOverride(capability: string, model: string | null, actor: string): Promise<void> {
  const key = `models.${capability}`;
  if (model === null) await sql`DELETE FROM settings WHERE key = ${key}`;
  else {
    await sql`INSERT INTO settings (key, value, updated_by) VALUES (${key}, ${sql.json({ model })}, ${actor})
              ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_by = EXCLUDED.updated_by, updated_at = now()`;
  }
  invalidateModelCache();
}

/** Whether a registered model explicitly declares image input support. Unspecified means text-only. */
export function modelSupportsVision(model: string): boolean {
  return MODELS[model]?.vision === true;
}

/** Whether a step can use a registered model. A model that reads images writes text as well. */
export function capabilityAcceptsModel(capability: Capability, model: ModelSpec): boolean {
  return (!capability.vision || model.vision === true)
    && (!capability.purposes.length || capability.purposes.some(purpose => managedPurposeAllowed(model, purpose)));
}

function activeModel(role: string, capability: Capability): boolean {
  if (isFallbackOnlyRole(role)) return false;
  const managed = Object.hasOwn(MANAGED_MODELS, role);
  return Object.hasOwn(MODELS, role) && (managed ? managedRouting() : !managedFreeOnly())
    && capabilityAcceptsModel(capability, MODELS[role]!);
}

function modelChoice(key: string, c: Capability, held: Record<string, string>) {
  const admin = held[key];
  const env = process.env[c.env];
  // Existing deployments used the same explicit translation override for both kinds of copy.
  const inherited = key === "translateCopy" && !admin && !env;
  const pick = admin ?? (inherited ? held.translate : undefined);
  const configured = env ?? (inherited ? process.env[CAPABILITIES.translate.env] : undefined);
  if (pick && activeModel(pick, c)) return { model: pick, source: "admin" as const };
  const invalid = pick ?? (configured && !activeModel(configured, c) ? configured : undefined);
  const fallback = managedDefault(key, c.default, c.purposes);
  const model = activeModel(fallback, c) ? fallback : managedDefault(key, "default", c.purposes);
  return { ...(configured && activeModel(configured, c) ? { model: configured, source: "env" as const }
    : { model, source: "default" as const }), ...(invalid ? { invalid } : {}) };
}

/** The model a capability uses now: admin switch, else environment, else the code default. */
export async function modelFor(capability: CapabilityKey | (string & {})): Promise<string> {
  const c = capabilities()[capability];
  if (!c) throw new Error(`unknown model step: ${capability}`);
  return modelChoice(capability, c, await switches()).model;
}

/** Where the current choice comes from, for the admin page. */
export async function modelSources(): Promise<Record<string, { model: string; source: "admin" | "env" | "default"; invalid?: string }>> {
  const held = await switches();
  return Object.fromEntries(Object.entries(capabilities()).map(([key, c]) => [key, modelChoice(key, c, held)]));
}

export function fallbackModelFor(capability: string, primary: string): string | undefined {
  return managedFallback(primary, capabilities()[capability]?.purposes[0]) ?? Object.values(MODELS).find(model => model.fallbackFor?.[capability] === primary && model.service !== MODELS[primary]!.service)?.key;
}

/** Preserve an explicit primary choice and expose its first eligible fallback. */
export async function modelRoute(capability: CapabilityKey | (string & {})): Promise<{ model: string; fallbackModel?: string }> {
  const model = await modelFor(capability);
  return { model, fallbackModel: fallbackModelFor(capability, model) };
}
