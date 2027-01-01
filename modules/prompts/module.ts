// Public and admin routes declared by the prompts module.
import { L } from "@aihot/contracts/i18n";
import { defineModule } from "@aihot/contracts/modules";

export const promptsModule = defineModule({
  name: "prompts",
  en: true,
  pages: [
    { path: "prompts", file: "web/routes/index.tsx", id: "prompts-index", en: true },
    { path: "prompts/:slug", file: "web/routes/detail.tsx", id: "prompts-detail", en: true },
    {
      path: "prompts",
      file: "web/routes/admin.tsx",
      id: "prompts-admin",
      admin: true,
      nav: L("提示词模板", "Prompt templates"),
      navGroup: "content",
      navCountKey: "prompts-proposals",
      navCountTone: "accent",
    },
  ],
});
