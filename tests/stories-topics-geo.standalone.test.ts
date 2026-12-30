// Engine-pure standalone tests for Phase B Topics, Multi-Source Stories Archive, Link Graph & Bilingual GEO:
// - /zh/stories & /stories SSR pagination, JSON-LD, hreflang reciprocity, redirects & cache eviction;
// - Expanded entity/tag topics in industry/topics.json & /zh/topics directory visibility independent of search indexing;
// - Homepage SSR Organization.sameAs without deprecated JSON-LD and clean original UI on existing pages;
// - Deterministic mentions expansion (Agent, MCP, Coding, RAG + registered hubs only);
// - Bilingual /zh/llms.txt & /llms.txt dynamic discovery.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { after, before, test } from "node:test";
import * as cheerio from "cheerio";
import { ENGLISH } from "@aihot/contracts/english";
import { originCacheKey, pageCacheKey, shouldEvictPath } from "@aihot/contracts/http-cache";
import { isApiOwned, resolveRedirect } from "@aihot/contracts/http-policy";
import { builtinMentionTargets, linkMentions, prepareMentionLookup, withoutSharedNames } from "@aihot/contracts/mentions";
import { MCP_TOOLS } from "@aihot/contracts/mcp";
import type { StoriesArchiveResponse, TopicPage, TopicsResponse } from "@aihot/contracts/site";
import { ENTITIES } from "@aihot/industry/taxonomy";
import { TOPIC_EN } from "@aihot/industry/english";
import { llmsTxt, llmsTxtEn } from "@aihot/backend/publication/llms";
import { SITE } from "@aihot/site";
import { fakeApi, feedItem, FIXTURE_AT, startWebServer, type WebServer } from "../apps/web/tests/web-server.ts";

function makeStoriesPage(page: number, locale: "zh" | "en"): StoriesArchiveResponse | null {
  if (page < 1 || page > 2) return null;
  const en = locale === "en";
  return {
    page,
    pageCount: 2,
    pageSize: 30,
    total: 32,
    latestAt: FIXTURE_AT,
    entries: page === 1
      ? [
          {
            publicId: "11111111-1111-4111-8111-111111111111",
            title: en ? "OpenAI releases next reasoning series" : "OpenAI 发布新一代推理模型",
            summary: en ? "Multiple independent sources confirmed the rollout and benchmark results." : "多家独立信源报道发布与实测结果。",
            status: "active",
            sourceCount: 5,
            reportCount: 8,
            firstReportAt: FIXTURE_AT,
            latestAt: FIXTURE_AT,
            topics: [{ slug: "openai", name: en ? "OpenAI / ChatGPT" : "OpenAI / ChatGPT" }],
          },
          {
            publicId: "22222222-2222-4222-8222-222222222222",
            title: en ? "Anthropic updates Claude coding tools" : "Anthropic 更新 Claude 编程工具",
            summary: en ? "New workflow integrations across IDEs." : "覆盖主流开发工具的工作流更新。",
            status: "watching",
            sourceCount: 3,
            reportCount: 4,
            firstReportAt: FIXTURE_AT,
            latestAt: FIXTURE_AT,
            topics: [{ slug: "anthropic", name: en ? "Anthropic / Claude" : "Anthropic / Claude" }],
          },
        ]
      : [
          {
            publicId: "33333333-3333-4333-8333-333333333333",
            title: en ? "Earlier multi-source milestone" : "更早期的多信源事件",
            summary: en ? "Archive page 2 summary." : "归档第二页事件摘要。",
            status: "settled",
            sourceCount: 2,
            reportCount: 2,
            firstReportAt: FIXTURE_AT,
            latestAt: FIXTURE_AT,
            topics: [],
          },
        ],
  };
}

const topicsFixture: TopicsResponse = {
  groups: [
    { key: "company", name: "公司与模型", blurb: "公司动态" },
    { key: "field", name: "技术方向", blurb: "技术方向" },
    { key: "genre", name: "内容类型", blurb: "内容类型" },
  ],
  topics: [
    { slug: "openai", name: "OpenAI / ChatGPT", group: "company", definition: "OpenAI news", brand: null, total: 60, recent: 10, indexable: true, latest: { id: "a1", title: "OpenAI update", at: FIXTURE_AT } },
    { slug: "bytedance", name: "字节跳动 / 豆包", group: "company", definition: "ByteDance news", brand: null, total: 4, recent: 1, indexable: false, latest: { id: "a2", title: "Thin hub item", at: FIXTURE_AT } },
    { slug: "papers", name: "论文研究", group: "genre", definition: "Papers", brand: null, total: 0, recent: 0, indexable: false, latest: null },
    { slug: "rag", name: "RAG 检索增强", group: "field", definition: "RAG news", brand: null, total: 25, recent: 3, indexable: true, latest: { id: "a3", title: "RAG update", at: FIXTURE_AT } },
  ],
};

