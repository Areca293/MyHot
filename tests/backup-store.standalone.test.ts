import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createServer } from "node:http";
import { once } from "node:events";
import test from "node:test";
import { backupStore, probeStore } from "@aihot/backend/operations/backup";

test("S3 probe signs the R2 bucket path with auto scope and deletes even after a mismatch", async t => {
  Object.assign(process.env, {
    DB_BACKUP_STORE_DOMAIN: "account.r2.cloudflarestorage.com/test-bucket/", DB_BACKUP_STORE_BUCKET: "test-bucket",
    DB_BACKUP_STORE_REGION: "auto", DB_BACKUP_STORE_SECRET_ID: "fixture", DB_BACKUP_STORE_SECRET_KEY: "fixture-key",
  });
  const store = backupStore()!;
  assert.equal(store.endpoint, "https://account.r2.cloudflarestorage.com/test-bucket");
  const calls: string[] = [];
  let value = "";
  const server = createServer(async (req, res) => {
    let data = "";
    for await (const chunk of req) data += chunk;
    assert.match(req.url!, /^\/test-bucket\/daily\/probe-[a-f0-9-]+$/);
    assert.match(req.headers.authorization!, /^AWS4-HMAC-SHA256 Credential=fixture\/\d{8}\/auto\/s3\/aws4_request, SignedHeaders=host;x-amz-content-sha256;x-amz-date, Signature=[a-f0-9]{64}$/);
    assert.equal(req.headers["x-amz-content-sha256"], createHash("sha256").update(data).digest("hex"));
    calls.push(req.method!);
    if (req.method === "PUT") value = data;
    res.end(req.method === "GET" && calls.length === 2 ? value : "");
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => { server.close(); });
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  store.endpoint = `http://127.0.0.1:${address.port}/test-bucket`;
  await probeStore(store);
  await assert.rejects(probeStore(store), /mismatch/);
  assert.deepEqual(calls, ["PUT", "GET", "DELETE", "PUT", "GET", "DELETE"]);
});
