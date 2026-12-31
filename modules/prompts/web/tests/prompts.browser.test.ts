// Browser interaction and responsive layout checks for modules/prompts (Chromium + WebKit),
// covering both public V1 regressions and /admin/prompts V2 management workflows.
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { chromium, expect, webkit, type Browser } from "@playwright/test";
import { fakeApi, startWebServer, visit, type WebServer } from "../../../../apps/web/tests/web-server.ts";
import { PROMPT_TEMPLATES } from "../../catalog.ts";
import { filterPromptTemplates } from "../../render.ts";
import {
  catalogTemplateToInput,
  INDUSTRY_TOPICS,
  resolvePromptScenarios,
  type AdminPromptProposal,
  type AdminPromptTemplate,
} from "../../schema.ts";

let web: WebServer;
let chrome: Browser;
let safari: Browser;

function buildPromptsFakeApi() {
  const now = "2026-12-30T08:00:00.000Z";
  const templates: AdminPromptTemplate[] = PROMPT_TEMPLATES.map((tpl, idx) => ({
    ...tpl,
    status: "published",
    modelEra: "2026-q4",
    sourceUrls: [],
    sortOrder: (idx + 1) * 10,
    version: 1,
    reviewedAt: now,
    publishedAt: now,
    createdAt: now,
    updatedAt: now,
  }));

  const proposals: AdminPromptProposal[] = [
    {
      id: 101,
      proposalKind: "update",
      targetSlug: "structured-distill",
      status: "pending",
      fingerprint: "fp-browser-test-101",
      draft: {
        ...catalogTemplateToInput(PROMPT_TEMPLATES[0]!, 10, "2027-q1"),
        modelFit: { zh: "2027 Q1 新一代长上下文模型", en: "2027 Q1 long-context models" },
      },
      rationale: { zh: "同步最新长上下文模型建议。", en: "Refresh long-context model guidance." },
      sourceArticleIds: [],
      sourceUrls: ["https://example.org/long-context-guide"],
      targetCurrent: templates[0]!,
      modelUsed: "fake-model",
      reviewedBy: null,
      reviewedAt: null,
      createdAt: now,
    },
  ];

  const readJsonBody = async (req: import("node:http").IncomingMessage) => {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    const raw = Buffer.concat(chunks).toString("utf8");
    return raw ? JSON.parse(raw) : {};
  };

  return fakeApi(async (url, res, req) => {
    // Public V1 endpoints
    if (url.pathname === "/api/v1/prompts" && req.method === "GET") {
      const published = templates.filter((t) => t.status === "published");
      const items = filterPromptTemplates(published, {
        kind: url.searchParams.get("kind") as never,
        audience: url.searchParams.get("audience") as never,
        scenario: url.searchParams.get("scenario"),
        q: url.searchParams.get("q"),
      });
      return { items, total: items.length, revision: "browser-fixture" };
    }
    const pubDetail = /^\/api\/v1\/prompts\/([^/]+)$/.exec(url.pathname);
    if (pubDetail && req.method === "GET") {
      const slug = decodeURIComponent(pubDetail[1]!);
      const item = templates.find((t) => t.slug === slug && t.status === "published");
      if (!item) {
        res.statusCode = 404;
        return { code: "not_found" };
      }
      const related = templates.filter((t) => t.status === "published" && t.slug !== item.slug && t.kind === item.kind).slice(0, 4);
      return { item, related, revision: `rev-${item.slug}` };
    }

    // Admin endpoints
    if (url.pathname === "/api/admin/page-access") {
      return { name: "Test Admin" };
    }
    if (url.pathname === "/api/admin/prompts" && req.method === "GET") {
      const counts = {
        all: templates.length,
        published: templates.filter((t) => t.status === "published").length,
        draft: templates.filter((t) => t.status === "draft").length,
        archived: templates.filter((t) => t.status === "archived").length,
      };
      return {
        csrf: "browser-test-csrf",
        templates,
        counts,
        pendingProposalCount: proposals.filter((p) => p.status === "pending").length,
        curationEnabled: false,
        topics: INDUSTRY_TOPICS,
      };
    }
    if (url.pathname === "/api/admin/prompts" && req.method === "POST") {
      assert.equal(req.headers["x-csrf-token"], "browser-test-csrf");
      const body = await readJsonBody(req);
      const created: AdminPromptTemplate = {
        slug: body.slug,
        kind: body.kind,
        audience: body.audience,
        status: body.status ?? "draft",
        title: body.title,
        summary: body.summary,
        scenarios: resolvePromptScenarios(body.scenarios ?? []),
        modelFit: body.modelFit,
        modelEra: body.modelEra ?? "",
        filename: body.filename,
        variables: body.variables ?? [],
        body: body.body,
        tips: body.tips ?? [],
        relatedTopics: body.relatedTopics ?? [],
        sourceUrls: body.sourceUrls ?? [],
        sortOrder: body.sortOrder ?? 100,
        version: 1,
        reviewedAt: now,
        publishedAt: body.status === "published" ? now : null,
        createdAt: now,
        updatedAt: now,
      };
      templates.unshift(created);
      res.statusCode = 201;
      return { item: created };
    }
    if (url.pathname === "/api/admin/prompts/proposals" && req.method === "GET") {
      return {
        items: proposals,
        counts: {
          pending: proposals.filter((p) => p.status === "pending").length,
          approved: proposals.filter((p) => p.status === "approved").length,
          rejected: proposals.filter((p) => p.status === "rejected").length,
        },
      };
    }
    const rejectMatch = /^\/api\/admin\/prompts\/proposals\/(\d+)\/reject$/.exec(url.pathname);
    if (rejectMatch && req.method === "POST") {
      assert.equal(req.headers["x-csrf-token"], "browser-test-csrf");
      const id = Number(rejectMatch[1]);
      const idx = proposals.findIndex((p) => p.id === id);
      if (idx >= 0) {
        proposals[idx] = { ...proposals[idx]!, status: "rejected", reviewedAt: now, reviewedBy: "Test Admin" };
        return { proposal: proposals[idx] };
      }
      res.statusCode = 404;
      return { code: "not_found" };
    }
    return undefined;
  });
}

