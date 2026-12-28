// Browser-local saved prompt slugs persisted through the shared createLocalStore primitive.
import { createLocalStore } from "@aihot/web/lib/local-state";
import { PROMPT_SLUG_SET } from "../catalog.ts";

const SAVED_PROMPTS_KEY = "myhot-saved-prompts-v1";
const EMPTY_SLUGS: string[] = [];

function parseSavedSlugs(raw: unknown): string[] {
  if (!Array.isArray(raw)) return EMPTY_SLUGS;
  const seen = new Set<string>();
  const valid: string[] = [];
  for (const item of raw) {
    if (typeof item === "string" && PROMPT_SLUG_SET.has(item) && !seen.has(item)) {
      seen.add(item);
      valid.push(item);
    }
  }
  return valid;
}

const savedPromptsStore = createLocalStore<string[]>(SAVED_PROMPTS_KEY, parseSavedSlugs, EMPTY_SLUGS);

export function useSavedPromptSlugs(): string[] {
  return savedPromptsStore.use();
}

export function useIsPromptSaved(slug: string): boolean {
  return savedPromptsStore.use().includes(slug);
}

/** Toggle a prompt slug in browser-local saved list; returns the new saved state. */
export function toggleSavedPrompt(slug: string): boolean {
  if (!PROMPT_SLUG_SET.has(slug)) return false;
  const current = savedPromptsStore.fresh();
  const exists = current.includes(slug);
  const next = exists ? current.filter((item) => item !== slug) : [slug, ...current];
  savedPromptsStore.save(next);
  return !exists;
}

export function clearSavedPrompts(): void {
  savedPromptsStore.save([]);
}
