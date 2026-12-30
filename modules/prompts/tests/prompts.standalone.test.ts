import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { after, before, test } from "node:test";
import * as cheerio from "cheerio";
import Fastify from "fastify";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { pageCacheKey } from "@aihot/contracts/http-cache";
import { resolveRedirect } from "@aihot/contracts/http-policy";
import { mcpToolName } from "@aihot/contracts/mcp";
import { TOPIC_EN } from "@aihot/industry/english";
import { installModules, serverModules } from "@aihot/backend/modules";
import { registerAgent } from "../../../apps/api/src/routes/agent.ts";
import { registerMcp } from "../../../apps/api/src/routes/mcp.ts";
import { fakeApi, startWebServer, type WebServer } from "../../../apps/web/tests/web-server.ts";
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
import { GET_PROMPTS_INPUT, promptsServer } from "../server.ts";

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

    // Variable definitions must match every {{var}} placeholder in both Chinese and English bodies.
    const declaredKeys = tpl.variables.map((v) => v.key);
    assert.equal(new Set(declaredKeys).size, declaredKeys.length, `${tpl.slug} duplicate variable key`);
    const zhVars = extractPlaceholders(tpl.body.zh);
    const enVars = extractPlaceholders(tpl.body.en);
    assert.deepEqual([...zhVars].sort(), [...declaredKeys].sort(), `${tpl.slug} zh placeholders mismatch`);
    assert.deepEqual([...enVars].sort(), [...declaredKeys].sort(), `${tpl.slug} en placeholders mismatch`);

    for (const v of tpl.variables) {
      assert.ok(v.label.zh.trim() && v.label.en.trim(), `${tpl.slug}.${v.key} label`);
      assert.ok(v.placeholder.zh.trim() && v.placeholder.en.trim(), `${tpl.slug}.${v.key} placeholder`);
      assert.ok(v.example.zh.trim() && v.example.en.trim(), `${tpl.slug}.${v.key} example`);
      assert.equal(CJK_RE.test(v.label.en), false, `${tpl.slug}.${v.key}.label.en`);
      assert.equal(CJK_RE.test(v.placeholder.en), false, `${tpl.slug}.${v.key}.placeholder.en`);
      assert.equal(CJK_RE.test(v.example.en), false, `${tpl.slug}.${v.key}.example.en`);
      for (const opt of v.options ?? []) {
        assert.ok(opt.value.trim() && opt.label.zh.trim() && opt.label.en.trim(), `${tpl.slug}.${v.key} option`);
        assert.equal(CJK_RE.test(opt.label.en), false, `${tpl.slug}.${v.key} option en`);
      }
    }

    // Every related topic must exist in industry/topics.json and carry synchronized labels.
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

test("renderPromptTemplate substitutes safely, tracks counts across repeated slots, and localizes options", () => {
  const tutor = findPromptTemplate("feynman-tutor")!;
  // {{topic}} appears twice in feynman-tutor body; both must be replaced and counted as one filled variable.
  const partial = renderPromptTemplate(tutor, {
    topic: "KV Cache ($& / $$ literal)",
    learner_level: "beginner",
  }, "en");
  assert.equal(partial.totalVars, tutor.variables.length);
  assert.equal(partial.filledCount, 2);
  assert.equal(partial.missingCount, tutor.variables.length - 2);
  assert.deepEqual(partial.missingKeys, ["known_domain", "learning_goal"]);
  assert.deepEqual(partial.requiredMissingKeys, []);
  assert.ok(partial.text.includes("KV Cache ($& / $$ literal)"), "must not corrupt $& or $$ sequences");
  assert.equal(partial.text.split("KV Cache ($& / $$ literal)").length - 1, 2, "must replace every occurrence");
  assert.ok(partial.text.includes("Complete beginner (minimal jargon)"), "must resolve option key to localized label");
  assert.ok(partial.text.includes("{{known_domain}}"), "unfilled slot must stay intact");
  assert.equal(CJK_RE.test(partial.text), false, "English render must stay free of CJK");

  const fullZh = renderPromptTemplate(tutor, exampleValuesFor(tutor, "zh"), "zh");
  assert.equal(fullZh.filledCount, tutor.variables.length);
  assert.equal(fullZh.missingCount, 0);
  assert.doesNotMatch(fullZh.text, /\{\{[a-z0-9_]+\}\}/);

  const md = buildDownloadMarkdown(tutor, exampleValuesFor(tutor, "en"), "en");
  assert.ok(md.endsWith("\n"));
  assert.equal(CJK_RE.test(md), false);
});

