// Public routes declared by the prompts module (both English default and /zh Chinese edition).
import { defineModule } from "@aihot/contracts/modules";

export const promptsModule = defineModule({
  name: "prompts",
  en: true,
  pages: [
    { path: "prompts", file: "web/routes/index.tsx", id: "prompts-index", en: true },
    { path: "prompts/:slug", file: "web/routes/detail.tsx", id: "prompts-detail", en: true },
  ],
});
