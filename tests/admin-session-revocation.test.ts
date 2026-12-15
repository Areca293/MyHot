import { tag } from "./setup.ts";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { after, before, beforeEach, test } from "node:test";
import Fastify from "fastify";
import { ADMIN } from "@aihot/site";
import { loadContact } from "@aihot/backend/site/contact";
import { previewPrincipal } from "@aihot/backend/admin/preview";
import { config } from "@aihot/backend/config";
import { closeDb, sql } from "@aihot/backend/db";
import { sha256 } from "@aihot/backend/lib/ids";
import { endSession, passwordLogin, SESSION_COOKIE, LEGACY_SESSION_COOKIE, sessionPrincipal } from "@aihot/backend/admin/auth";
import { hasCredentials } from "@aihot/contracts/http-policy";
import { adminHandler, registerAdminAuth } from "../apps/api/src/routes/admin-auth.ts";
import { registerAdmin } from "../apps/api/src/routes/admin.ts";

const T = tag();
const PASSWORD_A = `test-password-a-${T}`;
const PASSWORD_B = `test-password-b-${T}`;
const SECRET_A = `test-session-secret-a-${T}`;
const SECRET_B = `test-session-secret-b-${T}`;
const original = { password: config.adminPassword, dev: config.devAdmin, environment: config.environmentName, siteUrl: config.siteUrl };
const envKeys = ["SESSION_SECRET"];
const oldEnv = new Map(envKeys.map((key) => [key, process.env[key]]));
// Production trusts its proxy, so req.protocol reads X-Forwarded-Proto.
const app = Fastify({ logger: false, trustProxy: true });
registerAdminAuth(app);
registerAdmin(app);
app.get("/session-me", adminHandler(async (_req, _reply, admin) => admin));
let writes = 0;
app.post("/api/admin/session-test", adminHandler(async () => ({ writes: ++writes })));
let base = "";
const realFetch = globalThis.fetch;
const cookie = (token: string) => `${SESSION_COOKIE}=${token}`;
async function password(password = PASSWORD_A) {
  return (await passwordLogin(password, "/admin", "synthetic-agent")).token;
}
async function request(path: string, token: string, csrf?: string) {
  return realFetch(`${base}${path}`, { method: csrf === undefined ? "GET" : "POST",
    headers: { cookie: cookie(token), ...(csrf === undefined ? {} : { "x-csrf-token": csrf }) }, redirect: "manual" });
}
async function principal(token: string) {
  const response = await request("/session-me", token);
  assert.equal(response.status, 200);
  return await response.json() as { csrf: string; dev: boolean; name: string };
}
async function revoked(token: string, csrf = "old-csrf") {
  const before = writes;
  assert.equal((await request("/session-me", token)).status, 401);
  assert.equal((await request("/api/admin/session-test", token, csrf)).status, 401);
  assert.equal(writes, before);
  assert.equal(await sessionPrincipal(cookie(token)), null);
}
async function exists(token: string) {
  return (await sql`SELECT 1 FROM admin_sessions WHERE id_hash=${sha256(token)}`).length > 0;
}

before(async () => {
  base = await app.listen({ host: "127.0.0.1", port: 0 });
});
beforeEach(() => {
  config.adminPassword = PASSWORD_A;
  config.devAdmin = null;
  config.environmentName = "development";
  process.env.SESSION_SECRET = SECRET_A;
});
after(async () => {
  await app.close();
  config.adminPassword = original.password;
  config.devAdmin = original.dev; config.environmentName = original.environment; config.siteUrl = original.siteUrl;
  for (const [key, value] of oldEnv) { if (value === undefined) delete process.env[key]; else process.env[key] = value; }
  await closeDb();
});

test("effective password replacement revokes old cookies at actual read/write/check guards", async () => {
  const token = await password();
  const me = await principal(token);
  assert.equal((await request("/api/admin/session-test", token, me.csrf)).status, 200);
  config.adminPassword = PASSWORD_B;
  const before = writes;
  assert.equal((await request("/api/admin/session-test", token, me.csrf)).status, 401, "the write guard itself observes credential revocation");
  assert.equal(writes, before);
  await revoked(token, me.csrf);
  assert.equal(await exists(token), false);
  const fresh = await password(PASSWORD_B);
  await principal(fresh);
  await assert.rejects(passwordLogin(PASSWORD_A, "/admin", undefined));
  config.adminPassword = PASSWORD_A;
  await revoked(token, me.csrf);
});

for (const next of [null, "short"]) test(`password ${next === null ? "removal" : "invalid-short config"} revokes existing sessions`, async () => {
  const token = await password();
  config.adminPassword = next;
  await revoked(token);
  assert.equal(await exists(token), false);
});

