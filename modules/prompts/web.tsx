// Web registration for modules/prompts: sidebar Knowledge section and /more tools entry.
// The /agent MCP part is registered in site/modules/web-agent.ts so it loads with /agent.
import { defineWebModule } from "@aihot/web/modules";
import { IconCode } from "@aihot/web/components/icons";
import { L } from "@aihot/web/lib/i18n";

export const promptsWeb = defineWebModule({
  name: "prompts",
  sidebar: {
    sectionKey: "knowledge",
    section: L("知识", "Knowledge"),
    items: [
      { to: "/prompts", label: L("提示词与模板", "Prompts"), icon: IconCode },
    ],
  },
  tools: [
    { to: "/prompts", label: L("提示词与模板", "Prompts"), icon: <IconCode size={20} /> },
  ],
});
