// Lazy-loaded Agent page extension documenting the MCP get_prompts tool.
import { mcpToolName } from "@aihot/contracts/mcp";
import { L } from "@aihot/web/lib/i18n";
import type { AgentPart } from "@aihot/web/modules";

const agentPart: AgentPart = {
  tools: [
    {
      name: mcpToolName("get_prompts"),
      does: L(
        "检索提示词、系统指令、AGENTS.md / SKILL.md 配置与多步工作流，或按 slug 读取完整正文与变量说明",
        "Browse curated prompts, system prompts, AGENTS.md / SKILL.md configs, and workflows, or fetch full text by slug",
      ),
      ask: L(
        "给我一个可直接放进项目的 AGENTS.md 模板，或推荐适合代码评审的提示词。",
        "Give me a drop-in AGENTS.md template or recommend a strict code review prompt.",
      ),
    },
  ],
};

export default agentPart;
