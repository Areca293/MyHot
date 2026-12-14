import { after, test } from "node:test";
import assert from "node:assert/strict";
import { ENGLISH, needsEnglish } from "@aihot/contracts/english";
import { buildApp } from "../apps/api/src/app.ts";
import { closeDb, sql } from "@aihot/backend/db";
import { upsertMaterial } from "@aihot/backend/content/materials";
import { translateChineseCopy } from "@aihot/backend/editorial/chinese";
import { processArticle } from "@aihot/backend/jobs/content";
import { stopBoss } from "@aihot/backend/jobs/queue";
import { backfillReaderReady } from "../packages/backend/src/publication/reader-copy.ts";
import { publishArticle } from "@aihot/backend/publication/publish";
import { analysisStep, englishCopy, SELECTING_SCORE, wantsEnglishCopy } from "./analysis-steps.ts";
import { pointModels, Reply, stub } from "./setup.ts";

const calls: { step: string; user: string; english?: boolean }[] = [];
const source = "edition-communities";
const bodyEn = "A research community released the public Atlas evaluation and published its scoring methodology.";
const bodyZh = "研究团队发布了 Atlas 的公开评测，同时公开了评分方法。团队表示正式版仍需验证。";
let translationBusy = false;
const model = await stub((_n, request) => {
  const { messages } = JSON.parse(request.body);
  const user = String(messages.at(-1).content);
  const input = user.startsWith('{"copies":') ? JSON.parse(user) as { copies: { id: string; title: string; summary: string | null; reason: string | null }[] } : null;
  let data;
  if (input) {
    calls.push({ step: "translate", user });
    if (translationBusy) return new Reply(429, { error: { message: "rate limit reached" } });
    data = { copies: input.copies.map((copy) => ({
      id: copy.id, title: "Atlas 公开评测发布",
      summary: copy.summary && "研究团队发布评测，并披露了评分方法。",
      reason: copy.reason && "评测提供了可复核的评分方法。",
    })) };
  } else {
    const step = analysisStep(request.body);
    const english = wantsEnglishCopy(request.body);
    calls.push({ step, user, english });
    data = step === "prefilter" ? { label: "PASS", reason: "Relevant" }
      : step === "score" ? { attentionScore: SELECTING_SCORE }
      : step === "structure" ? { scope: "single", category: "ai-models", tags: [], subjects: [],
        fact: { title: "Atlas evaluation", evidence: user.includes(bodyZh) ? "同时公开了评分方法" : "published its scoring methodology", conditions: [] } }
      : englishCopy(user.includes(bodyZh) ? "Atlas lab shares its evaluation" : "Atlas community publishes an evaluation");
  }
  return { choices: [{ message: { content: JSON.stringify(data) } }], usage: { prompt_tokens: 40, completion_tokens: 20 } };
});
pointModels(model.url);
const app = await buildApp();
after(async () => {
  await app.close();
  await model.close();
  await stopBoss();
  await closeDb();
});

const get = async (url: string) => {
  const res = await app.inject(url);
  assert.equal(res.statusCode, 200, res.body);
  return res.json();
};

