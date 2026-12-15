// The Chinese edition hint appears on the home page after hydration for Chinese-language browsers.
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { chromium, expect, type Browser, type Page } from "@playwright/test";
import { ENGLISH } from "@aihot/contracts/english";
import type { ReportDetail } from "@aihot/contracts/reports";
import { fakeApi, startWebServer, visit, type WebServer } from "./web-server.ts";

const report: ReportDetail = {
  kind: "daily", key: "2026-10-15", issueNumber: 1, title: "固定日报", generatedAt: "2026-10-15T00:00:00Z",
  lead: { title: "今日头条", leadParagraph: "固定导语。" }, leadItemId: "fixture", overview: "固定概览。",
  highlights: [], sections: [], flashes: [], cover: null, metrics: {}, readingMinutes: 1, prev: null, next: null, mentions: [],
};
const api = fakeApi((url, response, request) => {
  if (url.pathname === "/api/auth/options") return { password: true };
  if (url.pathname === "/api/admin/me") {
    if (request.headers.cookie?.includes("myhot_admin=fixture")) return { name: "Operator", csrf: "fixture-csrf", dev: false };
    response.statusCode = 401;
    return { code: "unauthorized" };
  }
  if (url.pathname === "/api/admin/nav-counts") return {};
  if (url.pathname === "/api/admin/settings") return { contact: { wechatQr: null, feishuQr: null }, targets: [], budgets: [] };
  if (/^\/api\/site(?:\/zh)?\/timeline$/.test(url.pathname)) return { cards: [], nextCursor: null, dayCounts: {}, hot: [], filters: { category: null, channel: null, tag: null } };
  if (/^\/api\/site(?:\/zh)?\/reports\/daily\/latest-page$/.test(url.pathname)) return { index: [{ key: report.key, issueNumber: 1 }], report };
});
let web: WebServer;
let browser: Browser;
before(async () => {
  web = await startWebServer(api);
  browser = await chromium.launch({ channel: "chromium" });
});
after(async () => { await browser?.close(); await web?.stop(); });

/** --chinese-hint-cover as a length in pixels. */
const cover = (page: Page) => page.evaluate(() => {
  const probe = document.body.appendChild(document.createElement("div"));
  probe.style.cssText = "position:absolute;width:1px;height:var(--chinese-hint-cover)";
  const height = probe.getBoundingClientRect().height;
  probe.remove();
  return height;
});

for (const viewport of [{ width: 390, height: 844 }, { width: 1280, height: 800 }]) {
  test(`at ${viewport.width}px the cover is the bar's reach while it shows, and 0 once it is closed`, { skip: ENGLISH === null }, async () => {
    const context = await browser.newContext({ viewport, locale: "zh-CN" });
    try {
      const page = await context.newPage();
      await visit(page, `${web.origin}/`);
      const bar = page.getByRole("region", { name: "中文版" });
      await expect(bar).toBeVisible();
      // The bar's place in the layout (its entrance moves it only by a transform, which does not change this).
      const reach = await bar.evaluate((el) => window.innerHeight - el.parentElement!.closest(".fixed")!.getBoundingClientRect().top);
      assert.equal(await cover(page), reach);
      assert.ok(reach > 44);
      await bar.getByRole("button", { name: "关闭语言提示" }).click();
      await expect(bar).toBeHidden();
      assert.equal(await page.evaluate(() => "chineseHint" in document.documentElement.dataset), false);
      assert.equal(await cover(page), 0);
    } finally {
      await context.close();
    }
  });
}

test("an English-language browser gets no Chinese hint", async () => {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, locale: "en-US" });
  try {
    const page = await context.newPage();
    await visit(page, `${web.origin}/`);
    await expect(page.getByRole("region", { name: "中文版" })).toHaveCount(0);
    assert.equal(await cover(page), 0);
  } finally {
    await context.close();
  }
});


test("admin defaults to English and remembers the chosen language on desktop and phone", async () => {
  for (const viewport of [{ width: 1366, height: 900 }, { width: 390, height: 844 }]) {
    const context = await browser.newContext({ viewport, locale: "zh-CN" });
    try {
      const page = await context.newPage();
      await visit(page, web.origin + "/admin/login");
      await expect(page.getByLabel("Admin password")).toBeVisible();
      await page.getByRole("button", { name: "中文", exact: true }).filter({ visible: true }).click();
      await expect(page.getByLabel("管理员密码")).toBeVisible();
      await context.addCookies([{ name: "myhot_admin", value: "fixture", url: web.origin }]);
      await visit(page, web.origin + "/admin/settings");
      await expect(page.getByRole("heading", { name: "设置", exact: true })).toBeVisible();
      await page.getByRole("button", { name: "EN", exact: true }).filter({ visible: true }).click();
      await expect(page.getByRole("heading", { name: "Settings", exact: true })).toBeVisible();
      await page.reload();
      await expect(page.getByRole("heading", { name: "About page QR codes", exact: true })).toBeVisible();
    } finally {
      await context.close();
    }
  }
});
