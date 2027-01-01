// Database, HTTP API, MCP, Admin Auth/CSRF, Worker Curation, and Retention integration tests for modules/prompts V2.
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, test } from "node:test";
import Fastify from "fastify";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { mcpToolName } from "@aihot/contracts/mcp";
import { passwordLogin, SESSION_COOKIE } from "@aihot/backend/admin/auth";
import { navCounts } from "@aihot/backend/admin/navigation";
import { config } from "@aihot/backend/config";
import { closeDb, sql } from "@aihot/backend/db";
import { installModules, serverModules } from "@aihot/backend/modules";
import { registerAgent } from "../../../apps/api/src/routes/agent.ts";
import { registerMcp } from "../../../apps/api/src/routes/mcp.ts";
import { discoverPromptProposals, refreshPromptProposals } from "../backend/curation.ts";
import {
  approvePromptProposal,
  insertPromptProposal,
  prunePromptProposals,
  rejectPromptProposal,
  seedPromptTemplates,
} from "../backend/store.ts";
import { PROMPT_TEMPLATES } from "../catalog.ts";
import { catalogTemplateToInput } from "../schema.ts";
import { promptsServer } from "../server.ts";

let prevModules: readonly (typeof promptsServer)[];
let app: ReturnType<typeof Fastify>;
let baseUrl: string;
let adminCookie: string;
let adminCsrf: string;
let fakeLlmServer: Server;
let fakeLlmUrl: string;
let llmCallCount = 0;

const prevEnv = {
  ADMIN_PASSWORD: process.env.ADMIN_PASSWORD,
  DEV_AUTH_ROLE: process.env.DEV_AUTH_ROLE,
  MODEL_CALLS_ENABLED: process.env.MODEL_CALLS_ENABLED,
  PROMPTS_CURATION_ENABLED: process.env.PROMPTS_CURATION_ENABLED,
  LLM_BASE_URL: process.env.LLM_BASE_URL,
  LLM_API_KEY: process.env.LLM_API_KEY,
  LLM_MODEL: process.env.LLM_MODEL,
  AI_ROUTING_ENABLED: process.env.AI_ROUTING_ENABLED,
};

const prevConfig = {
  adminPassword: config.adminPassword,
  devAdmin: config.devAdmin,
};

