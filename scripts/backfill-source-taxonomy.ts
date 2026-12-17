// Plan by default. Apply only the source tags shown in the plan; never enqueue editorial work.
import { SOURCE_TAGS } from "@aihot/industry/taxonomy";
import { domainTags } from "@aihot/contracts/taxonomy";
import { sourceIdentity } from "@aihot/backend/admin/sources";
import { closeDb, sql } from "@aihot/backend/db";
import { audit } from "../packages/backend/src/audit.ts";
import { catalog, type SeedSource } from "./source-catalog.ts";

type Source = Pick<SeedSource, "id" | "kind" | "config"> & { tags: string[]; version: string; manuallyTagged: boolean };

const apply = process.argv[2] === "--apply" && process.argv.length === 3;
if (process.argv.length > 2 && !apply) throw new Error("Usage: backfill-source-taxonomy.ts [--apply]");

const byAddress = new Map<string, SeedSource[]>();
for (const source of catalog) {
  const identity = sourceIdentity(source.kind, source.config);
  if (!identity) continue;
  const matches = byAddress.get(identity) ?? [];
  matches.push(source);
  byAddress.set(identity, matches);
}
const isSourceType = (tag: string) => SOURCE_TAGS.some((entry) => entry.tag === tag);

function additions(source: Source): string[] {
  const identity = sourceIdentity(source.kind, source.config);
  const matches = identity ? byAddress.get(identity) ?? [] : [];
  const match = matches.find(({ id }) => id === source.id) ?? (matches.length === 1 ? matches[0] : undefined);
  if (source.manuallyTagged || !match?.tags) return [];
  return [
    ...(domainTags(source.tags).length ? [] : domainTags(match.tags)),
    ...(source.tags.some(isSourceType) ? [] : match.tags.filter(isSourceType)),
  ];
}

try {
  const rows = await sql<Source[]>`
    SELECT s.id, s.kind, s.config, s.tags, s.updated_at::text AS version, EXISTS (
      SELECT 1 FROM audit_log l WHERE l.subject = 'source:' || s.id AND l.action = 'source.update' AND l.after ? 'tags'
    ) AS "manuallyTagged"
    FROM sources s ORDER BY s.id`;
  const plan = rows.flatMap(row => {
    const tags = additions(row);
    return tags.length ? [{ row, tags }] : [];
  });
  const applied = new Set<string>();
  if (apply) {
    for (let from = 0; from < plan.length; from += 100) {
      const updated = await sql.begin(async db => {
        const ids: string[] = [];
        for (const { row, tags } of plan.slice(from, from + 100)) {
          const next = [...row.tags, ...tags];
          // Recheck the observed address and tags under the row lock. If an admin edited either, skip it.
          const [current] = await db`UPDATE sources s SET tags = ${next}, updated_at = now()
            WHERE s.id = ${row.id} AND s.kind = ${row.kind} AND s.config = ${db.json(row.config as never)}
            AND s.tags = ${row.tags} AND s.updated_at::text = ${row.version}
            AND NOT EXISTS (SELECT 1 FROM audit_log l WHERE l.subject = 'source:' || s.id
              AND l.action = 'source.update' AND l.after ? 'tags') RETURNING id`;
          if (!current) continue;
          await audit("source-taxonomy", "source.taxonomy-backfill", `source:${row.id}`, "Reviewed source catalogue",
            { tags: row.tags }, { tags: next }, { db });
          ids.push(row.id);
        }
        return ids;
      });
      for (const id of updated) applied.add(id);
    }
  }
  const proposed = new Map(plan.filter(({ row }) => !apply || applied.has(row.id)).map(({ row, tags }) => [row.id, tags]));
  const after = rows.map(row => [...row.tags, ...(proposed.get(row.id) ?? [])]);
  console.log(JSON.stringify({
    mode: apply ? "apply" : "preview", sources: rows.length, planned: plan.length, updated: applied.size,
    pendingDomain: after.filter(tags => !domainTags(tags).length).length,
    skillSources: after.filter(tags => tags.includes("source:agent-skills")).length,
    projectSources: after.filter(tags => tags.includes("source:project-releases")).length,
    ...(apply ? {} : { changes: plan.map(({ row, tags }) => ({ id: row.id, add: tags })) }),
  }, null, 2));
} finally {
  await closeDb();
}