test("current English goes out after one original writing pass and Chinese waits for its own current copy", { skip: !ENGLISH }, async () => {
  await sql`INSERT INTO sources (id, name, kind, tier, participation_mode, config, next_fetch_at)
    VALUES (${source}, '技术社区', 'rss', 'T1', 'editorial', '{"language":"zh"}', '2100-01-01')`;
  const make = async (slug: string, title: string, bodyText: string) => {
    const input = { sourceId: source, url: `https://example.org/${slug}`, title, bodyText, bodyStatus: "ok" as const,
      via: "fetch" as const, publishedAt: new Date(Date.now() - 3_600_000) };
    return { input, ...(await upsertMaterial(input)) };
  };
  const en = await make("community", "The evaluation published by the community", bodyEn);
  const zh = await make("lab", "Atlas 团队公布评测", bodyZh);
  assert.equal((await processArticle(en.articleId)).state, "pass");
  assert.equal((await translateChineseCopy()).deferred, true, "unprocessed current news takes precedence over localized copy");
  assert.equal((await processArticle(zh.articleId)).state, "pass");
  for (const { articleId } of [en, zh]) {
    const [p] = await sql`SELECT selected FROM publications WHERE article_id = ${articleId}`;
    assert.equal(p!.selected, false, "scoring alone cannot admit a pick");
    await publishArticle(articleId, { releasedAt: new Date(Date.now() - 60_000) });
  }
  const readiness = async () => {
    const [row] = await sql`SELECT zh_ready, en_ready FROM publications WHERE article_id = ${en.articleId}`;
    return { ...row };
  };
  assert.deepEqual(await readiness(), { zh_ready: false, en_ready: true });
  await sql`UPDATE publications SET zh_ready = NULL, en_ready = NULL WHERE article_id = ${en.articleId}`;
  assert.equal((await backfillReaderReady("")).count, 1);
  assert.deepEqual(await readiness(), { zh_ready: false, en_ready: true });
  assert.equal((await backfillReaderReady("")).count, 0);
  const writes = calls.filter((call) => call.step === "understand");
  assert.equal(writes.length, 2);
  assert.ok(writes.every((call) => call.english));
  assert.ok(writes.some((call) => call.user.includes(bodyEn) && call.user.includes("language hint: en")));
  assert.ok(writes.some((call) => call.user.includes(bodyZh) && call.user.includes("language hint: zh")));
  assert.equal(calls.filter((call) => call.step === "score").length, 4);
  const receipts = await sql<{ purpose: string; status: string }[]>`
    SELECT purpose, status FROM receipts WHERE subject LIKE ${`article:${en.articleId}@%`} OR subject LIKE ${`article:${zh.articleId}@%`}`;
  assert.ok(receipts.every((receipt) => receipt.status === "completed"));
  assert.equal(receipts.filter((receipt) => receipt.purpose === "understand_article").length, 2);
  assert.ok(receipts.every((receipt) => !receipt.purpose.startsWith("translate")));
  const [stored] = await sql`SELECT a.title, a.body_text, a.url, n.output->'fact'->>'evidence' AS evidence
    FROM articles a JOIN analyses n ON n.article_id = a.id WHERE a.id = ${zh.articleId}`;
  assert.deepEqual({ ...stored }, { title: zh.input.title, body_text: bodyZh, url: zh.input.url, evidence: "同时公开了评分方法" });
  const curated = (lang: string) => get(`/api/v1/items?lang=${lang}&limit=1`);
  const first = await curated("en");
  assert.equal(first.page.hasMore, true);
  assert.equal(first.items.length, 1);
  assert.ok(!needsEnglish(first.items[0].title) && !needsEnglish(first.items[0].source.name));
  const pending = await get(`/api/site/items/${en.articleId}`);
  assert.deepEqual(pending, { editionPending: true, id: en.articleId, availableLanguage: "en" });
  assert.equal((await curated("zh")).items.length, 0);
  assert.ok((await get("/api/v1/items?lang=en&q=atlas")).items.some((item: any) => item.id === en.articleId));
  const rss = await app.inject("/en/feed.xml");
  assert.ok(rss.body.includes(en.articleId) && !rss.body.includes("技术社区"));

  translationBusy = true;
  const deferred = await translateChineseCopy();
  assert.equal(deferred.deferred, true);
  assert.equal((await curated("en")).items.length, 1, "quota refusal affects only the Chinese edition");
  assert.equal((await curated("zh")).items.length, 0);
  translationBusy = false;
  assert.equal((await translateChineseCopy()).stored, 2);
  assert.deepEqual(await readiness(), { zh_ready: true, en_ready: true });
  const localized = await get("/api/site/timeline");
  assert.ok(localized.cards.some(({ item }: any) => item.id === en.articleId && needsEnglish(item.title)));
  assert.ok((await get("/api/v1/items?lang=zh&q=评分方法")).items.some((item: any) => item.id === en.articleId));

  await upsertMaterial({ ...en.input, bodyText: bodyEn + " A correction changes the scoring method." });
  const revised = await get(`/api/site/en/items/${en.articleId}`);
  assert.deepEqual(revised, { editionPending: true, id: en.articleId, availableLanguage: null });
  assert.ok(!(await get("/api/v1/items?lang=en&q=atlas")).items.some((item: any) => item.id === en.articleId));
  await sql`INSERT INTO editorial_overrides (article_id, visibility) VALUES (${zh.articleId}, 'withdrawn') ON CONFLICT DO NOTHING`;
  await publishArticle(zh.articleId);
  assert.equal((await app.inject(`/api/site/en/items/${zh.articleId}`)).statusCode, 410);
  assert.equal((await curated("en")).items.length, 0);
});
