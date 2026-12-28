// Web registration for modules/prompts: sidebar Knowledge section, /more tools entry, and lazy /agent MCP part.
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
  agent: () => import("./web/agent-part.ts"),
});