test("unchanged sessions preserve CSRF, and neither the password nor the token is stored", async () => {
  const token = await password();
  const me = await principal(token);
  assert.equal((await principal(token)).csrf, me.csrf);
  assert.equal((await request("/api/admin/session-test", token, "wrong")).status, 403);
  assert.equal((await request("/api/admin/session-test", token, me.csrf)).status, 200);
  const rows = await sql`SELECT * FROM admin_sessions`;
  assert.ok(rows.length > 0 && !JSON.stringify(rows).includes(PASSWORD_A) && !JSON.stringify(rows).includes(token));
});

test("legacy and current admin cookies keep their sessions private and both are revoked on sign-out", async () => {
  const old = await password();
  const current = await password();
  const legacyCookie = `${LEGACY_SESSION_COOKIE}=${old}`;
  const currentCookie = cookie(current);
  assert.equal((await sessionPrincipal(legacyCookie))?.csrf, (await principal(old)).csrf);
  assert.equal((await sessionPrincipal(`${legacyCookie}; ${currentCookie}`))?.csrf, (await principal(current)).csrf);
  for (const header of [legacyCookie, currentCookie]) assert.equal(hasCredentials({ cookie: header }), true);
  await endSession(`${legacyCookie}; ${currentCookie}`);
  assert.equal(await sessionPrincipal(legacyCookie), null);
  assert.equal(await sessionPrincipal(currentCookie), null);
});

test("admins can hide a contact QR code without clearing the other slot", { skip: !ADMIN }, async () => {
  const token = await password();
  const headers = { cookie: cookie(token), "x-csrf-token": (await principal(token)).csrf };
  const path = "/api/admin/settings/contact-qr";
  const update = (payload: object) => app.inject({ method: "POST", url: path, headers, payload });
  await sql`INSERT INTO settings (key, value) VALUES ('contact_qr', '{"wechatQr":"/contact/wechat.png","feishuQr":"/contact/feishu.png"}')
    ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`;
  try {
    assert.equal((await update({ slot: "wechatQr" })).json().code, "invalid_request");
    const result = await update({ slot: "wechatQr", image: null });
    assert.equal(result.statusCode, 200);
    assert.deepEqual(result.json(), { wechatQr: null, feishuQr: "/contact/feishu.png" });
    const contact = await loadContact();
    assert.equal(contact.wechatQr, null);
    assert.equal(contact.feishuQr, "/contact/feishu.png");
    const [audit] = await sql`SELECT before, after FROM audit_log WHERE action = 'settings.contact_qr' ORDER BY id DESC LIMIT 1`;
    assert.deepEqual(audit?.before, { wechatQr: "/contact/wechat.png" });
    assert.deepEqual(audit?.after, { wechatQr: null });
  } finally {
    await sql`DELETE FROM settings WHERE key = 'contact_qr'`;
  }
});

test("admin recovery validates input and only releases eligible receipts", async () => {
  const token = await password();
  const headers = { cookie: cookie(token), "x-csrf-token": (await principal(token)).csrf };
  const post = (url: string, payload: object) => app.inject({ method: "POST", url, headers, payload });
  const attempt = async (label: string, service: string, fallback?: number) => {
    const [row] = await sql<{ id: number }[]>`
      INSERT INTO receipts (logical_key, service, purpose, status, request)
      VALUES (${`review-${T}-${label}`}, ${service}, 'test', 'unknown',
        ${sql.json(fallback ? { fallbackReceiptId: fallback } : {})})
      RETURNING id`;
    return row!.id;
  };
  const checked = await attempt("allowed", "llm");
  const openrouter = await attempt("unreviewed", "openrouter");
  const superseded = await attempt("fallback", "llm", checked);
  const release = (id: number | string, payload: object = { billed: null }) => post(`/api/admin/receipts/${id}/release`, payload);

  assert.equal((await release("1e2")).statusCode, 400);
  assert.equal((await release(checked, { billed: "false" })).statusCode, 400);
  assert.equal((await release(checked, { billed: false, note: "x".repeat(501) })).statusCode, 400);
  assert.equal((await release(Number.MAX_SAFE_INTEGER)).statusCode, 404);
  for (const [id, code] of [[openrouter, "openrouter_review_required"], [superseded, "superseded_by_fallback"]] as const) {
    const blocked = await release(id);
    assert.equal(blocked.statusCode, 409);
    assert.equal(blocked.json().code, code);
    assert.deepEqual((await sql`SELECT status FROM receipts WHERE id = ${id}`)[0], { status: "unknown" });
  }
  assert.equal((await release(checked)).statusCode, 200);
  assert.deepEqual((await sql`SELECT reason FROM audit_log WHERE action = 'receipt.release' AND subject = ${`receipt:${checked}`}`)[0], { reason: null });
  assert.equal((await post("/api/admin/processing/requeue", { group: 2 })).statusCode, 400);
  assert.equal((await post("/api/admin/processing/requeue", {})).statusCode, 200);
  assert.deepEqual((await sql`SELECT reason FROM audit_log WHERE action = 'processing.requeue'`)[0], { reason: null });
  for (const url of ["/api/admin/stories/merge", "/api/admin/feedback-bans", "/api/admin/feedback/0/erase", "/api/admin/deliveries/-1/resolve"]) {
    assert.equal((await post(url, {})).statusCode, 400, url);
  }
});