before(async () => {
  web = await startWebServer(buildPromptsFakeApi());
  chrome = await chromium.launch({ channel: "chromium" });
  safari = await webkit.launch();
});

after(async () => {
  await chrome?.close();
  await safari?.close();
  await web?.stop();
});

test("interactive filtering, URL sync, local saving, and variable slot rendering work end-to-end", async () => {
  const context = await chrome.newContext({ viewport: { width: 1280, height: 900 }, reducedMotion: "reduce" });
  try {
    const page = await context.newPage();

    await visit(page, `${web.origin}/prompts`);
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    await page.getByRole("tab", { name: /Developers & Agents/ }).click();
    await expect(page).toHaveURL(/audience=builder/);
    await page.getByRole("tab", { name: /Agent Configs/ }).click();
    await expect(page).toHaveURL(/kind=agent-config/);
    await expect(page.locator("main article")).toHaveCount(3);

    const firstCard = page.locator("main article").first();
    await expect(firstCard.getByRole("button", { name: /^Copy$/ })).toHaveCount(0);
    await firstCard.getByRole("button", { name: "Save template" }).click();
    await expect(firstCard.getByRole("button", { name: "Remove template from saved" })).toHaveAttribute("aria-pressed", "true");

    await page.getByRole("button", { name: "Reset filters" }).click();
    await expect(page).toHaveURL(/\/prompts$/);
    await page.reload();
    await page.waitForFunction(() => (globalThis as { __reactRouterDataRouter?: { state: { initialized: boolean } } }).__reactRouterDataRouter?.state.initialized);
    await page.getByRole("button", { name: /Saved only/ }).click();
    await expect(page.locator("main article")).toHaveCount(1);

    await visit(page, `${web.origin}/zh/prompts/workplace-writing-polish`);
    await expect(page.getByRole("heading", { level: 1 })).toContainText("职场写作与逻辑润色");
    await expect(page.getByRole("button", { name: "复制文件名" })).toBeVisible();
    await expect(page.locator("main aside").getByRole("heading", { name: "同方向推荐模板" })).toBeVisible();
    const asideState = await page.locator("main aside").evaluate((el) => ({
      position: getComputedStyle(el).position,
      overflowY: getComputedStyle(el).overflowY,
      clipped: el.scrollHeight - el.clientHeight,
    }));
    assert.notEqual(asideState.position, "sticky");
    assert.equal(asideState.overflowY, "visible");
    assert.ok(asideState.clipped <= 1);
    const preview = page.locator("pre").first();
    await expect(preview).toContainText("{{doc_type}}");
    const copyDisabledBtn = page.getByRole("button", { name: "填完变量后复制" });
    await expect(copyDisabledBtn).toBeDisabled();

    await page.getByRole("button", { name: "填入示例" }).click();
    await expect(page.getByText("已填 4 / 4")).toBeVisible();
    await expect(page.getByRole("button", { name: "一键复制" })).toBeEnabled();

    await page.getByRole("button", { name: "清空重置" }).click();
    await expect(page.getByText("已填 0 / 4")).toBeVisible();
    await expect(copyDisabledBtn).toBeDisabled();
  } finally {
    await context.close();
  }
});

test("/admin/prompts renders template list, creates a template, and manages AI proposals", async () => {
  const context = await chrome.newContext({ viewport: { width: 1280, height: 900 }, reducedMotion: "reduce" });
  try {
    const page = await context.newPage();
    await visit(page, `${web.origin}/admin/prompts`);
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    await expect(page.getByRole("table").getByText("agents-md-blueprint")).toBeVisible();

    // Switch to AI Proposals tab, verify update diff is visible, and reject it
    await page.getByRole("button", { name: /AI Proposals|AI 提案队列/ }).click();
    await expect(page.getByText("2027-q1")).toBeVisible();
    await page.getByRole("button", { name: /Reject|忽略/ }).first().click();
    await page.getByRole("button", { name: /Reject proposal|确认忽略/ }).click();
    await expect(page.getByRole("status")).toBeVisible();
  } finally {
    await context.close();
  }
});

for (const engine of ["Chromium", "WebKit"] as const) {
  test(`${engine}: prompts index and detail pages fit 320, 393, 711, and 941 viewports without horizontal overflow`, async () => {
    const browser = engine === "Chromium" ? chrome : safari;
    for (const width of [320, 393, 711, 941]) {
      const context = await browser.newContext({
        viewport: { width, height: 873 },
        isMobile: width < 941,
        reducedMotion: "reduce",
      });
      try {
        const page = await context.newPage();
        for (const path of ["/prompts", "/zh/prompts", "/prompts/agents-md-blueprint", "/zh/prompts/agents-md-blueprint"]) {
          await visit(page, `${web.origin}${path}`);
          await expect(page.locator("main h1")).toBeVisible();
          const scrollWidth = await page.evaluate(() => document.documentElement.scrollWidth);
          assert.ok(scrollWidth <= width + 1, `${engine} ${path} at ${width}px overflowed to ${scrollWidth}px`);
        }
      } finally {
        await context.close();
      }
    }
  });
}
