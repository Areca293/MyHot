// Handling records what each feedback is (a bug, a suggestion, a question or other), and suggestions that
// name the same idea add up by sender, so the admin sees what readers ask for most. The pool lists every
// idea: handling names a suggestion after the names in it, and one missing would get a second name.
import { tag } from "./setup.ts";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { mkdtempSync } from "node:fs";
import { readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import sharp from "sharp";
import { listFeedback, readFeedbackScreenshot, updateFeedback, banFeedbackEmail, unbanSource, eraseFeedback, banSource } from "@aihot/backend/admin/feedback";
import { Conflict } from "@aihot/backend/audit";
import { config } from "@aihot/backend/config";
import { closeDb, sql } from "@aihot/backend/db";
import { defineServerModule, installModules } from "@aihot/backend/modules";
import { guardModuleFeedback, moduleHandlesFeedback, sitePath, sniffImageType, submitFeedback, FeedbackRejected, feedbackSourceHash, feedbackEmailKey } from "@aihot/backend/operations/feedback";
import { dailyRetention } from "@aihot/backend/operations/retention";
import { buildApp } from "../apps/api/src/app.ts";

const T = tag();
config.dataDir = mkdtempSync(path.join(tmpdir(), "aihot-feedback-"));

after(async () => {
  await uploadApp.close();
  await closeDb();
  await rm(config.dataDir, { recursive: true });
});

test("a browser retry creates one feedback row and stores local screenshots intact", async () => {
  const input = { ip: "203.0.113.190", userAgent: "Firefox", content: `重试的安全报告 ${T}: <script>alert(1)</script>` };
  const results = await Promise.all(Array.from({ length: 4 }, () => submitFeedback(input)));
  assert.equal(new Set(results.map(r => r.id)).size, 1);

  const shot = await sharp({ create: { width: 4, height: 4, channels: 3, background: { r: 20, g: 200, b: 9 } } }).jpeg().toBuffer();
  const { id } = await submitFeedback({ content: `带图反馈 ${T}`, screenshot: { mime: "image/jpeg", data: shot }, ip: "198.51.100.249", userAgent: "Firefox" });
  const png = await readFeedbackScreenshot(id);
  assert.ok(png);
  assert.equal(sniffImageType(png), "image/png");
  assert.equal((await sharp(png).metadata()).width, 4);

  const { id: plain } = await submitFeedback({ content: `没带截图的反馈 ${T}`, ip: "198.51.100.250", userAgent: "Firefox" });
  assert.equal(await readFeedbackScreenshot(plain), null);
});

test("module feedback routing and deterministic feedbackGuard match canonical site paths", async () => {
  const originalSiteUrl = config.siteUrl;
  installModules([defineServerModule({
    name: "deals",
    feedbackPages: ["/deals"],
    feedbackGuard: ({ content, hasScreenshot }) => {
      if (hasScreenshot || /免费|额度/.test(content)) return { action: "keep" };
      if (/^test$|ref=/.test(content.trim())) return { action: "spam", reason: "自动识别为无效推广" };
      return null;
    },
  })]);
  try {
    config.siteUrl = "https://site.example";
    const previewUrl = "https://www.SITE.EXAMPLE/preview/Deals/?tab=1";
    assert.equal(sitePath(previewUrl), "/deals");
    assert.equal(sitePath("/preview/deals/"), "/deals");
    assert.equal(sitePath("https://evil.example/deals"), null);
    assert.equal(moduleHandlesFeedback(previewUrl), true);
    assert.deepEqual(guardModuleFeedback({ content: "新平台免费送额度", screenshot_key: null, page_url: "/deals" }), { action: "keep" });
    assert.deepEqual(guardModuleFeedback({ content: "ref=spam", screenshot_key: null, page_url: "/deals" }), { action: "spam", reason: "自动识别为无效推广" });
    const { id: previewId } = await submitFeedback({
      content: `预览路径反馈 ${T}`,
      pageUrl: previewUrl,
      ip: "198.51.100.251",
      userAgent: "Firefox",
    });
    const [surfaceRow] = await sql<{ surface_id: string | null }[]>`SELECT surface_id FROM feedback WHERE id = ${previewId}`;
    assert.equal(surfaceRow!.surface_id, "/deals");
  } finally {
    config.siteUrl = originalSiteUrl;
    installModules([]);
  }
});

/** Handles one feedback as the admin would: against the version it was read at. */
async function handle(id: number, change: { status?: string; kind?: string | null; idea?: string | null; note?: string | null }) {
  const [row] = (await listFeedback({ id })).rows;
  return updateFeedback(id, { ...change, version: new Date(row!.updated_at).toISOString() }, "test");
}
const ask = (content: string, ip: string) => submitFeedback({ content: `${content} ${T}`, ip, userAgent: "Firefox" });

test("handling records what each feedback is, and suggestions for the same idea add up by sender", async () => {
  const idea = `GitHub 热点项目榜 ${T}`;
  const first = await ask("想要一个 GitHub 热门项目榜", "198.51.100.11");
  const second = await ask("能不能加 GitHub trending", "198.51.100.12");
  const again = await ask("还是想要 GitHub 热点", "198.51.100.11");
  const spam = await ask("GitHub 热点 GitHub 热点", "198.51.100.13");
  const english = await ask("加一个英文版", "198.51.100.14");
  await handle(first.id, { kind: "suggestion", idea, status: "triaged" });
  await handle(second.id, { kind: "suggestion", idea: `  ${idea} `, status: "triaged" });
  await handle(again.id, { kind: "suggestion", idea, status: "triaged" });
  await handle(spam.id, { kind: "suggestion", idea, status: "spam" });
  await handle(english.id, { kind: "suggestion", idea: `英文版 ${T}`, status: "triaged" });

  const pool = (await listFeedback({ kind: "suggestion" })).ideas.filter((i) => i.idea.endsWith(T));
  assert.deepEqual(pool.map((i) => [i.idea, i.people]), [[idea, 2], [`英文版 ${T}`, 1]],
    "the sender who asked twice counts once, spam does not count, the most asked comes first");
  const listed = await listFeedback({ kind: "suggestion", idea });
  assert.deepEqual(listed.rows.map((r) => r.id).sort(), [first.id, second.id, again.id, spam.id].sort());
  assert.ok(listed.rows.every((r) => r.kind === "suggestion" && r.idea === idea), "the name is kept without surrounding spaces");
  assert.ok((listed.kinds.suggestion ?? 0) >= 5);
  const [audit] = await sql<{ before: { kind: string | null }; after: { kind: string; idea: string } }[]>`
    SELECT before, "after" FROM audit_log WHERE subject = ${`feedback:${first.id}`} ORDER BY id DESC LIMIT 1`;
  assert.deepEqual([audit!.before.kind, audit!.after.kind, audit!.after.idea], [null, "suggestion", idea]);
});

test("the pool lists every idea, however many there are", async () => {
  const named = Array.from({ length: 201 }, (_, i) => `建议池第 ${i + 1} 项 ${T}`);
  await sql`INSERT INTO feedback ${sql(named.map((idea, i) => ({ content: `想要${idea}`, source_hash: `pool:${T}:${i}`, status: "triaged", kind: "suggestion", idea })))}`;
  const pool = new Set((await listFeedback({ kind: "suggestion" })).ideas.map((i) => i.idea));
  assert.deepEqual(named.filter((idea) => !pool.has(idea)), []);
});

test("an unknown kind, an idea outside a suggestion and a stale version are refused; reclassifying leaves the pool", async () => {
  const { id } = await ask("为什么模型榜上没有千问了", "198.51.100.21");
  await assert.rejects(handle(id, { kind: "praise" }), /unknown kind/);
  await assert.rejects(handle(id, { kind: "question", idea: "千问上榜" }), /只有建议/);
  await assert.rejects(handle(id, { kind: "suggestion", idea: "名".repeat(41) }), /40/);
  const stale = new Date((await listFeedback({ id })).rows[0]!.updated_at).toISOString();
  await handle(id, { kind: "suggestion", idea: `千问上榜 ${T}` });
  await assert.rejects(updateFeedback(id, { kind: "question", version: stale }, "test"), (e) => e instanceof Conflict);
  await handle(id, { kind: "question" });
  const [row] = (await listFeedback({ id })).rows;
  assert.deepEqual([row!.kind, row!.idea], ["question", null], "a feedback that is no longer a suggestion leaves the pool");
  assert.ok(!(await listFeedback({ kind: "suggestion" })).ideas.some((i) => i.idea === `千问上榜 ${T}`));
  assert.ok(!(await listFeedback({ kind: "bug" })).rows.some((r) => r.id === id));
});

// Repeated or flooding submissions are paused for a while; real corrections and changed reports stay
// separate feedback. A browser retry creating one feedback is tested with its notification (feedback.test).


test("normal corrections and security reports retain code, changed contacts, pages and images", async () => {
  const base = { ip: "203.0.113.181", userAgent: "Firefox", content: "漏洞报告\n<script>alert(1)</script>\nSELECT * FROM users;\nhttp://127.0.0.1/\n  缩进必须保留" };
  const screenshot = { mime: "image/png", data: await sharp({ create: { width: 2, height: 2, channels: 3, background: "red" } }).png().toBuffer() };
  for (const [i, change] of [{ content: base.content + "\n补充复现条件" }, { email: "reporter@example.com" }, { pageUrl: "/feedback" }, { screenshot }].entries()) {
    const input = { ...base, ip: `203.0.113.${140 + i}` };
    const original = await submitFeedback(input);
    const changed = await submitFeedback({ ...input, ...change });
    assert.notEqual(changed.id, original.id);
    const [row] = await sql`SELECT content FROM feedback WHERE id=${original.id}`;
    assert.equal(row!.content, base.content);
  }
});

test("the page a report came from is kept only as a web address or a site path; the report itself is kept either way", async () => {
  const pages: Array<[string, string | null]> = [
    ["https://news.example/items/abc", "https://news.example/items/abc"], ["/leaderboard?from=feedback", "/leaderboard?from=feedback"],
    ["javascript:alert(document.domain)", null], [" JavaScript:alert(1)", null], ["data:text/html,<script>alert(1)</script>", null],
    ["//evil.example/x", null], ["mailto:someone@example.com", null], ["not a page", null],
  ];
  for (const [i, [pageUrl, kept]] of pages.entries()) {
    const { id } = await submitFeedback({ ip: `203.0.113.${150 + i}`, userAgent: "Firefox", content: `页面字段 ${i}`, pageUrl });
    const [row] = await sql`SELECT page_url FROM feedback WHERE id=${id}`;
    assert.equal(row!.page_url, kept, pageUrl);
  }
});

test("persistent repeat abuse is paused once, survives a new process, and never extends its expiry", async () => {
  const { execFile } = await import("node:child_process");
  const { promisify } = await import("node:util");
  const input = { ip: "203.0.113.182", userAgent: "Firefox", content: "重复提交回归用例" };
  const first = await submitFeedback(input);
  for (let i = 1; i < 20; i++) assert.equal((await submitFeedback(input)).id, first.id);
  const code = `const {submitFeedback}=await import('@aihot/backend/operations/feedback');const {closeDb}=await import('@aihot/backend/db');try{await submitFeedback(${JSON.stringify(input)});console.log('unexpected accepted')}catch(e){console.log(JSON.stringify({status:e.status,retryAfter:e.retryAfter}))}finally{await closeDb()}`;
  const child = await promisify(execFile)(process.execPath, ["--input-type=module", "-e", code], { env: { ...process.env } });
  assert.deepEqual(JSON.parse(child.stdout.trim()), { status: 429, retryAfter: 3600 });
  const source = feedbackSourceHash(input.ip, input.userAgent);
  const [before] = await sql`SELECT expires_at FROM feedback_bans WHERE source_hash=${source}`;
  await assert.rejects(submitFeedback(input), e => e instanceof FeedbackRejected && e.status === 429 && e.retryAfter! > 3500);
  const [after] = await sql`SELECT expires_at FROM feedback_bans WHERE source_hash=${source}`;
  assert.equal(after!.expires_at.toISOString(), before!.expires_at.toISOString());
  const [counts] = await sql`SELECT (SELECT count(*)::int FROM feedback WHERE source_hash=${source}) AS saved,
    (SELECT count(*)::int FROM audit_log WHERE action='feedback.ban' AND subject=${`feedback-source:${source}`}) AS bans`;
  assert.deepEqual({ ...counts }, { saved: 1, bans: 1 });
});

test("slow changing feedback is paused for an hour; expiry restores it and other browser sources stay open", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
  const input = { ip: "203.0.113.183", userAgent: "Firefox", content: "" };
  const ids = [];
  for (let i = 0; i < 3; i++) {
    ids.push((await submitFeedback({ ...input, content: `持续提交 ${i}` })).id);
    t.mock.timers.tick(4 * 60_000);
  }
  assert.equal((await submitFeedback({ ...input, content: "持续提交 0" })).id, ids[0]);
  await assert.rejects(submitFeedback({ ...input, content: "持续提交 4" }), e => e instanceof FeedbackRejected && e.status === 429 && e.retryAfter === 3600);
  // Do not ban a whole shared network when one browser source abuses the feedback form.
  await submitFeedback({ ...input, userAgent: "Chrome", content: "同一共享网络的正常反馈" });
  t.mock.timers.tick(3600_000 + 1);
  const restored = await submitFeedback({ ...input, content: "到期后正常报告" });
  assert.ok(restored.id);
  const source = feedbackSourceHash(input.ip, input.userAgent);
  assert.equal((await sql`SELECT 1 FROM feedback_bans WHERE source_hash=${source}`).length, 0);
  assert.equal((await sql`SELECT 1 FROM audit_log WHERE action='feedback.unban' AND subject=${`feedback-source:${source}`}`).length, 1);
});

