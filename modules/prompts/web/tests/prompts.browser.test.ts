// Browser interaction and responsive layout checks for modules/prompts (Chromium + WebKit).
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { chromium, expect, webkit, type Browser } from "@playwright/test";
import { fakeApi, startWebServer, visit, type WebServer } from "../../../../apps/web/tests/web-server.ts";

let web: WebServer;
let chrome: Browser;
let safari: Browser;

before(async () => {
  web = await startWebServer(fakeApi());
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

    // 1. Index filtering + URL synchronization
    await visit(page, `${web.origin}/prompts`);
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    await page.getByRole("tab", { name: /Developers & Agents/ }).click();
    await expect(page).toHaveURL(/audience=builder/);
    await page.getByRole("tab", { name: /Agent Configs/ }).click();
    await expect(page).toHaveURL(/kind=agent-config/);
    await expect(page.locator("main article")).toHaveCount(3);

    // Save one template locally (cards must not expose a raw Copy button), reset filters, and filter by Saved only across reload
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

    // 2. Detail page interactive slots (input, option pills, Fill examples, Clear), filename copy icon, non-sticky aside, and copy gating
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
    assert.ok(asideState.clipped <= 1, `detail aside should scroll naturally without clipping (clipped=${asideState.clipped}px)`);
    const preview = page.locator("pre").first();
    await expect(preview).toContainText("{{doc_type}}");
    await expect(preview).toContainText("{{draft}}");
    const copyDisabledBtn = page.getByRole("button", { name: "填完变量后复制" });
    await expect(copyDisabledBtn).toBeDisabled();

    // Pick option buttons and type custom draft (still 1 variable unfilled -> copy remains disabled)
    await page.getByRole("button", { name: "工作邮件", exact: true }).click();
    await page.getByRole("button", { name: "高管 / 决策层", exact: true }).click();
    await page.getByLabel(/原始草稿或要点/).fill("本周上线进度正常，风险已闭环。");
    await expect(preview).toContainText("工作邮件");
    await expect(preview).toContainText("高管 / 决策层");
    await expect(preview).toContainText("本周上线进度正常，风险已闭环。");
    await expect(preview).not.toContainText("{{draft}}");
    await expect(copyDisabledBtn).toBeDisabled();

    // Fill examples clears all remaining unfilled placeholders and unlocks Copy
    await page.getByRole("button", { name: "填入示例" }).click();
    await expect(page.getByText("已填 4 / 4")).toBeVisible();
    await expect(preview).not.toContainText("{{tone}}");
    await expect(page.getByRole("button", { name: "一键复制" })).toBeEnabled();

    // Clear resets back to 0 filled and disables Copy again
    await page.getByRole("button", { name: "清空重置" }).click();
    await expect(page.getByText("已填 0 / 4")).toBeVisible();
    await expect(preview).toContainText("{{draft}}");
    await expect(copyDisabledBtn).toBeDisabled();

    // 3. Language counterpart switch between /zh/prompts/:slug and /prompts/:slug
    await page.getByRole("button", { name: "更多", exact: true }).click();
    await page.getByRole("link", { name: "English", exact: true }).click();
    await expect(page).toHaveURL(/\/prompts\/workplace-writing-polish$/);
    await expect(page.getByRole("heading", { level: 1 })).toContainText("Workplace Writing");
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
