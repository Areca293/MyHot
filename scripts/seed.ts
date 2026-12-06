// Seeds the industry pack's sources without overwriting existing admin settings.
// The additional sources start at activation time, without importing their archives.
// Re-runnable:  node --env-file=.env scripts/seed.ts
import { readFileSync } from "node:fs";
import path from "node:path";
import { REPO_ROOT } from "@aihot/backend/config";
import { closeDb, sql } from "@aihot/backend/db";
import { sourceIdentity } from "@aihot/backend/admin/sources";
import { assertSupportedConfig } from "@aihot/backend/sources/config-keys";

interface SeedSource {
  id: string;
  name: string;
  kind: "rss" | "web_list" | "json_list" | "x_search" | "mp_account" | "external";
  config: Record<string, unknown>;
  tier?: string;
  selection_class?: string;
  owner_entity_id?: string | null;
  signal_group_id?: string | null;
  participation_mode?: string;
  interval_minutes?: number;
  tags?: string[];
  site_fulltext?: boolean;
  syndicate_fulltext?: boolean;
  enabled?: boolean;
}

interface ReleaseSource {
  repository: string;
  name?: string;
  owner_entity_id?: string;
  signal_group_id?: string;
}

function releaseSource({ repository, name, ...publisher }: ReleaseSource): SeedSource {
  const url = `https://github.com/${repository}/releases`;
  const link = 'a.Link--primary[href*="/releases/tag/"]:not([href*="-alpha"]):not([href*="-beta"]):not([href*="-rc"]):not([href*="nightly"])';
  return {
    ...publisher,
    id: `web-gh-${repository.toLowerCase().replace(/[^a-z0-9]+/g, "-")}`,
    name: `${name ?? repository} · Releases`,
    kind: "web_list",
    config: {
      url, itemSelector: `section[id^="release-"]:has(${link})`, linkSelector: link, titleSelector: "h2.sr-only",
      publishedAtSelector: "relative-time", publishedAtUtcOffset: "+00:00", sortByPublishedAt: true,
      allowUrlPrefixes: [`${url}/tag/`], originalLanguage: "en", publisherRole: "organization", minIntervalMinutes: 240,
    },
    tier: "T1",
    selection_class: "ecosystem",
    interval_minutes: 240,
    tags: ["开源发布"],
  };
}

const read = (file: string): unknown => JSON.parse(readFileSync(path.join(REPO_ROOT, "industry", file), "utf8"));
const { sources } = read("sources.json") as { sources: SeedSource[] };
const { sites, githubReleases } = read("additional-sources.json") as { sites: SeedSource[]; githubReleases: ReleaseSource[] };
const additional = [...sites, ...githubReleases.map(releaseSource)];
const catalog = [...sources, ...additional];
const activationTime = new Date();
let added = 0;
try {
  await sql.begin(async (db) => {
    await db`SELECT pg_advisory_xact_lock(hashtext('admin-source-identity'))`;
    const installed = await db<Pick<SeedSource, "id" | "kind" | "config">[]>`SELECT id, kind, config FROM sources`;
    const addresses = new Set([...installed, ...sources].map((row) => sourceIdentity(row.kind, row.config)));
    for (const [index, s] of catalog.entries()) {
      const expanding = index >= sources.length;
      const config = expanding ? { ...s.config, publishedAfter: activationTime.toISOString() } : s.config;
      assertSupportedConfig(s.kind, config);
      if (expanding) {
        const address = sourceIdentity(s.kind, config);
        if (!address || addresses.has(address)) continue;
        addresses.add(address);
      }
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
} finally {
  await closeDb();
}