test("a rapid fourth report is not saved, repeated requests do not extend the pause, and a moderator can release immediately", async () => {
  const input = { ip: "203.0.113.184", userAgent: "Firefox", content: "" };
  for (let i = 0; i < 3; i++) await submitFeedback({ ...input, content: `不同报告 ${i}` });
  await assert.rejects(submitFeedback({ ...input, content: "第四条报告" }), e => e instanceof FeedbackRejected && e.status === 429 && e.retryAfter === 3600);
  const source = feedbackSourceHash(input.ip, input.userAgent);
  assert.equal((await sql`SELECT count(*)::int AS n FROM feedback WHERE source_hash=${source}`)[0]!.n, 3);
  const [before] = await sql`SELECT expires_at FROM feedback_bans WHERE source_hash=${source}`;
  await assert.rejects(submitFeedback({ ...input, content: "持续快速提交" }), e => e instanceof FeedbackRejected && e.status === 429);
  const [after] = await sql`SELECT expires_at FROM feedback_bans WHERE source_hash=${source}`;
  assert.equal(after!.expires_at.toISOString(), before!.expires_at.toISOString());
  const admin = await listFeedback({});
  assert.ok(admin.bans.find(b => b.source_hash === source)?.expires_at);
  assert.ok(admin.rows.filter(r => r.source_hash === source).every(r => r.banned));
  await unbanSource(source, "test");
  await submitFeedback({ ...input, content: "解除后可立即提交" });
  await banSource(source, "manual", "test");
  await assert.rejects(submitFeedback({ ...input, content: "人工封禁仍生效" }), e => e instanceof FeedbackRejected && e.status === 403);
});

