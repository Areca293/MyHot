// Failure mode: WeChat's in-app browser cannot save downloads, so the article offers "复制 Markdown" there
// instead; it copied with the async clipboard, which that browser does not have, and always failed.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { after, before, test } from "node:test";
import { chromium, expect, webkit, type Browser } from "@playwright/test";
import { fakeApi, itemDetail, startWebServer, visit, type WebServer } from "./web-server.ts";

const markdown = "# 复制检查\n\n固定正文";

const path = "/zh/items/article-actions";
const originalXUrl = "https://x.com/Example/status/1234567891234567890";
let web: WebServer;
let chrome: Browser;
before(async () => {
  web = await startWebServer(fakeApi((url, res) => {
    const en = !url.pathname.startsWith("/api/site/zh/");
    const route = url.pathname.replace("/api/site/zh/", "/api/site/");
    if (route === "/api/site/items/x-release") return itemDetail({
      id: "x-release", title: "X 的发布", channel: "x", readingMode: "summary-only", body: null,
      links: { original: originalXUrl }, xSource: { handle: "Example", likes: 0, reposts: 23 },
    });
    if (route === "/api/site/items/waiting-english") return en
      ? { editionPending: true, id: "waiting-english", availableLanguage: "zh" }
      : itemDetail({ id: "waiting-english", title: "此文章已发布中文版" });
    if (route === "/api/site/items/publisher-original" || route === "/api/site/items/publisher-original/original") {
      const original = en || url.searchParams.get("body") === "original" || route.endsWith("/original");
      const html = '<p>发布者书写的原文正文。</p><figure><img src="data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7" alt="原文图示"></figure>'
        + '<figure><video src="/fixture.mp4" controls preload="none" playsinline></video></figure><p><a href="https://www.youtube.com/watch?v=COJAZQM1aeQ">外部演示</a></p>';
      const translated = { zh: "<p>以前保存的译文。</p>", original: null, zhKind: "translation" as const, complete: true };
      return itemDetail({ id: "publisher-original", title: en ? "Publisher update" : "编辑标题",
        bodyLanguage: original ? "original" : "zh", hasTranslation: !en,
        body: original ? { ...translated, zh: null, original: html } : translated });
    }
    if (route === "/api/site/items/bilingual-brief") return itemDetail({
      id: "bilingual-brief", title: en ? "An example release" : "发布示例",
      summary: en ? "The release improves coding." : "此次发布改进了编程。",
      reason: en ? "An independent benchmark confirms the gain." : "独立基准证实了这一改进。",
    });
    if (route === "/api/site/reports/daily/2026-10-04") return {
      kind: "daily", key: "2026-10-04", generatedAt: "2026-10-04T00:00:00Z", issueNumber: 1,
      title: en ? "The daily issue" : "示例日报", leadItemId: "bilingual-brief",
      lead: { title: en ? "An example release" : "发布示例", leadParagraph: en ? "The day opened with a coding release." : "当天的头条是一项编程发布。" },
      sections: [{ key: "ai-models", label: "模型", items: [{
        itemId: "bilingual-brief", title: en ? "An example release" : "发布示例",
        summary: en ? "The release improves coding." : "此次发布改进了编程。",
        sourceName: "Example source", available: true, sourceUrl: "https://example.org/article",
      }] }],
      highlights: [], flashes: [], cover: null, metrics: {}, readingMinutes: 1, prev: null, next: null, overview: null, mentions: [],
    };
    if (route === "/api/site/reports/daily/navigation/2026-10-04") return { items: [] };
    if (url.pathname === `/api/site${path}`) return itemDetail({ id: "article-actions", title: "菜单检查" });
    if (url.pathname === `${path}/markdown`) {
      res.setHeader("Content-Type", "text/markdown; charset=utf-8");
      return res.end(markdown);
    }
  }));
  chrome = await chromium.launch({ channel: "chromium" });
});
after(async () => { await chrome?.close(); await web?.stop(); });

