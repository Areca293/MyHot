// Standalone unit and SSR tests for modules/prompts (no PostgreSQL required).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { after, before, test } from "node:test";
import * as cheerio from "cheerio";
import { pageCacheKey, shouldEvictPath } from "@aihot/contracts/http-cache";
import { resolveRedirect } from "@aihot/contracts/http-policy";
import { L } from "@aihot/contracts/i18n";
import { mcpToolName } from "@aihot/contracts/mcp";
import { defineModule } from "@aihot/contracts/modules";
import { TOPIC_EN } from "@aihot/industry/english";
import { fakeApi, startWebServer, type WebServer } from "../../../apps/web/tests/web-server.ts";
import { isDublinSlot } from "../backend/curation.ts";
import { promptsModule } from "../module.ts";
import {
  findPromptTemplate,
  PROMPT_AUDIENCE_META,
  PROMPT_KIND_META,
  PROMPT_KINDS,
  PROMPT_SCENARIO_LIST,
  PROMPT_TEMPLATES,
  RELATED_TOPIC_LABELS,
} from "../catalog.ts";
import {
  buildDownloadMarkdown,
  exampleValuesFor,
  extractPlaceholders,
  filterPromptTemplates,
  renderPromptTemplate,
} from "../render.ts";
import { catalogTemplateToInput, validatePromptTemplateInput } from "../schema.ts";

const CJK_RE = /[\u3400-\u9fff\uf900-\ufaff\u3000-\u303f\uff00-\uffef]/;
const TOPICS_PACK = JSON.parse(
  readFileSync(new URL("../../../industry/topics.json", import.meta.url), "utf8"),
) as { topics: Array<{ slug: string; name: string }> };
const TOPICS_BY_SLUG = new Map(TOPICS_PACK.topics.map((t) => [t.slug, t.name]));

test("catalog integrity: unique slugs, bilingual coverage, variable parity, and valid industry topics", () => {
  assert.ok(PROMPT_TEMPLATES.length >= 14 && PROMPT_TEMPLATES.length <= 16, `expected 14-16 templates, got ${PROMPT_TEMPLATES.length}`);

  const slugs = new Set<string>();
  const kindsSeen = new Set<string>();
  const audiencesSeen = new Set<string>();

  for (const tpl of PROMPT_TEMPLATES) {
    assert.match(tpl.slug, /^[a-z0-9]+(?:-[a-z0-9]+)*$/, `invalid slug: ${tpl.slug}`);
    assert.equal(slugs.has(tpl.slug), false, `duplicate slug: ${tpl.slug}`);
    slugs.add(tpl.slug);

    kindsSeen.add(tpl.kind);
    audiencesSeen.add(tpl.audience);

    assert.ok(tpl.title.zh.trim().length > 0 && tpl.title.en.trim().length > 0, `${tpl.slug} title`);
    assert.ok(tpl.summary.zh.trim().length > 0 && tpl.summary.en.trim().length > 0, `${tpl.slug} summary`);
    assert.ok(tpl.modelFit.zh.trim().length > 0 && tpl.modelFit.en.trim().length > 0, `${tpl.slug} modelFit`);
    assert.ok(tpl.body.zh.trim().length > 0 && tpl.body.en.trim().length > 0, `${tpl.slug} body`);
    assert.match(tpl.filename, /^[A-Za-z0-9._-]+\.md$/, `${tpl.slug} filename`);
    assert.ok(tpl.scenarios.length >= 1, `${tpl.slug} scenarios`);
    assert.ok(tpl.tips.length >= 2, `${tpl.slug} tips`);
    assert.ok(tpl.variables.length >= 2, `${tpl.slug} variables`);
    assert.ok(tpl.relatedTopics.length >= 1, `${tpl.slug} relatedTopics`);

    // Every seed template passes the V2 Zod validator.
    const check = validatePromptTemplateInput(catalogTemplateToInput(tpl, 10));
    assert.equal(check.ok, true, `${tpl.slug} failed V2 schema: ${check.ok ? "" : check.errors.join("; ")}`);

    // English copy must not leak Chinese characters or fullwidth CJK punctuation.
    for (const [field, value] of [
      ["title.en", tpl.title.en],
      ["summary.en", tpl.summary.en],
      ["modelFit.en", tpl.modelFit.en],
      ["body.en", tpl.body.en],
      ...tpl.tips.map((tip, idx) => [`tips[${idx}].en`, tip.en] as const),
      ...tpl.scenarios.map((s) => [`scenarios[${s.key}].en`, s.label.en] as const),
    ] as const) {
      assert.equal(CJK_RE.test(value), false, `${tpl.slug}.${field} contains CJK: ${value}`);
    }

    const declaredKeys = tpl.variables.map((v) => v.key);
    assert.equal(new Set(declaredKeys).size, declaredKeys.length, `${tpl.slug} duplicate variable key`);
    const zhVars = extractPlaceholders(tpl.body.zh);
    const enVars = extractPlaceholders(tpl.body.en);
    assert.deepEqual([...zhVars].sort(), [...declaredKeys].sort(), `${tpl.slug} zh placeholders mismatch`);
    assert.deepEqual([...enVars].sort(), [...declaredKeys].sort(), `${tpl.slug} en placeholders mismatch`);

    for (const topicSlug of tpl.relatedTopics) {
      assert.ok(TOPICS_BY_SLUG.has(topicSlug), `${tpl.slug} references unknown topic "${topicSlug}"`);
      const label = RELATED_TOPIC_LABELS[topicSlug];
      assert.ok(label, `RELATED_TOPIC_LABELS missing "${topicSlug}"`);
      assert.equal(label.zh, TOPICS_BY_SLUG.get(topicSlug), `zh label mismatch for topic "${topicSlug}"`);
      assert.equal(label.en, TOPIC_EN[topicSlug]?.name, `en label mismatch for topic "${topicSlug}"`);
    }
  }

  for (const kind of PROMPT_KINDS) {
    assert.ok(kindsSeen.has(kind), `catalog missing kind "${kind}"`);
    assert.equal(CJK_RE.test(PROMPT_KIND_META[kind].label.en), false);
    assert.equal(CJK_RE.test(PROMPT_KIND_META[kind].short.en), false);
  }
  for (const audience of ["general", "builder", "both"] as const) {
    assert.ok(audiencesSeen.has(audience), `catalog missing audience "${audience}"`);
    assert.equal(CJK_RE.test(PROMPT_AUDIENCE_META[audience].label.en), false);
  }
  for (const scenario of PROMPT_SCENARIO_LIST) {
    assert.equal(CJK_RE.test(scenario.label.en), false);
  }
});