test("daily cleanup removes expired temporary state and bans, preserves manual bans, and the admin hides expired entries", async () => {
  await sql`INSERT INTO feedback_bans (source_hash, reason, created_by, expires_at) VALUES ('expired-test','temporary','feedback-auto',now()-interval '1 second'), ('manual-test','manual','test',null)`;
  await sql`INSERT INTO feedback_submission_state (source_hash, expires_at) VALUES ('expired-test',now()-interval '1 second')`;
  assert.ok(!(await listFeedback({})).bans.some(b => b.source_hash === "expired-test"));
  const result = await dailyRetention();
  assert.ok(result.expiredFeedbackBans >= 1);
  assert.ok(result.expiredFeedbackState >= 1);
  assert.equal((await sql`SELECT 1 FROM feedback_bans WHERE source_hash='manual-test'`).length, 1);
});

test("rotating UA families cannot multiply one network's hourly feedback allowance", async t => {
  t.mock.timers.enable({apis:['Date'],now:Date.now()});
  const families=['Chrome','Safari','Firefox','Edg','MicroMessenger','Mobile','Android','iPhone','iPad','Windows'];
  const ip='203.0.113.193';
  const results=await Promise.allSettled(Array.from({length:47},(_,i)=>submitFeedback({ip,userAgent:`${families[i%10]} ${families[Math.floor(i/10)]}`,content:`轮换来源测试 ${i}`})));
  assert.equal(results.filter(r=>r.status==='fulfilled').length,20,'the proposed shared-network budget caps attempts independently of UA');
  for(const r of results)if(r.status==='rejected')assert.ok(r.reason instanceof FeedbackRejected && r.reason.status===429);
  assert.ok((await submitFeedback({ip:'203.0.113.191',userAgent:'Firefox',content:'其他网络仍可正常反馈'})).id);
  t.mock.timers.tick(3600_001);
  assert.ok((await submitFeedback({ip,userAgent:'Chrome',content:'滚动窗口到期后恢复'})).id);
});

