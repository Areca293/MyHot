// Failure cases: a single-topic count disagrees with the membership list; a null company pattern
// still depends on titles; a title match bypasses required tags; one subject differs from several;
// an original-title or case-insensitive match is lost; a company name matches inside another word;
// a title-only topic matches all untagged reports or a different version of the same model;
// non-selected, withdrawn and unreleased reports change the selected list or pool count incorrectly.
import { tag } from "./setup.ts";
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { closeDb, sql } from "@aihot/backend/db";
import { findTopic, loadTopicPage, matchTopicSlugs, topicMembership } from "@aihot/backend/publication/topics";

after(closeDb);

test("topic lists and pool counts share the exact membership predicate", async () => {
  const prefix = `membership-${tag()}`;
  const at = new Date("2026-01-01T00:00:00Z");
  const now = new Date(+at + 1000);
  const cases = [
    { title: "", original: null, tags: ["Agent"], topics: ["agent"] },
    { title: "插件支持工具调用", original: null, tags: ["MCP/工具调用", "entity:anthropic"], topics: ["anthropic"] },
    { title: "MCP 协议发布更新", original: null, tags: ["MCP/工具调用"], topics: ["mcp"] },
    { title: "新协议", original: "Model Context Protocol", tags: ["MCP/工具调用"], topics: ["mcp"] },
    { title: "Anthropic Agent", original: null, tags: [], topics: [] },
    { title: "MCP 协议", original: null, tags: [], topics: [] },
    { title: "", original: null, tags: [], topics: [] },
    { title: "编程助手对比", original: "OpenAI Codex vs Claude Code", tags: ["Agent", "entity:openai", "entity:anthropic"], topics: ["openai", "anthropic", "agent"] },
    { title: "HappyWan 展示瓢虫变车轮视频", original: null, tags: ["entity:qwen"], topics: [] },
    { title: "千问创作上线 HappyWan", original: null, tags: ["entity:qwen"], topics: ["qwen"] },
    { title: "新模型开放", original: "Qwen3 released", tags: ["entity:qwen"], topics: ["qwen"] },
    { title: "Claude 更新", original: null, tags: ["entity:anthropic"], topics: ["anthropic"] },
    { title: "智谱发布 GLM-5.4模型", original: null, tags: ["entity:zhipu"], topics: ["zhipu"] },
    { title: "", original: null, tags: ["entity:anthropic"], topics: ["anthropic"] },
    { title: "Unrelated", original: null, tags: ["entity:anthropic", "entity:openai"], topics: [] },
    { title: "Unrelated", original: "ANTHROPIC launches a model", tags: ["entity:anthropic", "entity:openai"], topics: ["anthropic"] },
    { title: "Figure 推出 The Loop", original: null, tags: ["entity:figure-ai", "entity:openai"], topics: ["figure-ai"] },
    { title: "Figure 3 表示准确率", original: null, tags: ["entity:figure-ai", "entity:openai"], topics: [] },
    { title: "Figure 推出 The Loop", original: null, tags: ["entity:openai"], topics: ["openai"] },
    { title: "Metadata", original: null, tags: ["entity:meta", "entity:openai"], topics: [] },
    { title: "发布Meta的新模型", original: null, tags: ["entity:meta", "entity:openai"], topics: ["meta"] },
    { title: "SGLang 发布新版", original: null, tags: [], topics: ["inference-serving"] },
    { title: "调用效率提升", original: "Smaller KV cache for vLLM", tags: ["entity:anthropic"], topics: ["anthropic", "inference-serving"] },
    { title: "向量库更新", original: "Better Agent Memory with Vector Search", tags: ["向量检索"], topics: ["agent-memory", "vector-search"] },
    { title: "跨会话记忆测试", original: null, tags: ["记忆与上下文"], topics: ["agent-memory"] },
    { title: "KV caches and GPU memory corruption in myvLLM", original: "llamaXcpp", tags: [], topics: [] },
    { title: "Unselected", original: null, tags: ["Agent", "entity:anthropic"], topics: ["agent", "anthropic"], selected: false },
    { title: "Withdrawn", original: null, tags: ["Agent", "entity:anthropic"], topics: ["agent", "anthropic"], visibility: "withdrawn" },
    { title: "Future", original: null, tags: ["Agent", "entity:anthropic"], topics: ["agent", "anthropic"], future: true },
  ];
  await sql`INSERT INTO sources (id, name, kind, tier) VALUES (${prefix}, ${prefix}, 'rss', 'T1')`;
  for (const [i, row] of cases.entries()) {
    const id = `${prefix}-${i}`;
    await sql`INSERT INTO articles (id, source_id, identity_key, url, title, discovered_at, timeline_at)
      VALUES (${id}, ${prefix}, ${id}, ${`https://example.org/${id}`}, ${row.title}, ${at}, ${at})`;
    await sql`INSERT INTO publications (article_id, source_id, title, original_title, url, discovered_at, timeline_at,
      sort_at, visible_after, selected, eligible, visibility, channel, tags)
      VALUES (${id}, ${prefix}, ${row.title}, ${row.original}, ${`https://example.org/${id}`}, ${at}, ${at},
        ${at}, ${row.future ? new Date(+now + 1) : at}, ${row.selected ?? true}, true, ${row.visibility ?? "public"}, 'news', ${row.tags})`;
  }
  const topics = ["figure-ai", "openai", "anthropic", "meta", "qwen", "zhipu", "agent", "mcp", "inference-serving", "agent-memory", "vector-search"].map(slug => findTopic(slug)!);
  const membership = new Map((await sql<{ id: string; topics: string[] }[]>`
    SELECT p.article_id AS id, ${topicMembership(topics)} AS topics FROM publications p WHERE p.source_id = ${prefix}`)
    .map(row => [row.id, row.topics]));
  for (const [i, row] of cases.entries()) {
    const actual = membership.get(`${prefix}-${i}`);
    const title = row.title || row.original || "(empty title)";
    assert.ok(actual, title);
    assert.deepEqual(new Set(actual), new Set(row.topics), title);
    assert.deepEqual(matchTopicSlugs({ title: row.title, originalTitle: row.original, tags: row.tags }, topics), actual, title);
  }
  for (const topic of topics) {
    const page = await loadTopicPage(topic.slug, 1, now);
    assert.ok(page);
    const visible = cases.map((row, i) => ({ ...row, id: `${prefix}-${i}` }))
      .filter(row => row.topics.includes(topic.slug) && !row.visibility && !row.future);
    assert.equal(page.topic.poolTotal, visible.length, `${topic.slug} pool`);
    assert.deepEqual(page.items.map(row => row.id).sort(), visible.filter(row => row.selected !== false).map(row => row.id).sort(), `${topic.slug} selected`);
  }
});