test("article actions support keyboard navigation and return focus on Escape", async (t) => {
  const page = await chrome.newPage({ viewport: { width: 1366, height: 900 } });
  t.after(() => page.close());
  await visit(page, web.origin + path);
  const trigger = page.getByRole("button", { name: "分享", exact: true }).filter({ visible: true });
  // With a mouse there is no 分享链接: sharing would only copy the link, which 复制链接 does.
  const first = page.getByRole("menuitem", { name: "复制链接", exact: true });
  const second = page.getByRole("menuitem", { name: "生成分享海报", exact: true });
  const last = page.getByRole("menuitem", { name: "导出 Markdown", exact: true });
  await trigger.press("Enter");
  await expect(first).toBeFocused();
  await expect(page.getByRole("menuitem", { name: "分享链接", exact: true })).toHaveCount(0);
  await first.press("ArrowDown");
  await expect(second).toBeFocused();
  await second.press("End");
  await expect(last).toBeFocused();
  await last.press("ArrowDown");
  await expect(first).toBeFocused();
  await first.press("ArrowUp");
  await expect(last).toBeFocused();
  await last.press("Home");
  await expect(first).toBeFocused();
  await first.press("Escape");
  await expect(page.getByRole("menu")).toHaveCount(0);
  await expect(trigger).toBeFocused();
  await trigger.press("ArrowUp");
  await expect(last).toBeFocused();
  await last.press("Shift+Tab");
  await expect(page.getByRole("menu")).toHaveCount(0);
  await expect(trigger).toBeFocused();
  await trigger.press("Space");
  await expect(first).toBeFocused();
  await first.press("Tab");
  await expect(page.getByRole("menu")).toHaveCount(0);
  await expect(trigger).not.toBeFocused();
  await trigger.click();
  await expect(first).toBeFocused();
  await page.getByRole("heading", { name: "菜单检查", exact: true }).click();
  await expect(page.getByRole("menu")).toHaveCount(0);
  await trigger.press("ArrowDown");
  await expect(first).toBeFocused();
  await first.press("ArrowUp");
  await expect(last).toBeFocused();
  const download = page.waitForEvent("download");
  await last.press("Enter");
  assert.equal(await readFile((await (await download).path())!, "utf8"), markdown);
  await expect(trigger).toBeFocused();
  await trigger.press("Enter");
  await first.press("ArrowDown");
  await second.press("Enter");
  const poster = page.getByRole("dialog", { name: "分享海报", exact: true });
  await expect(poster).toBeVisible();
  await poster.getByRole("button", { name: "关闭", exact: true }).click();
  await expect(poster).toHaveCount(0);
  await expect(trigger).toBeFocused();
});

// Safari does not focus a button when it is pressed, so pressing the open menu's trigger takes focus to nothing.
test("in Safari, pressing the trigger of an open menu closes it", async (t) => {
  const browser = await webkit.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1366, height: 900 } });
  await visit(page, web.origin + path);
  const trigger = page.getByRole("button", { name: "分享", exact: true }).filter({ visible: true });
  await trigger.click();
  await expect(page.getByRole("menuitem", { name: "复制链接", exact: true })).toBeFocused();
  await trigger.click();
  await expect(page.getByRole("menu")).toHaveCount(0);
});

test("in WeChat, 复制 Markdown copies the article without the async clipboard", async (t) => {
  const context = await chrome.newContext({
    viewport: { width: 1366, height: 900 },
    userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 MicroMessenger/8.0.50",
  });
  t.after(() => context.close());
  // As in WeChat: no async clipboard; a selection copy works, and what it copied is kept for the test.
  await context.addInitScript(() => {
    Object.defineProperty(Navigator.prototype, "clipboard", { get: () => undefined });
    document.execCommand = (command: string) => {
      if (command !== "copy") return false;
      (window as { copied?: string }).copied = (document.activeElement as HTMLTextAreaElement | null)?.value;
      return true;
    };
  });
  const page = await context.newPage();
  await visit(page, web.origin + path);
  await page.getByRole("button", { name: "分享" }).filter({ visible: true }).click();
  await page.getByRole("menuitem", { name: "复制 Markdown" }).click();
  await expect(page.getByRole("status")).toHaveText("Markdown 已复制");
  assert.equal(await page.evaluate(() => (window as { copied?: string }).copied), markdown);
});