test("schema validator enforces slug format, placeholder parity, and industry topics", () => {
  const validBase = catalogTemplateToInput(PROMPT_TEMPLATES[0]!, 10);
  assert.equal(validatePromptTemplateInput(validBase).ok, true);

  // Invalid slug
  const badSlug = validatePromptTemplateInput({ ...validBase, slug: "Bad_Slug!" });
  assert.equal(badSlug.ok, false);

  // Undeclared placeholder in English body
  const undeclared = validatePromptTemplateInput({
    ...validBase,
    body: { ...validBase.body, en: `${validBase.body.en}\n{{ghost_var}}` },
  });
  assert.equal(undeclared.ok, false);
  assert.ok(!undeclared.ok && undeclared.errors.some((e) => e.includes("ghost_var")));

  // Declared variable unused in Chinese body
  const unused = validatePromptTemplateInput({
    ...validBase,
    variables: [
      ...validBase.variables,
      {
        key: "extra_unused",
        label: { zh: "多余", en: "Unused" },
        placeholder: { zh: "占位", en: "Placeholder" },
        example: { zh: "示例", en: "Example" },
      },
    ],
  });
  assert.equal(unused.ok, false);
  assert.ok(!unused.ok && unused.errors.some((e) => e.includes("extra_unused")));

  // Unknown industry topic
  const badTopic = validatePromptTemplateInput({
    ...validBase,
    relatedTopics: ["definitely-not-an-industry-topic"],
  });
  assert.equal(badTopic.ok, false);
});

test("renderPromptTemplate substitutes placeholders cleanly and tracks missing slots", () => {
  const tpl = findPromptTemplate("workplace-writing-polish")!;
  const empty = renderPromptTemplate(tpl, {}, "zh");
  assert.equal(empty.filledCount, 0);
  assert.equal(empty.missingCount, tpl.variables.length);
  assert.ok(empty.text.includes("{{draft}}"));

  const examples = exampleValuesFor(tpl, "en");
  const full = renderPromptTemplate(tpl, examples, "en");
  assert.equal(full.missingCount, 0);
  assert.equal(full.filledCount, tpl.variables.length);
  assert.equal(full.text.includes("{{"), false);

  const md = buildDownloadMarkdown(tpl, examples, "en");
  assert.ok(md.trim().length > 50);
  assert.equal(md.includes("{{"), false);
});

