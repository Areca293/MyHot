// Small site-wide facts for the web shell (e.g. the changelog red-dot anchor).
import { readFileSync } from "node:fs";
import path from "node:path";
import type { Locale } from "@aihot/contracts/i18n";
import type { ChangelogRelease, ChangelogResponse, SiteMeta } from "@aihot/contracts/site";
import { REPO_ROOT } from "../config.ts";

type ChangelogFile = Omit<ChangelogResponse, "releases"> & {
  releases: Array<ChangelogRelease & { en?: Pick<ChangelogRelease, "title" | "body"> }>;
};

let changelogCache: ChangelogFile | null = null;

/** Changelog is published as a data file of the site (site/changelog.json), newest first. */
export function loadChangelog(locale: Locale = "zh"): ChangelogResponse {
  changelogCache ??= JSON.parse(readFileSync(path.join(REPO_ROOT, "site/changelog.json"), "utf8")) as ChangelogFile;
  return {
    latestVersion: changelogCache.latestVersion,
    releases: changelogCache.releases.map(({ en, ...release }) => locale === "en" && en
      ? { ...release, title: en.title, body: en.body }
      : release),
  };
}

export function siteMeta(): SiteMeta {
  return { changelogVersion: loadChangelog().latestVersion };
}