test("filterPromptTemplates handles audience inclusion of both, kind, scenario, savedOnly, and bilingual search", () => {
  const general = filterPromptTemplates(PROMPT_TEMPLATES, { audience: "general" });
  const builder = filterPromptTemplates(PROMPT_TEMPLATES, { audience: "builder" });
  const bothOnly = PROMPT_TEMPLATES.filter((t) => t.audience === "both");

  assert.ok(general.length > bothOnly.length);
  assert.ok(builder.length > bothOnly.length);
  assert.ok(general.every((t) => t.audience === "general" || t.audience === "both"));
  assert.ok(builder.every((t) => t.audience === "builder" || t.audience === "both"));
  for (const shared of bothOnly) {
    assert.ok(general.some((t) => t.slug === shared.slug), `general filter must include both template ${shared.slug}`);
    assert.ok(builder.some((t) => t.slug === shared.slug), `builder filter must include both template ${shared.slug}`);
  }

  const agentConfigs = filterPromptTemplates(PROMPT_TEMPLATES, { kind: "agent-config" });
  assert.equal(agentConfigs.length, 3);
  assert.deepEqual(agentConfigs.map((t) => t.slug), ["agents-md-blueprint", "skill-md-template", "subagent-delegation-contract"]);

  const byScenarioKey = filterPromptTemplates(PROMPT_TEMPLATES, { scenario: "code-review" });
  const byScenarioZh = filterPromptTemplates(PROMPT_TEMPLATES, { scenario: "代码评审" });
  assert.deepEqual(byScenarioKey.map((t) => t.slug), ["strict-code-review"]);
  assert.deepEqual(byScenarioZh.map((t) => t.slug), ["strict-code-review"]);

  const byQueryZh = filterPromptTemplates(PROMPT_TEMPLATES, { q: "红队 挑刺" });
  assert.deepEqual(byQueryZh.map((t) => t.slug), ["decision-red-team"]);
  const byQueryEn = filterPromptTemplates(PROMPT_TEMPLATES, { q: "AGENTS.md" });
  assert.ok(byQueryEn.some((t) => t.slug === "agents-md-blueprint"));

  const savedOnly = filterPromptTemplates(PROMPT_TEMPLATES, {
    savedOnly: true,
    savedSlugs: ["feynman-tutor", "strict-code-review"],
  });
  assert.deepEqual(savedOnly.map((t) => t.slug), ["feynman-tutor", "strict-code-review"]);
});

test("shared HTTP cache key and canonical redirect rules cover /prompts routes out of the box", () => {
  assert.equal(
    pageCacheKey("/prompts", "?q=agent&audience=builder&utm_source=newsletter&fbclid=123"),
    "/prompts?audience=builder&q=agent",
  );
  assert.equal(pageCacheKey("/zh/prompts", "?kind=system&from=timeline"), "/zh/prompts?kind=system");

  assert.equal(resolveRedirect("/prompts/", "")?.location, "/prompts");
  assert.equal(resolveRedirect("/PROMPTS/", "")?.location, "/prompts");
  assert.equal(resolveRedirect("/prompts/AGENTS-MD-BLUEPRINT/", "")?.location, "/prompts/agents-md-blueprint");
  assert.equal(resolveRedirect("/zh/prompts/AGENTS-MD-BLUEPRINT/", "")?.location, "/zh/prompts/agents-md-blueprint");
});

