// The backend of the site's modules, installed by the api and the worker when they start (site/modules/index.ts).
import type { ServerModule } from "@aihot/backend/modules";
import { workerAlerts } from "../../modules/worker-alerts/server.ts";
import { errorTracking } from "../../modules/error-tracking/server.ts";
import { promptsServer } from "../../modules/prompts/server.ts";

export const SERVER_MODULES: readonly ServerModule[] = [workerAlerts, errorTracking, promptsServer];