test("retries consume the shared network budget without saving duplicate feedback", async () => {
  const ip='203.0.113.192';
  const input={ip,userAgent:'Firefox',content:'相同请求重试不应重复保存'};
  const first=await submitFeedback(input);
  for(let i=1;i<20;i++) assert.equal((await submitFeedback(input)).id,first.id);
  await assert.rejects(submitFeedback({...input,userAgent:'Chrome',content:'换浏览器仍共享已用完的额度'}),e => e instanceof FeedbackRejected && e.status===429 && e.retryAfter!>0 && e.retryAfter!<=3600);
  assert.equal(Number((await sql`SELECT count(*) AS n FROM feedback WHERE content=${input.content}`)[0]!.n),1);
});

test("a confirmed email ban holds after changing network and browser, before image decoding", async () => {
  const email = "confirmed-abuse@example.com";
  const key = "email:" + createHmac("sha256", process.env.SESSION_SECRET!).update(email).digest("base64url");
  await sql`INSERT INTO feedback_bans (source_hash, reason, created_by, expires_at)
    VALUES (${key}, 'confirmed repeated abuse', 'test', now() + interval '48 hours')`;
  const input = { content: "same incident after a source change", email: "  CONFIRMED-ABUSE@EXAMPLE.COM  ", ip: "203.0.113.230", userAgent: "Firefox", screenshot: { mime: "image/png", data: Buffer.from("invalid image") } };
  await assert.rejects(submitFeedback({ ...input, screenshot: undefined }), e => e instanceof FeedbackRejected && e.status === 429 && e.retryAfter! > 172000);
  await assert.rejects(submitFeedback({ ...input, ip: "203.0.113.231", userAgent: "Chrome" }), e => e instanceof FeedbackRejected && e.status === 429);
  assert.equal((await sql`SELECT 1 FROM feedback WHERE content=${input.content}`).length, 0);
});