test("promptsServer exposes /api/v1/agent/prompts, MCP get_prompts, sitemap entries, and llms lines", async () => {
  const prevModules = serverModules();
  installModules([promptsServer]);
  const app = Fastify();
  registerAgent(app);
  registerMcp(app);
  const address = await app.listen({ host: "127.0.0.1", port: 0 });
  const client = new Client({ name: "prompts-test-client", version: "1.0.0" });
  const toolName = mcpToolName("get_prompts");

  try {
    // 1. /api/v1/agent/prompts Markdown endpoint
    const agentRes = await app.inject({ method: "GET", url: "/api/v1/agent/prompts" });
    assert.equal(agentRes.statusCode, 200);
    assert.match(String(agentRes.headers["content-type"]), /text\/markdown/);
    assert.ok(agentRes.body.includes("AGENTS.md"));
    assert.ok(agentRes.body.includes("/zh/prompts/agents-md-blueprint"));

    const notMod = await app.inject({
      method: "GET",
      url: "/api/v1/agent/prompts",
      headers: { "if-none-match": String(agentRes.headers.etag) },
    });
    assert.equal(notMod.statusCode, 304);

    const extraQuery = await app.inject({ method: "GET", url: "/api/v1/agent/prompts?unknown=1" });
    assert.equal(extraQuery.statusCode, 400);

    // 2. Empty-input schema check matching scripts/mcp-check.ts
    assert.equal((await GET_PROMPTS_INPUT.safeParseAsync({})).success, true);

    // 3. Real MCP client checks
    await client.connect(new StreamableHTTPClientTransport(new URL(`${address}/api/mcp`)));
    const listed = await client.listTools();
    assert.ok(listed.tools.some((tool) => tool.name === toolName), `missing MCP tool ${toolName}`);

    // {} returns full catalog index
    const allRes = await client.callTool({ name: toolName, arguments: {} });
    assert.notEqual(allRes.isError, true);
    const allStructured = allRes.structuredContent as { mode: string; total: number; items: Array<{ slug: string }> };
    assert.equal(allStructured.mode, "index");
    assert.equal(allStructured.total, PROMPT_TEMPLATES.length);

    // { audience: "general" } includes general + both
    const generalRes = await client.callTool({ name: toolName, arguments: { audience: "general" } });
    assert.notEqual(generalRes.isError, true);
    const generalStructured = generalRes.structuredContent as { items: Array<{ audience: string }> };
    assert.ok(generalStructured.items.length > 0);
    assert.ok(generalStructured.items.every((item) => item.audience === "general" || item.audience === "both"));

    // { kind: "agent-config" }
    const configRes = await client.callTool({ name: toolName, arguments: { kind: "agent-config" } });
    assert.notEqual(configRes.isError, true);
    const configStructured = configRes.structuredContent as { items: Array<{ slug: string; kind: string }> };
    assert.equal(configStructured.items.length, 3);
    assert.ok(configStructured.items.every((item) => item.kind === "agent-config"));

    // { q: "代码评审" } searches Chinese keywords and responds in Chinese
    const searchRes = await client.callTool({ name: toolName, arguments: { q: "代码评审" } });
    assert.notEqual(searchRes.isError, true);
    const searchStructured = searchRes.structuredContent as { lang: string; items: Array<{ slug: string }> };
    assert.equal(searchStructured.lang, "zh");
    assert.deepEqual(searchStructured.items.map((i) => i.slug), ["strict-code-review"]);

    // { slug: "agents-md-blueprint" } returns full template body, variables, and tips
    const detailRes = await client.callTool({ name: toolName, arguments: { slug: "agents-md-blueprint", lang: "en" } });
    assert.notEqual(detailRes.isError, true);
    const detailText = (detailRes.content as Array<{ type: string; text?: string }>)[0]?.text ?? "";
    assert.ok(detailText.includes("AGENTS.md"));
    assert.ok(detailText.includes("{{project_name}}"));
    assert.equal(CJK_RE.test(detailText), false);
    const detailStructured = detailRes.structuredContent as {
      mode: string;
      found: boolean;
      template: { slug: string; filename: string; body: string; variables: unknown[]; tips: string[] };
    };
    assert.equal(detailStructured.mode, "detail");
    assert.equal(detailStructured.found, true);
    assert.equal(detailStructured.template.filename, "AGENTS.md");
    assert.ok(detailStructured.template.body.includes("{{verify_commands}}"));
    assert.ok(detailStructured.template.variables.length >= 4);
    assert.ok(detailStructured.template.tips.length >= 2);

    // Invalid slug returns clean structured not_found without failing with internal_error
    const missingRes = await client.callTool({ name: toolName, arguments: { slug: "no-such-template" } });
    assert.notEqual(missingRes.isError, true);
    const missingStructured = missingRes.structuredContent as {
      found: boolean;
      error: string;
      slug: string;
      availableSlugs: string[];
    };
    assert.equal(missingStructured.found, false);
    assert.equal(missingStructured.error, "not_found");
    assert.equal(missingStructured.slug, "no-such-template");
    assert.equal(missingStructured.availableSlugs.length, PROMPT_TEMPLATES.length);

    // 4. Sitemap & llms hooks
    const entriesWithRev = await promptsServer.sitemap!.entries!(true);
    const entriesNoRev = await promptsServer.sitemap!.entries!(false);
    assert.equal(entriesWithRev.length, PROMPT_TEMPLATES.length + 1);
    assert.equal(entriesNoRev.length, PROMPT_TEMPLATES.length + 1);
    assert.equal(entriesWithRev[0]!.loc, "/prompts");
    assert.equal(entriesWithRev[0]!.english, true);
    assert.ok(entriesWithRev[0]!.revision);
    assert.equal(entriesNoRev[0]!.revision, undefined);
    for (const tpl of PROMPT_TEMPLATES) {
      const entry = entriesWithRev.find((e) => e.loc === `/prompts/${tpl.slug}`);
      assert.ok(entry && entry.english === true && entry.revision, `missing sitemap entry for ${tpl.slug}`);
    }

    const llmsLines = await promptsServer.llms!();
    assert.ok(llmsLines.pages?.some((line) => line.includes("/zh/prompts") && line.includes(toolName)));
  } finally {
    await client.close().catch(() => {});
    app.server.closeAllConnections();
    await app.close();
    installModules(prevModules);
  }
});