test("isDublinSlot handles winter (GMT) and summer (IST) Europe/Dublin times", () => {
  // Winter (January): Dublin = UTC+0 -> 05:30 UTC is 05:30 Dublin
  assert.equal(isDublinSlot(new Date("2026-01-14T05:30:00Z"), 5, 30), true);
  assert.equal(isDublinSlot(new Date("2026-01-14T04:30:00Z"), 5, 30), false);
  // Summer (July): Dublin = UTC+1 -> 04:30 UTC is 05:30 Dublin
  assert.equal(isDublinSlot(new Date("2026-07-15T04:30:00Z"), 5, 30), true);
  assert.equal(isDublinSlot(new Date("2026-07-15T05:30:00Z"), 5, 30), false);
  // Sunday 06:00 Dublin
  assert.equal(isDublinSlot(new Date("2026-01-18T06:00:00Z"), 6, 0), true);
  assert.equal(isDublinSlot(new Date("2026-07-19T05:00:00Z"), 6, 0), true);
});

test("defineModule supports bilingual admin nav labels, groups, and badge keys while rejecting empty nav", () => {
  const adminPage = promptsModule.pages?.find((p) => "admin" in p && p.admin);
  assert.ok(adminPage && !("layout" in adminPage));
  assert.deepEqual(adminPage.nav, L("提示词模板", "Prompt templates"));
  assert.equal(adminPage.navGroup, "content");
  assert.equal(adminPage.navCountKey, "prompts-proposals");

  assert.doesNotThrow(() =>
    defineModule({
      name: "demo-string-nav",
      pages: [{ path: "demo", file: "web/routes/admin.tsx", admin: true, nav: "Demo" }],
    }),
  );
  assert.throws(() =>
    defineModule({
      name: "demo-empty-nav",
      pages: [{ path: "demo", file: "web/routes/admin.tsx", admin: true, nav: "   " }],
    }),
  );
  assert.throws(() =>
    defineModule({
      name: "demo-partial-phrase",
      pages: [{ path: "demo", file: "web/routes/admin.tsx", admin: true, nav: L("演示", "  ") }],
    }),
  );
});

test("shared HTTP cache key, module invalidation scope, and canonical redirect rules cover /prompts routes", () => {
  assert.equal(
    pageCacheKey("/prompts", "?q=agent&audience=builder&utm_source=newsletter&fbclid=123"),
    "/prompts?audience=builder&q=agent",
  );
  assert.equal(pageCacheKey("/zh/prompts", "?kind=system&from=timeline"), "/zh/prompts?kind=system");
  assert.equal(resolveRedirect("/prompts/", "")?.location, "/prompts");
  assert.equal(resolveRedirect("/PROMPTS/", "")?.location, "/prompts");
  assert.equal(resolveRedirect("/prompts/AGENTS-MD-BLUEPRINT/", "")?.location, "/prompts/agents-md-blueprint");
  assert.equal(resolveRedirect("/zh/prompts/AGENTS-MD-BLUEPRINT/", "")?.location, "/zh/prompts/agents-md-blueprint");

  assert.equal(shouldEvictPath("/prompts", "module:prompts"), true);
  assert.equal(shouldEvictPath("/zh/prompts/agents-md-blueprint", "module:prompts"), true);
  assert.equal(shouldEvictPath("/api/v1/prompts", "module:prompts"), true);
  assert.equal(shouldEvictPath("/api/v1/agent/prompts", "module:prompts"), true);
  assert.equal(shouldEvictPath("/sitemap.xml", "module:prompts"), true);
  assert.equal(shouldEvictPath("/llms.txt", "module:prompts"), true);
  assert.equal(shouldEvictPath("/items/abc123", "module:prompts"), false);
});

