import type { AdminNavCounts } from "@aihot/contracts/admin";
import { adminSql as sql } from "../db.ts";
import { serverModules } from "../modules.ts";
import { awaitingRelease } from "../providers/receipts.ts";

/** Items waiting for the admin, on the navigation: new feedback, failing sources, receipts in doubt, plus module badges. */
export async function navCounts(): Promise<AdminNavCounts> {
  const [[c], moduleMaps] = await Promise.all([
    sql<AdminNavCounts[]>`
      SELECT (SELECT count(*)::int FROM feedback WHERE status = 'new') AS feedback,
             (SELECT count(*)::int FROM sources WHERE enabled AND health = 'failing') AS sources,
             (SELECT count(*)::int FROM receipts WHERE ${awaitingRelease()}) AS runs`,
    Promise.all(
      serverModules().map((m) =>
        m.adminNavCounts ? m.adminNavCounts().catch((): Record<string, number> => ({})) : Promise.resolve({}),
      ),
    ),
  ]);
  const modules: Record<string, number> = {};
  for (const map of moduleMaps) {
    for (const [key, value] of Object.entries(map)) {
      if (typeof value === "number" && Number.isFinite(value) && value > 0) modules[key] = value;
    }
  }
  return Object.keys(modules).length ? { ...c!, modules } : c!;
}
