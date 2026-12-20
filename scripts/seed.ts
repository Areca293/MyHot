// Seeds the industry pack's sources without overwriting existing admin settings.
// The additional sources start at activation time, without importing their archives.
// Re-runnable:  node --env-file=.env scripts/seed.ts
import { closeDb, sql } from "@aihot/backend/db";
import { sourceIdentity } from "@aihot/backend/admin/sources";
import { isCommunityAdapter } from "@aihot/backend/sources/community";
import { assertSupportedConfig } from "@aihot/backend/sources/config-keys";
import { HACKER_NEWS_ADAPTER } from "@aihot/backend/sources/hacker-news";
import { additional, catalog, sources, type SeedSource } from "./source-catalog.ts";

const activationTime = new Date();

function plan(installed: Array<Pick<SeedSource, "id" | "kind" | "config">>) {
  const addresses = new Set([...installed, ...sources].map(row => sourceIdentity(row.kind, row.config)));
  return catalog.flatMap((source, index) => {
    const expanding = index >= sources.length;
    const isDiscussionAdapter = source.kind === "json_list" && (source.config.adapter === HACKER_NEWS_ADAPTER || isCommunityAdapter(source.config.adapter));
    const config = expanding && !isDiscussionAdapter ? { ...source.config, publishedAfter: activationTime.toISOString() } : source.config;
    assertSupportedConfig(source.kind, config);
    if (expanding) {
      const address = sourceIdentity(source.kind, config);
      if (!address || addresses.has(address)) return [];
      addresses.add(address);
    }
    return [{ source, config, index, expanding }];
  });
}

let added = 0;
try {
  if (process.argv.includes("--check")) {
    // CI starts with an empty database. Check exact IDs so duplicates or omissions cannot cancel out.
    const expected = [...new Set(plan([]).map(({ source }) => source.id))].sort();
    const actual = (await sql<{ id: string }[]>`SELECT id FROM sources`).map(row => row.id).sort();
    const expectedIds = new Set(expected);
    const actualIds = new Set(actual);
    const missing = expected.filter(id => !actualIds.has(id));
    const unexpected = actual.filter(id => !expectedIds.has(id));
    if (missing.length || unexpected.length) {
      throw new Error(`Seed sources differ: missing [${missing.join(", ")}]; unexpected [${unexpected.join(", ")}]`);
    }
    console.log(`Verified ${expected.length} seeded sources`);
  } else {
    await sql.begin(async (db) => {
      await db`SELECT pg_advisory_xact_lock(hashtext('admin-source-identity'))`;
      const installed = await db<Pick<SeedSource, "id" | "kind" | "config">[]>`SELECT id, kind, config FROM sources`;
      for (const { source: s, config, index, expanding } of plan(installed)) {
        // Spread the new catalogue's first reads across twelve minutes. Subsequent reads follow each source's pace.
        const next = new Date(activationTime.getTime() + (expanding ? (index - sources.length) * 720_000 / additional.length : 0));
        const inserted = await db`
          INSERT INTO sources (id, name, kind, config, tier, selection_class, owner_entity_id, signal_group_id, participation_mode,
                               interval_minutes, tags, site_fulltext, syndicate_fulltext, enabled, next_fetch_at)
          VALUES (${s.id}, ${s.name}, ${s.kind}, ${db.json(config as never)}, ${s.tier ?? "T2"}, ${s.selection_class ?? null},
                  ${s.owner_entity_id ?? null}, ${s.signal_group_id ?? null}, ${s.participation_mode ?? "editorial"},
                  ${s.interval_minutes ?? 60}, ${s.tags ?? []}, ${s.site_fulltext ?? false}, ${s.syndicate_fulltext ?? false}, ${s.enabled ?? true}, ${next})
          ON CONFLICT (id) DO NOTHING RETURNING id`;
        added += inserted.length;
      }
    });
    console.log(`sources: ${added} added, ${catalog.length - added} already there`);
  }
} finally {
  await closeDb();
}