let web: WebServer;
before(async () => {
  web = await startWebServer(
    fakeApi((url, res) => {
      if (url.pathname === "/api/v1/prompts") {
        const items = filterPromptTemplates(PROMPT_TEMPLATES, {
          kind: url.searchParams.get("kind") as never,
          audience: url.searchParams.get("audience") as never,
          scenario: url.searchParams.get("scenario"),
          q: url.searchParams.get("q"),
        });
        return { items, total: items.length, revision: "fixture-v2" };
      }
      const match = /^\/api\/v1\/prompts\/([^/]+)$/.exec(url.pathname);
      if (match) {
        const tpl = findPromptTemplate(decodeURIComponent(match[1]!));
        if (!tpl) {
          res.statusCode = 404;
          return { code: "not_found" };
        }
        const related = PROMPT_TEMPLATES.filter((x) => x.slug !== tpl.slug && x.kind === tpl.kind).slice(0, 4);
        return { item: tpl, related, revision: `fixture-${tpl.slug}` };
      }
      return undefined;
    }),
  );
});
after(async () => {
  await web?.stop();
});

async function fetchHtml(path: string, expectedStatus = 200) {
  const res = await fetch(`${web.origin}${path}`);
  assert.equal(res.status, expectedStatus, `${path}: expected ${expectedStatus}, got ${res.status}\n${web.logs()}`);
  return cheerio.load(await res.text());
}

test("web SSR renders bilingual /prompts and /prompts/:slug, 404s unknown slugs, and mounts sidebar, /more, and /agent entries", async () => {
  const sampleSlug = "agents-md-blueprint";
  const toolName = mcpToolName("get_prompts");

  const $enIndex = await fetchHtml("/prompts", 200);
  const $zhIndex = await fetchHtml("/zh/prompts", 200);
  assert.equal($enIndex("html").attr("lang"), "en");
  assert.equal($zhIndex("html").attr("lang"), "zh-CN");
  assert.equal($enIndex("link[rel=canonical]").attr("href"), `${web.origin}/prompts`);
  assert.equal($zhIndex("link[rel=canonical]").attr("href"), `${web.origin}/zh/prompts`);
  assert.equal($enIndex('link[rel=alternate][hreflang="zh-Hans"]').attr("href"), `${web.origin}/zh/prompts`);
  assert.equal($enIndex('link[rel=alternate][hreflang="en"]').attr("href"), `${web.origin}/prompts`);

  const enIndexCopy = $enIndex("main").clone();
  enIndexCopy.find('nav[aria-label="Language"]').remove();
  assert.equal(CJK_RE.test(enIndexCopy.text()), false, "English /prompts main content must have no CJK");
  assert.equal($enIndex("h1").text().trim(), "Prompt & Agent Library");
  assert.equal($zhIndex("h1").text().trim(), "提示词与模板库");
  assert.ok(enIndexCopy.text().includes("AGENTS.md"));
  assert.equal($zhIndex("main article button[aria-label='复制']").length, 0);
  assert.equal($enIndex("main article button[aria-label='Copy']").length, 0);
  assert.equal($enIndex("#prompts-search").attr("type"), "text");

  const $filtered = await fetchHtml("/prompts?audience=builder&kind=agent-config", 200);
  assert.equal($filtered("meta[name=robots]").attr("content"), "noindex, follow");
  assert.equal($filtered("main article").length, 3);

  const $enDetail = await fetchHtml(`/prompts/${sampleSlug}`, 200);
  const $zhDetail = await fetchHtml(`/zh/prompts/${sampleSlug}`, 200);
  const enDetailCopy = $enDetail("main").clone();
  enDetailCopy.find('nav[aria-label="Language"]').remove();
  assert.equal(CJK_RE.test(enDetailCopy.text()), false, "English /prompts/:slug main content must have no CJK");
  assert.ok(enDetailCopy.text().includes("{{project_name}}"));
  assert.ok($enDetail('main a[href="/topics/coding-agents"]').length >= 1);
  assert.ok($zhDetail('main a[href="/zh/topics/coding-agents"]').length >= 1);

  await fetchHtml("/prompts/definitely-unknown-slug", 404);
  await fetchHtml("/zh/prompts/definitely-unknown-slug", 404);

  assert.ok($zhIndex("aside").text().includes("知识"));
  assert.ok($enIndex("aside").text().includes("Knowledge"));

  const $zhMore = await fetchHtml("/zh/more", 200);
  const $enMore = await fetchHtml("/more", 200);
  assert.ok($zhMore('main a[href="/zh/prompts"]').text().includes("提示词与模板"));
  assert.ok($enMore('main a[href="/prompts"]').text().includes("Prompts"));

  const $zhAgent = await fetchHtml("/zh/agent", 200);
  const $enAgent = await fetchHtml("/agent", 200);
  assert.ok($zhAgent("main").text().includes(toolName));
  assert.ok($enAgent("main").text().includes(toolName));
});