test("manual email moderation expires, is visible on every matching report, and can be released early", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
  const input = { ip: "203.0.113.232", userAgent: "Firefox", content: "confirmed incident", email: "moderated@example.com" };
  const first = await submitFeedback(input);
  const second = await submitFeedback({ ...input, ip: "203.0.113.233", email: "MODERATED@example.com" });
  const ban = await banFeedbackEmail(first.id, "confirmed repeated abuse", "test");
  assert.equal(ban.expiresAt.getTime() - Date.now(), 48 * 3600_000);
  const admin = await listFeedback({ q: "moderated@example.com" });
  assert.deepEqual(new Set(admin.rows.map(r => r.id)), new Set([first.id, second.id]));
  assert.ok(admin.rows.every(r => r.email_banned && !r.banned));
  const [audit] = await sql`SELECT subject, reason, "after" FROM audit_log WHERE subject=${`feedback-source:${ban.key}`} ORDER BY id DESC LIMIT 1`;
  assert.ok(!JSON.stringify(audit).includes(input.email), "no raw email is copied to the ban audit");
  await assert.rejects(submitFeedback({ ...input, ip: "203.0.113.234" }), e => e instanceof FeedbackRejected && e.status === 429);
  await unbanSource(ban.key, "test");
  assert.ok((await listFeedback({ q: input.email })).rows.every(r => !r.email_banned));
  assert.ok((await submitFeedback({ ...input, ip: "203.0.113.234" })).id);
  await banFeedbackEmail(first.id, "confirmed repeated abuse", "test");
  t.mock.timers.tick(48 * 3600_000 + 1);
  assert.ok((await submitFeedback({ ...input, ip: "203.0.113.235" })).id, "expiry restores submission without a housekeeping run");
  assert.equal((await sql`SELECT 1 FROM feedback_bans WHERE source_hash=${ban.key}`).length, 0);
});

