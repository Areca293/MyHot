import { setTimeout as sleep } from "node:timers/promises";
import { closeDb, sql } from "@aihot/backend/db";
import { backfillReaderReady } from "../packages/backend/src/publication/reader-copy.ts";

try {
  let total = 0;
  let cursor = "";
  for (;;) {
    const { count, last } = await backfillReaderReady(cursor);
    if (!last) break;
    cursor = last;
    total += count;
    await sleep(100);
  }
  const [remaining] = await sql`SELECT count(*)::int AS count FROM publications WHERE zh_ready IS NULL OR en_ready IS NULL`;
  console.log(JSON.stringify({ updated: total, remaining: remaining!.count }));
  if (remaining!.count) process.exitCode = 1;
} finally {
  await closeDb();
}
