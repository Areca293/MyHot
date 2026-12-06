// Operator entry point for the same collector the worker calls, and its durable status.
import { readFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { createSource } from "@aihot/backend/admin/sources";
import { closeDb } from "@aihot/backend/db";
import { stopBoss } from "@aihot/backend/jobs/queue";
import { installModules } from "@aihot/backend/modules";
import { inspectBrightData } from "@aihot/backend/providers/twitter/brightdata";
import { twitterConfig } from "@aihot/backend/providers/twitter/config";
import { collectTwitter, recoverTwitterSnapshot, twitterStatus } from "@aihot/backend/sources/twitter/collect";
import { SERVER_MODULES } from "@aihot/site/modules/server";

const { values, positionals } = parseArgs({
  options: { seed: { type: "boolean" }, status: { type: "boolean" }, "check-brightdata": { type: "boolean" }, snapshot: { type: "string" } },
  allowPositionals: true,
});
if (Object.keys(values).length + positionals.length > 1) throw new Error("Specify --seed, --status, --check-brightdata, --snapshot <id>, or one source ID");

installModules(SERVER_MODULES);
try {
  if (values.seed) {
    type SeedRow = { id: string; config: { twitter: Record<string, unknown> } };
    const read = (file: string) => (JSON.parse(readFileSync(new URL(`../industry/${file}`, import.meta.url), "utf8")) as { sources: SeedRow[] }).sources;
    const sources = read("twitter-sources.json");
    const additional = read("additional-twitter-sources.json");
    const activated = new Date();
    const { batchSize } = twitterConfig();
    for (const [index, row] of [...sources, ...additional].entries()) {
      const expanding = index >= sources.length;
      const config = expanding ? { ...row.config, twitter: { ...row.config.twitter, startAfter: activated.toISOString() } } : row.config;
      // Give one batch an hour to finish before the next group is due.
      const firstCheck = expanding ? new Date(+activated + Math.floor((index - sources.length) / batchSize) * 3_600_000) : activated;
      const result = await createSource({ ...row, config, site_fulltext: false, syndicate_fulltext: false }, "twitter.seed", firstCheck);
      console.log(JSON.stringify({ id: row.id, created: result.created, ...(result.created ? {} : { existing: result.duplicate.id }) }));
    }
  } else {
    const result = values["check-brightdata"] ? await inspectBrightData()
      : values.status ? await twitterStatus()
      : values.snapshot ? await recoverTwitterSnapshot(values.snapshot)
      : await collectTwitter(positionals[0]);
    console.log(JSON.stringify(result, null, 2));
  }
} finally {
  await stopBoss();
  await closeDb();
}