test("email moderation does not block shared domains, anonymous security reports, or turn forged contacts into automatic bans", async () => {
  const base = { ip: "203.0.113.236", userAgent: "Firefox", content: "漏洞报告 <script>alert(1)</script> http://127.0.0.1/" };
  const accepted = await submitFeedback({ ...base, email: "other-reader@example.com" });
  assert.ok(accepted.id);
  assert.ok((await submitFeedback({ ...base, content: base.content + " anonymous" })).id);
  await assert.rejects(banFeedbackEmail((await submitFeedback({ ...base, content: "no contact" })).id, "reason", "test"), /没有可封禁的邮箱/);
  const forged = { ...base, ip: "203.0.113.237", email: "victim@example.com" };
  for (let i = 0; i < 20; i++) await submitFeedback(forged);
  await assert.rejects(submitFeedback(forged), e => e instanceof FeedbackRejected && e.status === 429);
  assert.ok((await submitFeedback({ ...forged, ip: "203.0.113.238", content: "the real reader's security report" })).id);
});

test("email moderation enforces the pause on multipart submissions for both hosts until released", async () => {
  const app = await buildApp();
  try {
    const input = { content: "confirmed multipart abuse", email: "multipart-abuse@example.com", ip: "203.0.113.239", userAgent: "Firefox" };
    const { id } = await submitFeedback(input);
    await banFeedbackEmail(id, "confirmed repeated abuse", "test");
    const form = new FormData();
    form.set("email", input.email.toUpperCase());
    form.set("content", "changing network and browser");
    const request = new Request("http://local/api/site/feedback", { method: "POST", body: form });
    const multipart = Buffer.from(await request.arrayBuffer());
    for (const host of ["primary.example", "compatible.example"]) {
      const response = await app.inject({ method: "POST", url: "/api/site/feedback", remoteAddress: "203.0.113.240", headers: { host, "content-type": request.headers.get("content-type")!, "x-real-ip": "203.0.113.240", "user-agent": "Chrome" }, payload: multipart });
      assert.equal(response.statusCode, 429, response.body);
      assert.equal(response.json().code, "rate_limited");
      assert.ok(Number(response.headers["retry-after"]) > 172000);
      assert.equal(response.headers["cache-control"], "no-store");
    }
    assert.equal((await sql`SELECT 1 FROM feedback WHERE lower(email)=${input.email}`).length, 1);
    await unbanSource(feedbackEmailKey(input.email), "test");
    assert.ok((await submitFeedback({ ...input, ip: "203.0.113.240" })).id);
  } finally {
    await app.close();
  }
});

const uploadApp = await buildApp();

/** A real PNG of noise, about `bytes` long (noise does not compress). */
const png = (bytes: number) => {
  const side = Math.ceil(Math.sqrt(bytes / 3));
  const pixels = Buffer.alloc(side * side * 3);
  for (let i = 0; i < pixels.length; i++) pixels[i] = (i * 2654435761) >>> 24;
  return sharp(pixels, { raw: { width: side, height: side, channels: 3 } }).png({ compressionLevel: 0 }).toBuffer();
};
/** Bytes that start like a PNG and are none. */
const fakePng = (size: number) => Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(size - 8, 137)]);

async function upload(file: Buffer, ip: string, type = "image/png") {
  const form = new FormData();
  form.set("content", "手机截图反馈，文字保持不变");
  form.set("email", "reader@example.com");
  form.set("pageUrl", "/daily");
  form.set("screenshot", new File([new Uint8Array(file)], "screenshot.png", { type }));
  const request = new Request("http://local/api/site/feedback", { method: "POST", body: form });
  const payload = Buffer.from(await request.arrayBuffer());
  return uploadApp.inject({ method: "POST", url: "/api/site/feedback", remoteAddress: ip, headers: { "content-type": request.headers.get("content-type")!, "x-real-ip": ip }, payload });
}

