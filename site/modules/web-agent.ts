// Agent page contributions from the site's modules, loaded with the /agent route.
import type { AgentPart } from "@aihot/web/modules";
import promptsAgentPart from "../../modules/prompts/web/agent-part.ts";

export const agentParts: readonly AgentPart[] = [promptsAgentPart];
