// Collection jobs: per-source fetch runs and body extraction before analysis.
import type { PgBoss } from "pg-boss";
import { collectSource } from "../sources/collect.ts";
import { QUEUES, work } from "./queue.ts";
import { registerExtractionJobs } from "./content.ts";

export async function registerSourceJobs(boss: PgBoss) {
  // One notification wakes the workers for one batch. Keep taking queued jobs while there is a backlog.
  await work(boss, QUEUES.fetchSource, { localConcurrency: 6, pollingIntervalSeconds: 2, burstWhenReadyExceeds: 1 }, ({ sourceId, force }) => collectSource(sourceId, { force }));
  await registerExtractionJobs(boss);
}