let web: WebServer;
before(async () => {
  web = await startWebServer(fakeApi());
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

  // English & Chinese index pages return 200
  const $enIndex = await fetchHtml("/prompts", 200);
  const $zhIndex = await fetchHtml("/zh/prompts", 200);
  assert.equal($enIndex("html").attr("lang"), "en");
  assert.equal($zhIndex("html").attr("lang"), "zh-CN");
  assert.equal($enIndex("link[rel=canonical]").attr("href"), `${web.origin}/prompts`);
  assert.equal($zhIndex("link[rel=canonical]").attr("href"), `${web.origin}/zh/prompts`);
  assert.equal($enIndex('link[rel=alternate][hreflang="zh-Hans"]').attr("href"), `${web.origin}/zh/prompts`);
  assert.equal($enIndex('link[rel=alternate][hreflang="en"]').attr("href"), `${web.origin}/prompts`);
  assert.equal($enIndex("h1").length, 1);
  assert.equal($zhIndex("h1").length, 1);

  // English main content must not leak Chinese characters
  const enIndexCopy = $enIndex("main").clone();
  enIndexCopy.find('nav[aria-label="Language"]').remove();
  assert.equal(CJK_RE.test(enIndexCopy.text()), false, "English /prompts main content must have no CJK");
  assert.equal($enIndex("h1").text().trim(), "Prompt & Agent Library");
  assert.equal($zhIndex("h1").text().trim(), "提示词与模板库");
  assert.ok(enIndexCopy.text().includes("AGENTS.md"));
  assert.equal($zhIndex("main article button[aria-label='复制']").length, 0, "list cards omit copy button");
  assert.equal($enIndex("main article button[aria-label='Copy']").length, 0, "English list cards omit copy button");
  assert.equal($zhIndex("main header a[href='/zh/agent']").length, 0, "header omits status/MCP pill chips");
  assert.equal($zhIndex("main").text().includes("当前显示"), false, "filter bar omits showing count row");
  assert.equal($enIndex("main").text().includes("Showing "), false, "English filter bar omits showing count row");
  assert.equal($enIndex("#prompts-search").attr("type"), "text", "search input avoids native duplicate clear icon");

  // Filtered URL query renders matching subset and marks noindex
  const $filtered = await fetchHtml("/prompts?audience=builder&kind=agent-config", 200);
  assert.equal($filtered("meta[name=robots]").attr("content"), "noindex, follow");
  assert.equal($filtered("main article").length, 3);

  // Detail pages return 200 in both languages with zero CJK in English
  const $enDetail = await fetchHtml(`/prompts/${sampleSlug}`, 200);
  const $zhDetail = await fetchHtml(`/zh/prompts/${sampleSlug}`, 200);
  assert.equal($enDetail("html").attr("lang"), "en");
  assert.equal($zhDetail("html").attr("lang"), "zh-CN");
  assert.equal($enDetail("link[rel=canonical]").attr("href"), `${web.origin}/prompts/${sampleSlug}`);
  assert.equal($zhDetail("link[rel=canonical]").attr("href"), `${web.origin}/zh/prompts/${sampleSlug}`);
  assert.equal($enDetail('link[rel=alternate][hreflang="zh-Hans"]').attr("href"), `${web.origin}/zh/prompts/${sampleSlug}`);
  const enDetailCopy = $enDetail("main").clone();
  enDetailCopy.find('nav[aria-label="Language"]').remove();
  assert.equal(CJK_RE.test(enDetailCopy.text()), false, "English /prompts/:slug main content must have no CJK");
  assert.ok(enDetailCopy.text().includes("{{project_name}}"));
  assert.ok($enDetail('main a[href="/topics/coding-agents"]').length >= 1, "detail page links to related topic");
  assert.ok($zhDetail('main a[href="/zh/topics/coding-agents"]').length >= 1, "Chinese detail page keeps /zh prefix on topic link");

  // Unknown slugs return HTTP 404 in both languages
  await fetchHtml("/prompts/definitely-unknown-slug", 404);
  await fetchHtml("/zh/prompts/definitely-unknown-slug", 404);

  // Desktop sidebar Knowledge section & Prompts entry in both languages
  assert.ok($zhIndex("aside").text().includes("知识"));
  assert.ok($zhIndex('aside a[href="/zh/prompts"]').length >= 1);
  assert.ok($enIndex("aside").text().includes("Knowledge"));
  assert.ok($enIndex('aside a[href="/prompts"]').length >= 1);

  // /more tools entry in both languages
  const $zhMore = await fetchHtml("/zh/more", 200);
  const $enMore = await fetchHtml("/more", 200);
  assert.ok($zhMore('main a[href="/zh/prompts"]').text().includes("提示词与模板"));
  assert.ok($enMore('main a[href="/prompts"]').text().includes("Prompts"));

  // /agent MCP tool table entry in both languages
  const $zhAgent = await fetchHtml("/zh/agent", 200);
  const $enAgent = await fetchHtml("/agent", 200);
  assert.ok($zhAgent("main").text().includes(toolName), `/zh/agent must list ${toolName}`);
  assert.ok($enAgent("main").text().includes(toolName), `/agent must list ${toolName}`);
  const enAgentCopy = $enAgent("main").clone();
  enAgentCopy.find('nav[aria-label="Language"]').remove();
  assert.equal(CJK_RE.test(enAgentCopy.text()), false, "English /agent must have no CJK");
});