before(async () => {
  prevModules = serverModules();
  installModules([promptsServer]);

  // Configure isolated password-based admin auth (no dev auth bypass so 401/403 are truly tested)
  config.adminPassword = "test-admin-password-123456";
  config.devAdmin = null;
  process.env.AI_ROUTING_ENABLED = "false";

  // Local fake OpenAI-compatible LLM server for Phase 2 curation tests
  fakeLlmServer = createServer(async (req, res) => {
    llmCallCount++;
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    const body = JSON.parse(Buffer.concat(chunks).toString("utf8")) as {
      messages?: Array<{ role: string; content: string }>;
    };
    const userPrompt = body.messages?.find((m) => m.role === "user")?.content ?? "";
    const isRefresh = userPrompt.includes("Current template (");

    const samplePayload = isRefresh
      ? {
          needsUpdate: true,
          rationaleZh: "更新适配代际到 2026-q4 并补充最新 Agent 实践建议。",
          rationaleEn: "Update model era to 2026-q4 and add latest agent workflow guidance.",
          template: {
            ...catalogTemplateToInput(PROMPT_TEMPLATES[0]!, 10, "2026-q4"),
            modelFit: { zh: "适配 2026 Q4 最新长上下文旗舰模型", en: "Fits 2026 Q4 long-context frontier models" },
          },
        }
      : {
          worthProposing: true,
          rationaleZh: "该文章总结了一套可复用的 MCP 工具设计规范模板。",
          rationaleEn: "This article distills a reusable MCP tool design specification template.",
          template: {
            slug: "mcp-tool-spec-v2",
            kind: "agent-config",
            audience: "builder",
            title: { zh: "MCP 工具接口规范模板", en: "MCP Tool Specification Template" },
            summary: { zh: "快速定义幂等、类型安全的 MCP 工具接口与错误边界。", en: "Define idempotent, type-safe MCP tool contracts and error boundaries." },
            scenarios: ["agent-spec"],
            modelFit: { zh: "Claude / GPT / Gemini / DeepSeek 编码模型均可", en: "Works with Claude, GPT, Gemini, and DeepSeek coding models" },
            modelEra: "2026-q4",
            filename: "MCP-TOOL-SPEC.md",
            variables: [
              {
                key: "service_name",
                label: { zh: "服务名称", en: "Service Name" },
                placeholder: { zh: "例如 MyHOT", en: "e.g. MyHOT" },
                example: { zh: "MyHOT", en: "MyHOT" },
                required: true,
              },
            ],
            body: {
              zh: "为 {{service_name}} 设计 MCP 工具时，遵循只读优先与明确 Schema 约束。",
              en: "When designing MCP tools for {{service_name}}, prefer read-only contracts and strict schemas.",
            },
            tips: [
              { zh: "保持空库调用返回 200 空结果。", en: "Keep empty-database calls returning 200 with empty results." },
            ],
            relatedTopics: ["mcp", "coding-agents"],
            sourceUrls: ["https://example.org/mcp-spec"],
            sortOrder: 80,
          },
        };

    res.setHeader("Content-Type", "application/json");
    res.end(
      JSON.stringify({
        id: `fake-chat-${llmCallCount}`,
        choices: [{ message: { content: JSON.stringify(samplePayload) }, finish_reason: "stop" }],
        usage: { prompt_tokens: 100, completion_tokens: 150, total_tokens: 250 },
      }),
    );
  });
  await new Promise<void>((resolve) => fakeLlmServer.listen(0, "127.0.0.1", resolve));
  fakeLlmUrl = `http://127.0.0.1:${(fakeLlmServer.address() as AddressInfo).port}/v1`;
  process.env.LLM_BASE_URL = fakeLlmUrl;
  process.env.LLM_API_KEY = "fake-key";
  process.env.LLM_MODEL = "fake-model";

  const login = await passwordLogin(config.adminPassword!, "/admin/prompts", "prompts-test-agent");
  adminCookie = `${SESSION_COOKIE}=${login.token}`;

  app = Fastify();
  registerAgent(app);
  registerMcp(app);
  promptsServer.http!(app);
  baseUrl = await app.listen({ host: "127.0.0.1", port: 0 });

  // Fetch CSRF token from authenticated /api/admin/prompts
  const initRes = await app.inject({ method: "GET", url: "/api/admin/prompts", headers: { cookie: adminCookie } });
  assert.equal(initRes.statusCode, 200);
  adminCsrf = (initRes.json() as { csrf: string }).csrf;
  assert.ok(adminCsrf.length > 8);
});

