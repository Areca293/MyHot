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
    modelEra: idx === 0 ? "2027-q1" : "2026-q4",
    sourceUrls: [],
    sortOrder: (idx + 1) * 10,
    version: idx === 0 ? 2 : 1,
    reviewedAt: now,
    publishedAt: now,
    previousSnapshot: idx === 0
      ? {
          ...catalogTemplateToInput(tpl, 10, "2026-q4"),
          version: 1,
          status: "published" as const,
          reviewedAt: now,
          publishedAt: now,
          savedAt: now,
          savedBy: "auto:llm-review",
          proposalId: 102,
        }
      : null,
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
      modelUsed: "fake-curator",
      reviewState: "passed",
      reviewScore: 84,
      reviewRiskLevel: "low",
      reviewDetail: {
        guard: { passed: true, failures: [] },
        scores: { utility: 85, differentiation: 78, bilingual: 86, faithfulness: 80, safety: 96 },
        riskFlags: [],
        reason: { zh: "结构完整、双语一致且无安全隐患，观察模式通过。", en: "Well-structured bilingual refresh with no safety risks; passed in shadow mode." },
        reviewerModel: "fake-judge",
        reviewedAt: now,
        decision: "shadow_pass",
      },
      reviewedBy: null,
      reviewedAt: null,
      createdAt: now,
    },
    {
      id: 102,
      proposalKind: "update",
      targetSlug: "structured-distill",
      status: "approved",
      fingerprint: "fp-browser-test-102",
      draft: {
        ...catalogTemplateToInput(PROMPT_TEMPLATES[0]!, 10, "2027-q1"),
        modelFit: { zh: "自动发布更新至 2027 Q1", en: "Auto-published refresh for 2027 Q1" },
      },
      rationale: { zh: "自动评审通过并发布。", en: "Auto-reviewed and published." },
      sourceArticleIds: [],
      sourceUrls: ["https://example.org/auto-refresh"],
      targetCurrent: templates[0]!,
      modelUsed: "fake-curator",
      reviewState: "passed",
      reviewScore: 88,
      reviewRiskLevel: "low",
      reviewDetail: {
        guard: { passed: true, failures: [] },
        scores: { utility: 88, differentiation: 82, bilingual: 90, faithfulness: 85, safety: 97 },
        riskFlags: [],
        reason: { zh: "高分通过自动评审并已发布。", en: "Passed automated review with high confidence and published." },
        reviewerModel: "fake-judge",
        reviewedAt: now,
        decision: "auto_published",
      },
      reviewedBy: "auto:llm-review",
      reviewedAt: now,
      createdAt: now,
    },
    {
      id: 103,
      proposalKind: "new",
      targetSlug: null,
      status: "rejected",
      fingerprint: "fp-browser-test-103",
      draft: {
        ...catalogTemplateToInput(PROMPT_TEMPLATES[1]!, 100, "2027-q1"),
        slug: "unsafe-shell-prompt",
        title: { zh: "不安全脚本执行模板", en: "Unsafe Shell Execution Template" },
      },
      rationale: { zh: "测试硬门槛拦截展示。", en: "Test deterministic guard rejection display." },
      sourceArticleIds: [],
      sourceUrls: ["https://example.org/unsafe-shell"],
      targetCurrent: null,
      modelUsed: "fake-curator",
      reviewState: "failed_guard",
      reviewScore: null,
      reviewRiskLevel: "high",
      reviewDetail: {
        guard: {
          passed: false,
          failures: [
            {
              code: "security_dangerous_command",
              message: { zh: "包含危险执行命令：remote_pipe_exec", en: "Contains dangerous shell commands: remote_pipe_exec" },
            },
          ],
        },
        riskFlags: ["security_dangerous_command"],
        reason: { zh: "命中危险命令硬门槛，已自动拒绝。", en: "Blocked by dangerous command hard guard and auto-rejected." },
        reviewerModel: null,
        reviewedAt: now,
        decision: "auto_rejected_guard",
      },
      reviewedBy: "auto:guard",
      reviewedAt: now,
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

    // Admin endpoints require an authenticated admin session cookie
    if (url.pathname.startsWith("/api/admin/")) {
      if (!req.headers.cookie?.includes("myhot_admin=fixture")) {
        res.statusCode = 401;
        return { code: "unauthorized", detail: "Sign in to the admin first." };
      }
      if (url.pathname === "/api/admin/me") {
        return { name: "Test Admin", csrf: "browser-test-csrf", dev: false };
      }
      if (url.pathname === "/api/admin/nav-counts") {
        const pending = proposals.filter((p) => p.status === "pending").length;
        return {
          feedback: 2,
          sources: 1,
          runs: 0,
          ...(pending > 0 ? { modules: { "prompts-proposals": pending } } : {}),
        };
      }
      if (url.pathname === "/api/admin/content" && req.method === "GET") {
        return { rows: [] };
      }
      if (url.pathname === "/api/admin/page-access") {
        return { name: "Test Admin" };
      }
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
        autoReviewEnabled: true,
        autoPublishEnabled: false,
        autoPublishQuota: {
          windowDays: 7,
          newUsed: 1,
          newLimit: 4,
          updateUsed: 2,
          updateLimit: 6,
        },
        topics: INDUSTRY_TOPICS,
      };
    }
    const rollbackMatch = /^\/api\/admin\/prompts\/([^/]+)\/rollback$/.exec(url.pathname);
    if (rollbackMatch && req.method === "POST") {
      assert.equal(req.headers["x-csrf-token"], "browser-test-csrf");
      const slug = decodeURIComponent(rollbackMatch[1]!);
      const idx = templates.findIndex((t) => t.slug === slug);
      if (idx < 0) {
        res.statusCode = 404;
        return { code: "not_found" };
      }
      const cur = templates[idx]!;
      const prev = cur.previousSnapshot;
      if (!prev) {
        res.statusCode = 409;
        return { code: "no_previous_revision", detail: "No saved snapshot to rollback." };
      }
      const restored: AdminPromptTemplate = {
        ...cur,
        status: prev.status,
        kind: prev.kind,
        audience: prev.audience,
        title: prev.title,
        summary: prev.summary,
        scenarios: resolvePromptScenarios(prev.scenarios),
        modelFit: prev.modelFit,
        modelEra: prev.modelEra,
        filename: prev.filename,
        variables: prev.variables,
        body: prev.body,
        tips: prev.tips,
        relatedTopics: [...prev.relatedTopics],
        sourceUrls: [...prev.sourceUrls],
        sortOrder: prev.sortOrder,
        version: cur.version + 1,
        previousSnapshot: null,
        updatedAt: now,
      };
      templates[idx] = restored;
      for (let i = 0; i < proposals.length; i++) {
        if (proposals[i]!.targetSlug === slug) {
          proposals[i] = { ...proposals[i]!, targetCurrent: restored };
        }
      }
      return { item: restored, restoredFromVersion: prev.version };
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

test("/admin/prompts integrates with the main admin sidebar, locale switching, toast feedback, badge counts, and auth redirect", async () => {
  // Unauthenticated access redirects to login via admin-layout and is never cached
  const unauth = await fetch(`${web.origin}/admin/prompts`, { redirect: "manual" });
  assert.equal(unauth.status, 302);
  assert.equal(unauth.headers.get("location"), "/api/auth/login?return=%2Fadmin%2Fprompts");
  assert.match(unauth.headers.get("cache-control") ?? "", /no-store/);

  const context = await chrome.newContext({ viewport: { width: 1280, height: 900 }, reducedMotion: "reduce" });
  try {
    await context.addCookies([{ name: "myhot_admin", value: "fixture", url: web.origin }]);
    const page = await context.newPage();

    // Start on /admin/content and click into /admin/prompts from the unified main sidebar
    await visit(page, `${web.origin}/admin/content`);
    const sidebar = page.locator("aside");
    const promptsLink = sidebar.getByRole("link", { name: /Prompt templates/ });
    await expect(promptsLink).toBeVisible();
    await expect(promptsLink).toContainText("1");
    await promptsLink.click();
    await expect(page).toHaveURL(/\/admin\/prompts$/);

    // Full main admin navigation, sign-out button, and active state stay visible on /admin/prompts
    for (const label of ["Content diagnostics", "Sources", "Feedback", "Prompt templates", "Runs", "Models and usage", "Settings", "Audit log"]) {
      await expect(sidebar.getByRole("link", { name: new RegExp(label) })).toBeVisible();
    }
    await expect(sidebar.getByRole("link", { name: /Prompt templates/ })).toHaveAttribute("aria-current", "page");
    await expect(sidebar.getByRole("button", { name: "Sign out" })).toBeVisible();
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("Prompt & Template Management");
    await expect(page.getByRole("table").getByText("agents-md-blueprint")).toBeVisible();

    // Switch admin language to Chinese and verify both sidebar and page update live & persist across routes
    await sidebar.getByRole("button", { name: "中文", exact: true }).click();
    await expect(sidebar.getByRole("link", { name: /提示词模板/ })).toBeVisible();
    await expect(sidebar.getByRole("link", { name: /内容诊断/ })).toBeVisible();
    await expect(sidebar.getByRole("button", { name: "退出登录" })).toBeVisible();
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("提示词与模板管理");

    await sidebar.getByRole("link", { name: /内容诊断/ }).click();
    await expect(page).toHaveURL(/\/admin\/content$/);
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("内容诊断");
    await sidebar.getByRole("link", { name: /提示词模板/ }).click();
    await expect(page).toHaveURL(/\/admin\/prompts$/);
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("提示词与模板管理");

    // Create a template and verify CSRF-checked write + unified Toaster notification
    const fieldControl = (label: string) => page.locator("label", { hasText: label }).locator("input, textarea").first();
    await page.getByRole("button", { name: "+ 新建模板" }).click();
    await page.getByPlaceholder("例如 agents-md-spec").fill("unified-admin-test-tpl");
    await fieldControl("中文标题").fill("统一后台测试模板");
    await fieldControl("英文标题").fill("Unified Admin Test Template");
    await fieldControl("中文摘要").fill("验证统一后台下的新建模板流程。");
    await fieldControl("英文摘要").fill("Verify creating a template inside the unified admin shell.");
    await fieldControl("适配模型说明（中文）").fill("通用模型");
    await fieldControl("适配模型说明（英文）").fill("General models");
    await page.getByPlaceholder("中文建议").fill("保持清晰变量说明");
    await page.getByPlaceholder("英文建议").fill("Keep variable hints clear");
    await page.getByRole("button", { name: "保存并发布" }).click();
    await expect(page.getByRole("status")).toContainText("模板已创建并发布。");
    await expect(page.getByRole("table").getByText("unified-admin-test-tpl")).toBeVisible();

    // Switch to AI Proposals tab, verify auto-review score/dimensions/badges, localized diff & judge reason in ZH/EN, reject pending, and test one-click rollback
    await page.getByRole("button", { name: /AI 提案队列/ }).click();
    await expect(page.getByText("自动评审：开启")).toBeVisible();
    await expect(page.getByText("总分 84")).toBeVisible();
    await expect(page.getByText("低风险")).toBeVisible();
    await expect(page.getByText("2027 Q1 新一代长上下文模型")).toBeVisible();
    await expect(page.getByText("结构完整、双语一致且无安全隐患，观察模式通过。")).toBeVisible();

    await sidebar.getByRole("button", { name: "EN", exact: true }).click();
    await expect(page.getByText("Auto-review: ON")).toBeVisible();
    await expect(page.getByText("Score 84")).toBeVisible();
    await expect(page.getByText("Low risk")).toBeVisible();
    await expect(page.getByText("2027 Q1 long-context models")).toBeVisible();
    await expect(page.getByText("Well-structured bilingual refresh with no safety risks; passed in shadow mode.")).toBeVisible();

    // Switch proposal status filter to "All" to verify auto:guard & auto:llm-review observability badges + riskFlags
    await page.locator("select").first().selectOption("all");
    await expect(page.getByText("Auto: auto:llm-review")).toBeVisible();
    await expect(page.getByText("Auto: auto:guard")).toBeVisible();
    await expect(page.getByText("security_dangerous_command").first()).toBeVisible();
    await expect(page.getByText("High risk")).toBeVisible();

    // Reject pending proposal #101 and verify badge clears
    await page.getByRole("button", { name: "Reject", exact: true }).first().click();
    await page.getByRole("button", { name: "Reject proposal", exact: true }).click();
    await expect(page.getByRole("status")).toContainText("Proposal rejected.");
    await expect(sidebar.getByRole("link", { name: /Prompt templates/ })).not.toContainText("1");

    // Back to Templates tab: execute one-click rollback on structured-distill (v2 -> v1, becomes v3) and verify Toast + button disappears
    await page.getByRole("button", { name: /Templates \(/ }).click();
    const rollbackBtn = page.getByRole("button", { name: "Rollback", exact: true }).first();
    await expect(rollbackBtn).toBeVisible();
    await rollbackBtn.click();
    await expect(page.getByRole("dialog")).toContainText("v2");
    await expect(page.getByRole("dialog")).toContainText("v1");
    await page.getByRole("button", { name: "Confirm rollback", exact: true }).click();
    await expect(page.getByRole("status")).toContainText("Template rolled back to previous version and cache invalidated.");
    await expect(page.getByRole("button", { name: "Rollback", exact: true })).toHaveCount(0);
    await expect(page.getByRole("table")).toContainText("v3");
  } finally {
    await context.close();
  }
});

test("/admin/prompts keeps desktop and mobile admin navigation usable without overflow in Chinese and English", async () => {
  for (const locale of ["zh", "en"] as const) {
    for (const width of [320, 393, 669, 941, 1280]) {
      const context = await chrome.newContext({
        viewport: { width, height: 873 },
        isMobile: width < 941,
        reducedMotion: "reduce",
      });
      try {
        await context.addCookies([
          { name: "myhot_admin", value: "fixture", url: web.origin },
          { name: "myhot_admin_locale", value: locale, url: web.origin },
        ]);
        const page = await context.newPage();
        await visit(page, `${web.origin}/admin/prompts`);
        await expect(page.locator("main h1")).toHaveText(locale === "zh" ? "提示词与模板管理" : "Prompt & Template Management");
        const navLabel = locale === "zh" ? /提示词模板/ : /Prompt templates/;
        const contentLabel = locale === "zh" ? /内容诊断/ : /Content diagnostics/;
        const visibleNav = page.locator("nav").filter({ visible: true }).first();
        await expect(visibleNav.getByRole("link", { name: navLabel })).toHaveAttribute("aria-current", "page");
        await expect(visibleNav.getByRole("link", { name: contentLabel })).toBeVisible();
        const scrollWidth = await page.evaluate(() => document.documentElement.scrollWidth);
        assert.ok(scrollWidth <= width + 1, `/admin/prompts (${locale}) at ${width}px overflowed to ${scrollWidth}px`);

        // Also check AI Proposals tab (showing score grid, risk badges, and safety-valve strip) has zero horizontal overflow
        const propTabLabel = locale === "zh" ? /AI 提案队列/ : /AI Proposals/;
        await page.getByRole("button", { name: propTabLabel }).click();
        await page.locator("select").first().selectOption("all");
        const propScrollWidth = await page.evaluate(() => document.documentElement.scrollWidth);
        assert.ok(propScrollWidth <= width + 1, `/admin/prompts proposals (${locale}) at ${width}px overflowed to ${propScrollWidth}px`);
      } finally {
        await context.close();
      }
    }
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
