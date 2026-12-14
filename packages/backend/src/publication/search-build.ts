import { workerData } from "node:worker_threads";
import { closeDb } from "../db.ts";
import { closeSearchIndex, rebuildDiskSerialized } from "./search-index.ts";

try {
  await rebuildDiskSerialized(workerData);
} finally {
  closeSearchIndex();
  await closeDb();
}