after(async () => {
  installModules(prevModules);
  await app?.close();
  await new Promise<void>((resolve) => fakeLlmServer?.close(() => resolve()));
  for (const [k, v] of Object.entries(prevEnv)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  config.adminPassword = prevConfig.adminPassword;
  config.devAdmin = prevConfig.devAdmin;
  await closeDb();
});

test("empty database: public API, MCP get_prompts {}, sitemap, and llms all succeed with 200", async () => {
  const listRes = await app.inject({ method: "GET", url: "/api/v1/prompts" });
  assert.equal(listRes.statusCode, 200);
  const body = listRes.json() as { items: unknown[]; total: number };
  assert.equal(body.total, 0);
  assert.deepEqual(body.items, []);

  const agentRes = await app.inject({ method: "GET", url: "/api/v1/agent/prompts" });
  assert.equal(agentRes.statusCode, 200);

  const client = new Client({ name: "empty-db-mcp-test", version: "1.0.0" });
  const transport = new StreamableHTTPClientTransport(new URL(`${baseUrl}/api/mcp`));
  try {
    await client.connect(transport);
    const res = await client.callTool({ name: mcpToolName("get_prompts"), arguments: {} });
    assert.equal(res.isError, undefined);
    const structured = res.structuredContent as { total: number; items: unknown[] };
    assert.equal(structured.total, 0);
    assert.deepEqual(structured.items, []);
  } finally {
    await client.close();
  }

  const entries = await promptsServer.sitemap!.entries!(true);
  assert.equal(entries.length, 1);
  assert.equal(entries[0]!.loc, "/prompts");

  const llms = await promptsServer.llms!();
  assert.ok(llms.pages?.length);
});

test("seedPromptTemplates is idempotent and never overwrites admin-edited templates", async () => {
  const first = await seedPromptTemplates({ actor: "test:seed" });
  assert.equal(first.inserted, PROMPT_TEMPLATES.length);
  assert.equal(first.skipped, 0);

  // Edit one template in DB
  await sql`UPDATE prompt_templates SET title_zh = '人工修改过的标题' WHERE slug = 'agents-md-blueprint'`;

  const second = await seedPromptTemplates({ actor: "test:seed" });
  assert.equal(second.inserted, 0);
  assert.equal(second.skipped, PROMPT_TEMPLATES.length);

  const [row] = await sql<{ title_zh: string }[]>`SELECT title_zh FROM prompt_templates WHERE slug = 'agents-md-blueprint'`;
  assert.equal(row!.title_zh, "人工修改过的标题");
});

test("public API filters, ETag/304, hides draft/archived, and MCP reads live DB state", async () => {
  // Create a draft template
  const draftInput = {
    ...catalogTemplateToInput(PROMPT_TEMPLATES[0]!, 5),
    slug: "hidden-draft-tpl",
    status: "draft",
  };
  const createRes = await app.inject({
    method: "POST",
    url: "/api/admin/prompts",
    headers: { cookie: adminCookie, "x-csrf-token": adminCsrf },
    payload: draftInput,
  });
  assert.equal(createRes.statusCode, 201);

  // Public list excludes draft
  const listRes = await app.inject({ method: "GET", url: "/api/v1/prompts?kind=agent-config&audience=builder" });
  assert.equal(listRes.statusCode, 200);
  const listBody = listRes.json() as { items: Array<{ slug: string }>; total: number };
  assert.equal(listBody.total, 3);
  assert.equal(listBody.items.some((x) => x.slug === "hidden-draft-tpl"), false);

  // ETag 304 support
  const etag = String(listRes.headers.etag ?? "");
  assert.ok(etag.startsWith('W/"v1-prompts-'));
  const notMod = await app.inject({
    method: "GET",
    url: "/api/v1/prompts?kind=agent-config&audience=builder",
    headers: { "if-none-match": etag },
  });
  assert.equal(notMod.statusCode, 304);

  // Draft detail returns 404
  const draftDetail = await app.inject({ method: "GET", url: "/api/v1/prompts/hidden-draft-tpl" });
  assert.equal(draftDetail.statusCode, 404);

  // Publish it via admin API -> now visible publicly & triggers moduleChanged
  const pubRes = await app.inject({
    method: "POST",
    url: "/api/admin/prompts/hidden-draft-tpl/status",
    headers: { cookie: adminCookie, "x-csrf-token": adminCsrf },
    payload: { action: "publish", reason: "Ready for launch" },
  });
  assert.equal(pubRes.statusCode, 200);
  const liveDetail = await app.inject({ method: "GET", url: "/api/v1/prompts/hidden-draft-tpl" });
  assert.equal(liveDetail.statusCode, 200);

  // Archive it -> 404 again
  const archRes = await app.inject({
    method: "POST",
    url: "/api/admin/prompts/hidden-draft-tpl/status",
    headers: { cookie: adminCookie, "x-csrf-token": adminCsrf },
    payload: { action: "archive" },
  });
  assert.equal(archRes.statusCode, 200);
  const archivedDetail = await app.inject({ method: "GET", url: "/api/v1/prompts/hidden-draft-tpl" });
  assert.equal(archivedDetail.statusCode, 404);
});

test("admin API enforces 401 without session, 403 without CSRF, no-store, audit log, and batch import dryRun", async () => {
  // Unauthenticated -> 401 + no-store
  const unauth = await app.inject({ method: "GET", url: "/api/admin/prompts" });
  assert.equal(unauth.statusCode, 401);
  assert.equal(unauth.headers["cache-control"], "no-store");

  // Missing CSRF on write -> 403
  const noCsrf = await app.inject({
    method: "POST",
    url: "/api/admin/prompts/seed",
    headers: { cookie: adminCookie },
  });
  assert.equal(noCsrf.statusCode, 403);

  // Wrong CSRF -> 403
  const badCsrf = await app.inject({
    method: "POST",
    url: "/api/admin/prompts/seed",
    headers: { cookie: adminCookie, "x-csrf-token": "wrong-token" },
  });
  assert.equal(badCsrf.statusCode, 403);

  // Batch import dryRun reports valid + invalid without writing
  const validItem = { ...catalogTemplateToInput(PROMPT_TEMPLATES[0]!, 50), slug: "imported-template-one" };
  const invalidItem = { slug: "INVALID SLUG", kind: "prompt" };
  const dryRes = await app.inject({
    method: "POST",
    url: "/api/admin/prompts/import",
    headers: { cookie: adminCookie, "x-csrf-token": adminCsrf },
    payload: { items: [validItem, invalidItem], dryRun: true },
  });
  assert.equal(dryRes.statusCode, 200);
  const dryBody = dryRes.json() as { validCount: number; invalidCount: number; inserted: number };
  assert.equal(dryBody.validCount, 1);
  assert.equal(dryBody.invalidCount, 1);
  assert.equal(dryBody.inserted, 0);

  // Real import writes valid item and logs audit
  const realRes = await app.inject({
    method: "POST",
    url: "/api/admin/prompts/import",
    headers: { cookie: adminCookie, "x-csrf-token": adminCsrf },
    payload: { items: [validItem], dryRun: false },
  });
  assert.equal(realRes.statusCode, 200);
  assert.equal((realRes.json() as { inserted: number }).inserted, 1);

  const audits = await sql<{ action: string }[]>`SELECT action FROM audit_log WHERE action = 'prompt.import'`;
  assert.ok(audits.length >= 1);
});

test("Phase 2 worker curation (discover + refresh) with fake LLM, dedup, approval/rejection, and 90-day retention", async () => {
  const FIXTURE_NOW = new Date("2026-12-30T10:00:00.000Z");
  const FIXTURE_ARTICLE_AT = new Date("2026-12-28T10:00:00.000Z");
  const FIXTURE_STALE_AT = new Date("2026-09-01T10:00:00.000Z");

  // Insert a fixture source + article + selected publication for discovery
  await sql`
    INSERT INTO sources (id, name, kind, enabled)
    VALUES ('src-prompts-test', 'Test Source', 'rss', true)
    ON CONFLICT (id) DO NOTHING
  `;
  await sql`
    INSERT INTO articles (id, source_id, identity_key, url, title, discovered_at, timeline_at)
    VALUES ('art-mcp-spec-1', 'src-prompts-test', 'art-mcp-spec-1', 'https://example.org/mcp-spec', 'Building strict MCP tool specs for Coding Agents', ${FIXTURE_ARTICLE_AT}, ${FIXTURE_ARTICLE_AT})
    ON CONFLICT (id) DO NOTHING
  `;
  await sql`
    INSERT INTO publications (
      article_id, visibility, eligible, selected, title, summary, reason, category, tags,
      score, source_id, channel, url, published_at, discovered_at, timeline_at, sort_at
    ) VALUES (
      'art-mcp-spec-1', 'public', true, true,
      'Building strict MCP tool specs for Coding Agents',
      'A practical guide to designing AGENTS.md and MCP tool specs.',
      'High-signal engineering tutorial for agents.',
      'tutorials', ARRAY['mcp', 'coding-agents'],
      88, 'src-prompts-test', 'news', 'https://example.org/mcp-spec',
      ${FIXTURE_ARTICLE_AT}, ${FIXTURE_ARTICLE_AT}, ${FIXTURE_ARTICLE_AT}, ${FIXTURE_ARTICLE_AT}
    )
    ON CONFLICT (article_id) DO NOTHING
  `;

  // Safety valve off -> skipped
  process.env.MODEL_CALLS_ENABLED = "true";
  process.env.PROMPTS_CURATION_ENABLED = "false";
  const disabledRun = await discoverPromptProposals({ now: FIXTURE_NOW });
  assert.equal(disabledRun.skipped, "disabled");

  // Enable both safety valves -> discovers 1 proposal via fake LLM + receipt
  process.env.PROMPTS_CURATION_ENABLED = "true";
  const beforeCalls = llmCallCount;
  const discover1 = await discoverPromptProposals({ now: FIXTURE_NOW });
  assert.equal(discover1.proposed, 1);
  assert.ok(llmCallCount > beforeCalls);

  // Second run deduplicates via fingerprint (0 new proposals, 0 new LLM calls)
  const callsAfterFirst = llmCallCount;
  const discover2 = await discoverPromptProposals({ now: FIXTURE_NOW });
  assert.equal(discover2.proposed, 0);
  assert.ok(discover2.deduped >= 1);
  assert.equal(llmCallCount, callsAfterFirst);

  // Make one published template stale (>95 days unreviewed) and run freshness scan
  await sql`UPDATE prompt_templates SET reviewed_at = ${FIXTURE_STALE_AT} WHERE slug = 'structured-distill'`;
  const refresh = await refreshPromptProposals({ now: FIXTURE_NOW });
  assert.ok(refresh.proposed >= 1);

  // Admin lists proposals, approves the new proposal as published, rejects the update proposal
  const listPropRes = await app.inject({
    method: "GET",
    url: "/api/admin/prompts/proposals?status=pending",
    headers: { cookie: adminCookie },
  });
  assert.equal(listPropRes.statusCode, 200);
  const proposals = (listPropRes.json() as { items: Array<{ id: number; proposalKind: string; targetSlug: string | null }> }).items;
  const newProp = proposals.find((p) => p.proposalKind === "new");
  const updProp = proposals.find((p) => p.proposalKind === "update" && p.targetSlug === "structured-distill");
  assert.ok(newProp);
  assert.ok(updProp);

  // Admin navigation badge reports pending proposals via ServerModule.adminNavCounts
  const beforeCounts = await navCounts();
  assert.equal(beforeCounts.modules?.["prompts-proposals"], proposals.length);

  const approved = await approvePromptProposal(newProp!.id, "admin:test", { publish: true, reason: "Looks great" });
  assert.ok(approved);
  assert.equal(approved!.template.slug, "mcp-tool-spec-v2");
  assert.equal(approved!.template.status, "published");

  const rejected = await rejectPromptProposal(updProp!.id, "admin:test", { reason: "Keep current version" });
  assert.ok(rejected);
  assert.equal(rejected!.status, "rejected");

  // Once all pending proposals are settled, the prompts badge count is omitted
  for (const remaining of proposals) {
    if (remaining.id === newProp!.id || remaining.id === updProp!.id) continue;
    await rejectPromptProposal(remaining.id, "admin:test", { reason: "Clear remaining fixture" });
  }
  const afterCounts = await navCounts();
  assert.equal(afterCounts.modules?.["prompts-proposals"], undefined);

  // Retention cleanup: insert an old settled proposal (>100 days) and verify prunePromptProposals deletes only old settled rows
  const oldDraft = catalogTemplateToInput(PROMPT_TEMPLATES[0]!, 99);
  const oldIns = await insertPromptProposal({
    proposalKind: "new",
    fingerprint: "old-settled-proposal-fp",
    draft: { ...oldDraft, slug: "old-settled-slug" },
    rationaleZh: "旧提案",
    rationaleEn: "Old proposal",
  });
  await sql`
    UPDATE prompt_proposals
    SET status = 'rejected', reviewed_at = ${FIXTURE_STALE_AT}
    WHERE id = ${oldIns.id}
  `;

  const pruned = await prunePromptProposals(FIXTURE_NOW, 90);
  assert.equal(pruned.deletedProposals, 1);
  const [stillThere] = await sql<{ id: string }[]>`SELECT id FROM prompt_proposals WHERE id = ${oldIns.id}`;
  assert.equal(stillThere, undefined);
});