test("a 5 MiB multipart screenshot is stored intact locally", async () => {
  const file = await png(5 * 1024 * 1024);
  assert.ok(file.length > 5 * 1024 * 1024);
  const result = await upload(file, "203.0.113.211");
  assert.equal(result.statusCode, 201, result.body);
  assert.equal(result.headers["cache-control"], "no-store");
  const [row] = await sql`SELECT content,email,page_url,screenshot_key FROM feedback WHERE id = ${result.json().id}`;
  assert.equal(row!.content, "手机截图反馈，文字保持不变");
  assert.equal(row!.email, "reader@example.com");
  assert.equal(row!.page_url, "/daily");
  assert.deepEqual(await readFile(path.join(config.dataDir, "feedback-screenshots", row!.screenshot_key.slice(6))), file);
});

test("malformed multipart and screenshots above the existing backend limit are rejected", async () => {
  const bad = await uploadApp.inject({ method: "POST", url: "/api/site/feedback", headers: { "content-type": "multipart/form-data; boundary=missing" }, payload: Buffer.from("bad") });
  assert.equal(bad.statusCode, 400);
  const result = await upload(fakePng(8 * 1024 * 1024 + 1), "203.0.113.212");
  assert.equal(result.statusCode, 400);
  assert.match(result.json().detail, /8MB/);
  // Not a picture, whatever the browser says it is.
  const text = await upload(Buffer.from("not a picture at all"), "203.0.113.214");
  assert.equal(text.statusCode, 400);
  // A PNG signature before noise must fail decoding rather than be stored.
  const files = async () => (await readdir(path.join(config.dataDir, "feedback-screenshots")).catch(() => [])).length;
  const before = await files();
  const noise = await upload(fakePng(6 * 1024 * 1024), "203.0.113.216");
  assert.equal(noise.statusCode, 400);
  assert.match(noise.json().detail, /无法识别/);
  assert.equal(await files(), before, "nothing is stored");
});

test("a picture sent without a type (some phones do) is taken by its bytes", async () => {
  const file = await png(2048);
  const result = await upload(file, "203.0.113.215", "");
  assert.equal(result.statusCode, 201, result.body);
  const [row] = await sql`SELECT screenshot_key FROM feedback WHERE id = ${result.json().id}`;
  assert.match(row!.screenshot_key, /\.png$/);
});

// Each feedback owns its local screenshot: identical uploads must survive another feedback's erasure.
test("erasing one feedback preserves an identical screenshot on another feedback", async () => {
  const file = await png(4096);
  const first = await upload(file, "203.0.113.217");
  const second = await upload(file, "203.0.113.218");
  assert.equal(first.statusCode, 201);
  assert.equal(second.statusCode, 201);
  await eraseFeedback(first.json().id, "reader requested erasure", "test");
  const [row] = await sql`SELECT screenshot_key FROM feedback WHERE id = ${second.json().id}`;
  assert.deepEqual(await readFile(path.join(config.dataDir, "feedback-screenshots", row!.screenshot_key.slice(6))), file);
});

test("multipart retries reuse one screenshot and ID across both Host headers", async () => {
  const file = await png(1024);
  const form = new FormData();
  form.set("content", "漏洞报告：<script>alert(1)</script>");
  form.set("screenshot", new File([new Uint8Array(file)], "report.png", { type: "image/png" }));
  const request = new Request("http://local/api/site/feedback", { method: "POST", body: form });
  const payload = Buffer.from(await request.arrayBuffer());
  const before = (await readdir(path.join(config.dataDir, "feedback-screenshots"))).length;
  const post = (host: string) => uploadApp.inject({ method: "POST", url: "/api/site/feedback", remoteAddress: "203.0.113.219", headers: {
    host, "content-type": request.headers.get("content-type")!, "x-real-ip": "203.0.113.219", "user-agent": "Firefox",
  }, payload });
  const first = await post("primary.example");
  const retry = await post("compatible.example");
  assert.equal(first.statusCode, 201);
  assert.equal(retry.statusCode, 201);
  assert.equal(first.json().id, retry.json().id);
  assert.equal((await readdir(path.join(config.dataDir, "feedback-screenshots"))).length, before + 1);
});
