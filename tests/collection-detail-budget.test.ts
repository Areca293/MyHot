// Worker shutdown during detail enrichment must not turn remaining work into a successful run full of failures.
import { tag } from "./setup.ts";
import assert from "node:assert/strict";
import http from "node:http";
import { after, test } from "node:test";
import { config } from "@aihot/backend/config";
import { closeDb, sql } from "@aihot/backend/db";
import { stopBoss } from "@aihot/backend/jobs/queue";
import { shutdownSignal } from "@aihot/backend/lib/shutdown";
import { collectSource } from "@aihot/backend/sources/collect";

const T = tag();
const publishedAt = new Date(Date.now() - 60_000).toISOString();
const reads: string[] = [];
let stopOnDetail = false;
const server = http.createServer((req, res) => {
  const path = req.url ?? "/";
  const listing = path.endsWith("/listing");
  reads.push(path);
  if (!listing && stopOnDetail) {
    shutdownSignal.abort();
    res.destroy();
    return;
  }
  res.setHeader("content-type", "text/html");
  const root = path.slice(0, path.lastIndexOf("/"));
  res.end(listing
    ? [0, 1, 2].map(i => `<article><a href="${base}${root}/detail-${i}">Article ${i}</a></article>`).join("")
    : `<html><body><time datetime="${publishedAt}"></time><p>Article content</p></body></html>`);
});
await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
config.allowPrivateNetworkFetch = true;
after(async () => { await new Promise<void>(resolve => server.close(() => resolve())); await stopBoss(); await closeDb(); });

test("shutdown during detail work escapes collection without recording source failures", async () => {
  const id = `detail-${T}-shutdown`;
  const sourceConfig = {
    url: `${base}/${id}/listing`, parseMode: "html", itemSelector: "article", linkSelector: "a",
    detail: { maxFetches: 5, publishedAtSelector: "time" },
  };
  await sql`INSERT INTO sources(id,name,kind,tier,participation_mode,config,cursor,next_fetch_at)
    VALUES(${id},${id},'web_list','T1','hot_signal',${sql.json(sourceConfig)},
      ${sql.json({ initializedAt: new Date().toISOString() })},'2100-01-01')`;
  stopOnDetail = true;
  await assert.rejects(collectSource(id));
  assert.ok(reads.filter(url => url.includes(id) && !url.endsWith("/listing")).length >= 1);
  const [run] = await sql`SELECT status,detail FROM fetch_runs WHERE source_id=${id} ORDER BY id DESC LIMIT 1`;
  assert.equal(run!.status, "skipped", "an interrupted run is closed without claiming success or blaming its source");
  assert.equal(run!.detail.owner.pid, process.pid);
  const [row] = await sql`SELECT fail_count,last_ok_at FROM sources WHERE id=${id}`;
  assert.equal(row!.fail_count, 0);
  assert.equal(row!.last_ok_at, null);
});