test("the same article and issue render their editorial copy in both reader languages", async (t) => {
  const page = await chrome.newPage({ viewport: { width: 1400, height: 900 } });
  t.after(() => page.close());
  for (const [prefix, labels] of [["/zh", ["AI 导读", "独立基准证实了这一改进。", "当天的头条是一项编程发布。"]], ["", ["AI brief", "An independent benchmark confirms the gain.", "The day opened with a coding release."]]] as const) {
    await page.goto(`${web.origin}${prefix}/items/bilingual-brief`);
    await expect(page.getByText(labels[0], { exact: true })).toBeVisible();
    await expect(page.getByText(labels[1], { exact: true }).filter({ visible: true })).toBeVisible();
    await page.goto(`${web.origin}${prefix}/daily/2026-10-04`);
    await expect(page.getByText(labels[2], { exact: true })).toBeVisible();
  }
});


test("summary-only X posts show their handle, original link and only metrics actually returned", async (t) => {
  const page = await chrome.newPage({ viewport: { width: 390, height: 844 } });
  t.after(() => page.close());
  await visit(page, web.origin + "/zh/items/x-release");
  await expect(page.getByText("· @Example · X", { exact: true }).filter({ visible: true })).toBeVisible();
  await expect(page.getByText("0 赞", { exact: true }).filter({ visible: true })).toBeVisible();
  await expect(page.getByText("23 转发", { exact: true }).filter({ visible: true })).toBeVisible();
  await expect(page.getByText(/^\d+ 回复$/).filter({ visible: true })).toHaveCount(0);
  await expect(page.getByRole("link", { name: /原推/ }).filter({ visible: true }).first()).toHaveAttribute("href", originalXUrl);
  await expect(page.getByRole("link", { name: "原始出处" })).toHaveAttribute("href", originalXUrl);
});


test("an English permalink with unfinished copy offers the available Chinese edition", async (t) => {
  for (const viewport of [{ width: 1366, height: 900 }, { width: 390, height: 844 }]) {
    const page = await chrome.newPage({ viewport });
    t.after(() => page.close());
    await visit(page, web.origin + "/items/waiting-english");
    await expect(page.getByRole("heading", { name: "English edition pending" })).toBeVisible();
    await expect(page.getByText("此文章已发布中文版")).toHaveCount(0);
    await page.getByRole("link", { name: "Read the Chinese edition", exact: true }).click();
    await expect(page).toHaveURL(web.origin + "/zh/items/waiting-english");
    await expect(page.getByRole("heading", { name: "此文章已发布中文版" })).toBeVisible();
  }
});


test("the article opens on the publisher's words, picture and video in either reader language", async (t) => {
  const page = await chrome.newPage({ viewport: { width: 390, height: 844 } });
  t.after(() => page.close());
  for (const prefix of ["/zh", ""]) {
    await visit(page, `${web.origin}${prefix}/items/publisher-original${prefix ? "" : "?body=original"}`);
    await expect(page.getByText(prefix ? "正文 · 原文" : "Full text · Original", { exact: true })).toBeVisible();
    await expect(page.getByText("发布者书写的原文正文。")).toBeVisible();
    await expect(page.getByAltText("原文图示", { exact: true })).toBeVisible();
    const video = page.locator("video");
    await expect(video).toBeVisible();
    await expect(video).toHaveJSProperty("controls", true);
    await expect(video).toHaveJSProperty("preload", "none");
    await expect(page.getByRole("link", { name: "外部演示" })).toHaveAttribute("href", "https://www.youtube.com/watch?v=COJAZQM1aeQ");
    await expect(page.getByText("以前保存的译文。")).toHaveCount(0);
  }
  await visit(page, web.origin + "/zh/items/publisher-original?body=zh");
  await expect(page.getByText("以前保存的译文。")).toBeVisible();
  await visit(page, web.origin + "/zh/items/publisher-original/original");
  await expect(page.getByText("发布者书写的原文正文。")).toBeVisible();
});
