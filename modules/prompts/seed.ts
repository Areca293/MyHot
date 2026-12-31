// Standalone idempotent seed script for modules/prompts: node modules/prompts/seed.ts
import { closeDb } from "@aihot/backend/db";
import { seedPromptTemplates } from "./backend/store.ts";

if (import.meta.main) {
  try {
    const result = await seedPromptTemplates({ actor: "script:prompts-seed" });
    console.log(`prompts seed complete: inserted=${result.inserted}, skipped=${result.skipped}`);
  } finally {
    await closeDb();
  }
}