for (const next of [SECRET_B, ""]) test(`session-secret ${next ? "rotation" : "removal"} revokes password sessions`, async () => {
  const token = await password();
  process.env.SESSION_SECRET = next;
  await revoked(token);
});

test("password sessions grant preview with their audit actor only on a site with admin pages", async () => {
  const token = await password();
  const admin = await sessionPrincipal(cookie(token));
  const response = await request("/api/admin/preview", token);
  if (!ADMIN) {
    // Nobody signs in as admin here: a leftover session must not stand in for the preview list.
    assert.equal(await previewPrincipal(cookie(token)), null);
    assert.equal(response.status, 401);
    return;
  }
  assert.deepEqual(await previewPrincipal(cookie(token)), { name: admin!.name, actor: `admin:${admin!.userId}` });
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { name: admin!.name });
});

test("legacy unbound sessions fail closed and are deleted", async () => {
  const valid = await password();
  const [user] = await sql<{ user_id: number }[]>`SELECT user_id FROM admin_sessions WHERE id_hash=${sha256(valid)}`;
  const token = randomBytes(32).toString("base64url");
  await sql`INSERT INTO admin_sessions(id_hash,user_id,csrf_token,expires_at) VALUES(${sha256(token)},${user!.user_id},'legacy-csrf',now()+interval '1 day')`;
  await revoked(token, "legacy-csrf");
  assert.equal(await exists(token), false);
  await principal(valid);
});

test("malformed bindings fail closed", async () => {
  for (const binding of [null, "not-a-binding", "0".repeat(64)]) {
    const token = await password();
    await sql`UPDATE admin_sessions SET auth_binding=${binding} WHERE id_hash=${sha256(token)}`;
    await revoked(token); assert.equal(await exists(token), false);
  }
});

test("expiry, unknown token, logout isolation and explicit development mode retain their guards", async () => {
  const one = await password(); const two = await password();
  await endSession(cookie(one)); await revoked(one); await principal(two);
  await sql`UPDATE admin_sessions SET expires_at=now()-interval '1 second' WHERE id_hash=${sha256(two)}`;
  await revoked(two); await revoked("unknown-test-token");
  config.devAdmin = { displayName: "Synthetic developer" };
  assert.equal((await sessionPrincipal(undefined))!.dev, true);
  config.environmentName = "production";
  assert.equal(await sessionPrincipal(undefined), null);
});

test("the session cookie is Secure only when the request itself is HTTPS, whatever SITE_URL says", { skip: !ADMIN }, async () => {
  config.siteUrl = "https://example.test";
  const sessionCookie = async (path: string, headers: Record<string, string>) => {
    const res = await realFetch(`${base}${path}`, { method: "POST", redirect: "manual", body: `password=${encodeURIComponent(PASSWORD_A)}`,
      headers: { "content-type": "application/x-www-form-urlencoded", ...headers } });
    assert.equal(res.status, 303);
    return res.headers.getSetCookie().find((line) => line.startsWith(`${SESSION_COOKIE}=`))!;
  };
  // A browser drops a Secure cookie on a plain-HTTP page (a LAN address, a published container port).
  assert.doesNotMatch(await sessionCookie("/api/auth/password", {}), /;\s*Secure\b/);
  assert.match(await sessionCookie("/api/auth/password", { "x-forwarded-proto": "https" }), /;\s*Secure\b/);
  assert.doesNotMatch(await sessionCookie("/api/auth/logout", {}), /;\s*Secure\b/);
  assert.match(await sessionCookie("/api/auth/logout", { "x-forwarded-proto": "https" }), /;\s*Secure\b/);
});

test("one client hammering wrong passwords does not exhaust the global login quota for other clients", { skip: !ADMIN }, async () => {
  const login = (pwd: string, ip: string) => realFetch(`${base}/api/auth/password`, {
    method: "POST",
    redirect: "manual",
    body: `password=${encodeURIComponent(pwd)}`,
    headers: { "content-type": "application/x-www-form-urlencoded", "x-forwarded-for": ip },
  });
  for (let i = 0; i < 60; i++) {
    const res = await login("wrong-password-attempt", "198.51.100.10");
    assert.equal(res.status, 303);
  }
  const blocked = await login(PASSWORD_A, "198.51.100.10");
  assert.match(blocked.headers.get("location") ?? "", /error=too-many/);
  const otherClient = await login(PASSWORD_A, "198.51.100.20");
  assert.equal(otherClient.status, 303);
  assert.doesNotMatch(otherClient.headers.get("location") ?? "", /error=/);
});