let web: WebServer;

const api = fakeApi((url, res) => {
  const locale: "zh" | "en" = url.pathname.startsWith("/api/site/zh/") ? "zh" : "en";
  const path = url.pathname.replace(/^\/api\/site\/zh\//, "/api/site/");
  if (path === "/api/site/stories") {
    const page = Number(url.searchParams.get("page") ?? "1");
    if (page > 2) {
      res.statusCode = 307;
      res.setHeader("Location", `${url.pathname}?page=2`);
      return { mergedInto: "2" };
    }
    return makeStoriesPage(page, locale) ?? undefined;
  }
  if (path === "/api/site/topics") return topicsFixture;
  const topicMatch = /^\/api\/site\/topics\/([^/]+)$/.exec(path);
  if (topicMatch) {
    const slug = topicMatch[1]!;
    const topic: TopicPage = {
      topic: { slug, name: slug === "openai" ? "OpenAI / ChatGPT" : slug, group: "company", groupName: "公司与模型", definition: "Topic def", brand: null, total: 55, recent: 8, poolTotal: 70, indexable: true, latest: { title: "Update", at: FIXTURE_AT } },
      modules: {},
      items: [],
      tagTopics: {},
      page: 1,
      pageCount: 1,
      pageSize: 20,
    };
    return topic;
  }
  if (path === "/api/site/timeline") {
    const it1 = feedItem({
      id: "home-card-1",
      title: locale === "en" ? "OpenAI releases reasoning model" : "OpenAI 发布新推理模型",
      tags: ["模型发布", "Agent", "OpenAI"],
    });
    const it2 = feedItem({
      id: "home-card-2",
      title: locale === "en" ? "Single source note" : "单信源报道",
      tags: ["RAG"],
    });
    return {
      filters: { channel: "all", category: null, tag: null },
      cards: [
        { key: it1.id, anchorAt: FIXTURE_AT, item: it1, group: null },
        { key: it2.id, anchorAt: FIXTURE_AT, item: it2, group: null },
      ],
      nextCursor: "cursor-next",
      hot: null,
      dayCounts: { "2026-10-04": 2 },
    };
  }
  return undefined;
});

before(async () => { web = await startWebServer(api); });
after(async () => { await web?.stop(); });

function structured($: cheerio.CheerioAPI): Array<Record<string, unknown>> {
  return $('script[type="application/ld+json"]').toArray().flatMap((node) => JSON.parse($(node).text()));
}

test("/zh/stories and /stories render indexable page 1 with CollectionPage+ItemList+hreflang, noindex page 2+, and canonical redirects", async () => {
  const zh1Res = await fetch(`${web.origin}/zh/stories`);
  assert.equal(zh1Res.status, 200);
  assert.match(zh1Res.headers.get("cache-control") ?? "", /s-maxage=(?:29\d|300)\b/);
  const $zh1 = cheerio.load(await zh1Res.text());
  assert.ok(!($zh1('meta[name="robots"]').attr("content") ?? "").includes("noindex"), "/zh/stories page 1 must be indexable");
  assert.equal($zh1('a[href="/zh/story/11111111-1111-4111-8111-111111111111"]').length, 1);
  assert.equal($zh1('a[href="/zh/topics/openai"]').length, 1);
  assert.equal($zh1('a[href="/zh/stories/page/2"]').length >= 1, true, "page 1 links to page 2");
  const zh1Ld = structured($zh1);
  const collection = zh1Ld.find((n) => n["@type"] === "CollectionPage") as Record<string, any> | undefined;
  assert.ok(collection, "/zh/stories page 1 must emit CollectionPage JSON-LD");
  assert.equal(collection.mainEntity?.["@type"], "ItemList");
  assert.equal(collection.mainEntity?.numberOfItems, 2);
  assert.equal(collection.mainEntity?.itemListElement?.[0]?.url, `${web.origin}/zh/story/11111111-1111-4111-8111-111111111111`);

  // Page 2+ is noindex, follow, caps shared cache at 60s, and omits hreflang & CollectionPage.
  const zh2Res = await fetch(`${web.origin}/zh/stories/page/2`);
  assert.equal(zh2Res.status, 200);
  assert.match(zh2Res.headers.get("cache-control") ?? "", /s-maxage=(?:5\d|60)\b/);
  const $zh2 = cheerio.load(await zh2Res.text());
  assert.equal($zh2('meta[name="robots"]').attr("content"), "noindex, follow");
  assert.equal($zh2('link[rel="alternate"][hreflang]').length, 0);
  assert.equal(structured($zh2).find((n) => n["@type"] === "CollectionPage"), undefined);

  // /zh/stories/page/1 -> 308 /stories; past-end -> 307 /zh/stories/page/2
  const page1Redirect = await fetch(`${web.origin}/zh/stories/page/1`, { redirect: "manual" });
  assert.equal(page1Redirect.status, 308);
  assert.equal(page1Redirect.headers.get("location"), "/zh/stories");
  const pastRedirect = await fetch(`${web.origin}/zh/stories/page/5`, { redirect: "manual" });
  assert.equal(pastRedirect.status, 307);
  assert.equal(pastRedirect.headers.get("location"), "/zh/stories/page/2");

  // Trailing slash & case canonicalization
  assert.equal(resolveRedirect("/ZH/STORIES/", "")?.location, "/zh/stories");
  assert.equal(resolveRedirect("/ZH/STORIES/PAGE/2/", "")?.location, "/zh/stories/page/2");

  // Cache eviction & key normalization
  assert.equal(shouldEvictPath("/zh/stories", "stories"), true);
  assert.equal(shouldEvictPath("/zh/stories/page/2", "stories"), true);
  assert.equal(shouldEvictPath("/stories", "stories"), true);
  assert.equal(shouldEvictPath("/api/site/zh/stories", "stories"), true);
  assert.equal(shouldEvictPath("/zh/stories", "lists"), true);
  assert.equal(shouldEvictPath("/zh/daily", "stories"), false);
  assert.equal(originCacheKey("/api/site/stories", "?page=2&utm_source=x"), "/api/site/stories?page=2");
  assert.equal(pageCacheKey("/zh/stories", "?utm_source=x"), "/zh/stories");
  assert.equal(originCacheKey("/llms.txt", "?v=1"), "/llms.txt");

  if (ENGLISH) {
    const en1Res = await fetch(`${web.origin}/stories`);
    assert.equal(en1Res.status, 200);
    const $en1 = cheerio.load(await en1Res.text());
    assert.ok(!($en1('meta[name="robots"]').attr("content") ?? "").includes("noindex"));
    assert.equal($en1('a[href="/story/11111111-1111-4111-8111-111111111111"]').length, 1);
    assert.equal($zh1('link[rel="alternate"][hreflang="en"]').attr("href"), `${web.origin}/stories`);
    assert.equal($en1(`link[rel="alternate"][hreflang="zh-Hans"]`).attr("href"), `${web.origin}/zh/stories`);
    assert.equal(resolveRedirect("/ZH/STORIES/PAGE/2/", "")?.location, "/zh/stories/page/2");
    const enPage1Redirect = await fetch(`${web.origin}/stories/page/1`, { redirect: "manual" });
    assert.equal(enPage1Redirect.status, 308);
    assert.equal(enPage1Redirect.headers.get("location"), "/stories");
  }
});

test("expanded industry/topics.json covers all ENTITIES + RAG/search and /zh/topics shows populated topics independently of indexing", async () => {
  const pack = JSON.parse(readFileSync(new URL("../industry/topics.json", import.meta.url), "utf8")) as {
    topics: Array<{ slug: string; entityId?: string; tags?: string[] }>;
  };
  const slugs = new Set(pack.topics.map((t) => t.slug));
  const entityIds = new Set(pack.topics.map((t) => t.entityId).filter(Boolean));
  for (const id of Object.keys(ENTITIES)) {
    assert.ok(entityIds.has(id), `entity ${id} must have a topic in industry/topics.json`);
  }
  assert.ok(slugs.has("rag") && slugs.has("search"), "RAG and search tags must have field topics");
  for (const t of pack.topics) {
    assert.ok(TOPIC_EN[t.slug]?.name && TOPIC_EN[t.slug]?.definition, `TOPIC_EN must define ${t.slug}`);
  }

  // A small topic has a visible link but stays out of the structured list of indexable URLs.
  const res = await fetch(`${web.origin}/zh/topics`);
  assert.equal(res.status, 200);
  const $ = cheerio.load(await res.text());
  assert.equal($('a[href="/zh/topics/openai"]').length, 1);
  assert.equal($('a[href="/zh/topics/rag"]').length, 1);
  assert.equal($('a[href="/zh/topics/bytedance"]').length, 1);
  assert.equal($('a[href="/zh/topics/papers"]').length, 0);
  const collection = structured($).find(n => n["@type"] === "CollectionPage") as Record<string, any>;
  assert.equal(collection.mainEntity.numberOfItems, 2);
  assert.ok(!JSON.stringify(collection.mainEntity).includes("/topics/bytedance"));
  assert.equal($("#topics-genre").length, 0, "empty topic group must not render");
});

test("homepage renders Organization.sameAs without deprecated JSON-LD and keeps original clean UI on existing pages", async () => {
  const res = await fetch(`${web.origin}/zh`);
  assert.equal(res.status, 200);
  const $ = cheerio.load(await res.text());
  const ld = structured($);
  const org = ld.find((n) => n["@type"] === "Organization") as Record<string, any> | undefined;
  assert.ok(org, "homepage must emit Organization JSON-LD");
  if (SITE.github) {
    assert.ok(Array.isArray(org.sameAs) && org.sameAs.includes(SITE.github), "Organization.sameAs must include SITE.github");
  }
  const website = ld.find((n) => n["@type"] === "WebSite") as Record<string, any> | undefined;
  assert.equal("potentialAction" in (website ?? {}), false, "must not emit deprecated WebSite SearchAction");
  assert.equal(ld.some((n) => n["@type"] === "FAQPage"), false, "must not emit deprecated FAQPage JSON-LD");

  // Existing homepage UI stays untouched: original H1, no extra evergreen hub nav, no card topic/story pills, no FeedEnd archive block.
  assert.equal($("h1").text().trim(), "精选");
  assert.equal($('nav[aria-label="常青栏目索引"]').length, 0);
  assert.equal($('article[data-item-id="home-card-1"] a[href^="/zh/topics/"]').length, 0);
  assert.equal($('article[data-item-id="home-card-1"] a[href^="/zh/story/"]').length, 0);
  assert.equal($('main a[href="/zh/stories"]').length, 0);

  // Topic pages stay untouched without injected reset-tracker header pills.
  const openaiRes = await fetch(`${web.origin}/zh/topics/openai`);
  const $openai = cheerio.load(await openaiRes.text());
  assert.equal($openai('main a[href="/codex-reset"]').length, 0);
});

test("deterministic mentions expand cleanly to field topics while respecting perText density", () => {
  const topicSlugs = new Set(["agent", "mcp", "coding", "rag"]);
  const targets = builtinMentionTargets({ topicSlugs });
  assert.deepEqual(targets.map((t) => t.href).sort(), ["/topics/agent", "/topics/coding", "/topics/mcp", "/topics/rag"]);

  const prepared = withoutSharedNames(targets);
  const lookup = prepareMentionLookup(prepared);
  const text = "新框架支持 MCP 协议、RAG 检索、Vibe Coding 与 AI Agent 编排说明。";
  const runs = linkMentions([text], lookup([text]), 3)[0]!;
  const links = runs.filter((r): r is { text: string; href: string } => typeof r !== "string");
  assert.equal(links.length, 3, "respects perText = 3 density limit");
  assert.deepEqual(links.map((l) => l.href), ["/topics/mcp", "/topics/rag", "/topics/coding"]);
});

test("bilingual llms.txt and /llms.txt cover evergreen routes cleanly", () => {
  const baseOpts = {
    hasDailies: true,
    hasWeekly: true,
    hasMonthly: true,
    topics: [{ slug: "openai", name: "OpenAI / ChatGPT", definition: "GPT 与 ChatGPT 动态" }],
    tools: MCP_TOOLS.map((t) => t.name),
    modules: { api: [], pace: [], pages: [], topics: [], access: [], guideClients: [], ways: [] },
  };
  const ossZh = llmsTxt({ ...baseOpts, registered: [] });
  assert.ok(ossZh.includes("/zh/stories"), "ZH llms.txt must list /zh/stories");
  assert.ok(ossZh.includes("/zh/daily/archive"), "ZH llms.txt must list /zh/daily/archive");

  if (ENGLISH) {
    assert.equal(isApiOwned("/llms.txt"), true, "/llms.txt must route to api process");
    const ossEn = llmsTxtEn({ ...baseOpts, registered: [] });
    assert.ok(ossEn.includes("/stories"));
    assert.ok(ossEn.includes("/topics/openai"));
    assert.ok(ossEn.includes("/feed.xml"));
    assert.ok(ossEn.includes("/api/v1/agent/latest"));
    assert.ok(ossEn.includes("/sitemaps/news.xml"));
    // The topics line describes the site's own topics, not the AI subject (open-source #673).
    assert.ok(ossEn.includes(`/topics): ${ENGLISH.topicsTitle} (1 indexed hubs listed below).`));
  }
});
