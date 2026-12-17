import { readFileSync } from "node:fs";
import path from "node:path";
import { REPO_ROOT } from "@aihot/backend/config";
import { catalogTaxonomy } from "@aihot/industry/source-domains";

export interface SeedSource {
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
  const link = 'a.Link--primary[href*="/releases/tag/"]:not([href*="-alpha"]):not([href*="-beta"]):not([href*="-rc"]):not([href*="nightly"]):not([href*="canary"]):not([href*="snapshot"]):not([href*="-dev"]):not([href*="-pre"])';
  return {
    ...publisher,
    id: `web-gh-${repository.toLowerCase().replace(/[^a-z0-9]+/g, "-")}`,
    name: `${name ?? repository} · Releases`,
    kind: "web_list",
    config: {
      url, itemSelector: `section[id^="release-"]:has(${link})`, linkSelector: link, titleSelector: "h2.sr-only",
      publishedAtSelector: "relative-time", publishedAtUtcOffset: "+00:00", sortByPublishedAt: true,
      allowUrlPrefixes: [`${url}/tag/`], originalLanguage: "en", publisherRole: "organization", minIntervalMinutes: 240,
      ingestNoiseFilter: {
        dropMarkersTitleOnly: ["nightly", "canary", "snapshot", "pre-release", "prerelease", "dependabot", "chore(deps)", "hotfix", "patch release", "bugfix release", "bug fix release"],
        keepIfMatches: ["security", "cve-", "vulnerability", "zero-day", "0-day", "critical", "breaking", "major", "skill", "agent", "mcp"],
      },
    },
    tier: "T1",
    selection_class: "ecosystem",
    interval_minutes: 240,
    tags: ["开源发布", ...catalogTaxonomy("", repository)],
  };
}

const read = (file: string): unknown => JSON.parse(readFileSync(path.join(REPO_ROOT, "industry", file), "utf8"));
function categorized(source: SeedSource): SeedSource {
  return { ...source, tags: [...new Set([...(source.tags ?? []), ...catalogTaxonomy(source.id)])] };
}

export const sources = (read("sources.json") as { sources: SeedSource[] }).sources.map(categorized);
const { sites, githubReleases } = read("additional-sources.json") as { sites: SeedSource[]; githubReleases: ReleaseSource[] };
export const additional = [...sites.map(categorized), ...githubReleases.map(releaseSource)];
export const catalog = [...sources, ...additional];
