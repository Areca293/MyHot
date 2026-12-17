// Failures: an unbroken URL in a report's lead widened the phone layout and pushed the fifth tab off
// screen; an open "另外 N 家也报道了" took its longest title's width and scrolled a narrow desktop window
// sideways (2026-10-16). Pages must fit the window at phone, narrow-phone, unfolded-foldable (669 upright,
// 711 for an Android foldable, which reads the desktop pages beside the rail) and full-sidebar (941) widths.
// Narrow desktops read in one column (2026-10-30): what a side column holds there (an article's reason,
// topics, original and outline; the switch between reports) must stay within reach.
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { chromium, webkit, expect, type Browser, type Page } from "@playwright/test";
import type { ReportDetail, ReportKind } from "@aihot/contracts/reports";
import type { AdminAudit, AdminContentSearch, AdminFeedback, AdminModels, AdminProvidersOverview, AdminRuns, AdminSettings, AdminSources, Timestamp } from "@aihot/contracts/admin";
import { ADMIN } from "@aihot/site";
import { FIXTURE_AT as at, fakeApi, feedItem, itemDetail, startWebServer, visit, type WebServer } from "./web-server.ts";

const ts = at as Timestamp;
const longText = "查看完整说明 https://example.org/announcements/" + "a".repeat(100) + "。";
const longTitle = "一条很长的标题".repeat(30);
const keys = { daily: "2026-10-15", weekly: "2026-W42", monthly: "2026-10" };
const groupCard = { key: "g1", anchorAt: at, item: feedItem({ id: "rep-1", title: "代表文章" }), group: { factId: "f1", additionalSourceCount: 1, reportCount: 2, memberIds: ["rep-1"] } };
const outline = Array.from({ length: 4 }, (_, i) => ({ id: `part-${i}`, level: 2, text: `第${i + 1}部分` }));
const article = itemDetail({
  id: "fit", title: "宽度检查文章", topics: [{ slug: "fixture-topic", name: "固定主题" }], outline,
  body: { zh: outline.map((o) => `<h2 id="${o.id}">${o.text}</h2><p>${"固定正文。".repeat(40)}</p>`).join(""), original: null, zhKind: "original", complete: true },
});

const api = fakeApi((url) => {
  const path = url.pathname;
  if (path === "/api/site/zh/items/fit") return article;
  if (path === "/api/admin/me") return { name: "Fixture admin", csrf: "fixture", dev: false };
  if (path === "/api/admin/nav-counts") return { feedback: 1, sources: 1, runs: 1 };
  if (path === "/api/admin/runs") return {
    checkedAt: ts,
    processes: [{ role: "worker", pid: 1234, host: "worker-primary-host.internal", release: "v1.0.0", startedAt: ts, at: ts, alive: true }],
    queues: [{ name: "content.analyze", state: "active", n: 4, oldest: ts }],
    failedJobs: [{ name: "sources.fetch", failed: 2, last: ts, last_output: "HTTP 503 upstream temporarily unavailable while fetching feed" }],
    timeline: [{ id: 1, job: "reports.compose", started_at: ts, finished_at: ts, status: "ok", error: null }],
    jobs: [{ job: "reports.compose", started_at: ts, finished_at: ts, status: "skipped", error: null, failed_24h: 0, runs_24h: 1 }],
    grouping: { waiting: 1, needsAttention: 1, items: [{ articleId: "art-1", title: longTitle, since: ts, failed: false, recovery: "manual", receiptId: 42, error: "Provider rate limit exceeded while grouping" }] },
    lagging: [
      { id: "openai-blog", name: "OpenAI Engineering Blog", kind: "rss", health: "failing", fail_count: 3, last_ok_at: ts, last_fetch_at: ts, next_fetch_at: ts, interval_minutes: 30, last_error: "HTTP 502 Bad Gateway from upstream CDN" },
      { id: "demis-hassabis", name: "Demis Hassabis", kind: "rss", health: "ok", fail_count: 0, last_ok_at: ts, last_fetch_at: ts, next_fetch_at: ts, interval_minutes: 60, last_error: null },
    ],
    receipts: { counts: { received: 120, unknown: 1 }, issues: [{ id: 99, service: "openrouter", model: "baidu/ernie-5.5-flash-preview:free", purpose: "analyze_article", subject: "art-1", status: "unknown", attempts: 1, error: "socket hang up before response body", created_at: ts, updated_at: ts }] },
    errors: [{ error: "Provider timeout after 120s", n: 3, last: ts, example: "art-1" }],
    retrying: { count: 2, next: ts },
    ingest: [{ client: "external-feed", kind: "batch", status: "ok", error: null, summary: { count: 5 }, created_at: ts }],
  } satisfies AdminRuns;
  if (path === "/api/admin/sources") return {
    page: 1, hasMore: false, window: "7d",
    totals: { total: 10, enabled: 8, failing: 1, degraded: 1 },
    summary: { sources: 10, fetches: 100, success: 0.95, ingested: 40, selected: 8, stories: 5 },
    useLabels: { deals: "Deals" },
    rows: [{
      id: "rss-princeton-citp", name: "Princeton Center for Information Technology Policy", kind: "rss", enabled: true, health: "degraded", fail_count: 1,
      last_error: null, last_ok_at: ts, last_fetch_at: ts, next_fetch_at: ts, interval_minutes: 45,
      tier: "T1", tags: ["domain:developer-tools", "domain:software-engineering", "source:project-releases"], selection_class: null, first_party: true, participation_mode: "editorial", uses: ["deals"],
      icon_url: null, updated_at: ts,
      metrics: {
        fetches: { total: 13, ok: 10, notModified: 2, failed: 1, providerFailed: 0, budget: 0, found: 20, created: 12, detailAttempts: 5, detailFailures: 1, averageMs: 420 },
        funnel: { ingested: 12, prefilterPassed: 10, prefilterBlocked: 2, pool: 8, selected: 4, skipped: 2, pending: 0 },
        contribution: { discoveries: 12, duplicateDiscoveries: 1, stories: 3 },
        rates: { success: 0.98, prefilterPass: 0.83, selected: 0.33, exclusive: 0.67 },
        qualityScore: 88, qualityTier: "A",
      },
    }],
  } satisfies AdminSources;
  if (path === "/api/admin/settings") return {
    contact: { wechatQr: "/contact/qr-wechat.png" },
    budgets: [
      { service: "fortytwo", per_minute: 10, per_hour: 250, per_day: 6000, note: "Synced from .env", updated_at: ts, used_minute: 2, used_hour: 45, used_day: 320 },
      { service: "openrouter", per_minute: 20, per_hour: 1000, per_day: 1000, note: "Synced from .env", updated_at: ts, used_minute: 1, used_hour: 22, used_day: 180 },
      { service: "twitter-brightdata", per_minute: 30, per_hour: 140, per_day: 140, note: "Synced from .env", updated_at: ts, used_minute: 0, used_hour: 10, used_day: 60 },
    ],
  } satisfies AdminSettings;
  if (path === "/api/admin/models") return {
    days: 7,
    fortytwo: {
      model: "deepseek/deepseek-v4.1-flash-1017:free", blocked: null, billing: null, priceVerifiedAt: at, priceCurrent: true,
      pendingBilling: 0,
      used: { rpm: 3, rph: 48, hourlyInput: 120000, hourlyOutput: 24000, dailyInput: 800000, dailyOutput: 150000, reserved: 0, inFlight: 1, minuteReset: ts, hourReset: ts, dayReset: ts },
      limits: { hard: { rpm: 10, rph: 250, hourlyInput: 500000, hourlyOutput: 100000, dailyInput: 3000000, dailyOutput: 1000000 }, soft: { rpm: 9, rph: 240, hourlyInput: 475000, hourlyOutput: 95000, dailyInput: 2850000, dailyOutput: 950000 } },
      remaining: { rpm: 7, rph: 202, hourlyInput: 380000, hourlyOutput: 76000, dailyInput: 2200000, dailyOutput: 850000 },
      concurrency: 4, cooldowns: [], circuitUntil: null, failovers: [],
    },
    cloudflare: null,
    capabilities: [{
      key: "score", label: "精选评分", env: "SCORE_MODEL", defaultModel: "fortytwo-deepseek-free", vision: false,
      current: { model: "fortytwo-deepseek-free", source: "default" },
      fallback: { model: "openrouter-ernie-free", primaryPaused: false, backupPaused: false, nextProbeAt: null },
      usage: [{
        purpose: "prefilter_batch", service: "fortytwo", model: "deepseek/deepseek-v4.1-flash-1017:free",
        promptVersion: "prefilter@20eab36cc7+b45f2b6869100cf04cc0931e8747f08cfd34a79be02da9d950d8b954599fbe9f",
        calls: 120, ok: 118, failed: 2, unknown: 0, p50: 1400, p95: 4200, tokensIn: 240000, tokensCached: 60000, tokensOut: 32000,
        fortytwo: { cachedInputTokens: 60000, uncachedInputTokens: 180000, reasoningTokens: 12000, totalTokens: 272000, billedCalls: 0 },
        actualCost: 0, currency: "USD", estimate: null,
      }],
    }],
    choices: [{ key: "fortytwo-deepseek-free", service: "fortytwo", vision: false }],
    history: [{ id: 1, at: ts, actor: "admin:owner", subject: "capability:score", reason: "Switch to Fortytwo free route", before: { model: "default", source: "default" }, after: { model: "fortytwo-deepseek-free", source: "admin" } }],
  } satisfies AdminModels;
  if (path === "/api/admin/providers") return {
    days: 7,
    totals: { calls: 200, tokensFresh: 300000, tokensCached: 100000, tokensOut: 40000, neurons: 1200, credits: 50, spendByCurrency: { USD: { actual: 0, estimate: 0.12 } } },
    providers: [{
      id: "fortytwo", configured: true, billingModel: "free_rolling", tier: 1, health: null, official: null, syncCapability: "ledger_only",
      quotas: [
        { name: "dailyInput", used: 800000, limit: 3000000, softCap: 2850000, resetAt: at, held: 0, source: "ledger_only" },
        { name: "dailyOutput", used: 150000, limit: 1000000, softCap: 950000, resetAt: at, held: 0, source: "ledger_only" },
      ],
      tariff: [], period: { calls: 120, tokensFresh: 180000, tokensCached: 60000, tokensOut: 32000, neurons: 0, credits: 0, spendByCurrency: {} },
      runwayHours: null, priceVerifiedAt: at,
    }],
    dailySeries: [{ day: "2026-10-04", provider: "fortytwo", calls: 120, tokensFresh: 180000, tokensCached: 60000, tokensOut: 32000, neurons: 0, credits: 0, spendByCurrency: {} }],
    byPurpose: [{ purpose: "score_article", calls: 120, tokensFresh: 180000, tokensCached: 60000, tokensOut: 32000, neurons: 0, credits: 0, spendByCurrency: { USD: { actual: 0, estimate: 0.12 } } }],
    recentEvents: [{ at: ts, provider: "fortytwo", model: "deepseek/deepseek-v4.1-flash-1017:free", kind: "rate_limit", detail: "rpm soft quota reached, pacing inline" }],
  } satisfies AdminProvidersOverview;
  if (path === "/api/admin/audit") return {
    page: 1,
    rows: [
      {
        id: 1, actor: "grouping", action: "story.merge", subject: "story:1407",
        reason: "同一事件（SAME_STORY，复核 SAME_STORY）：OpenAI launches GPT-6.3 Astra with native audio/video, persistent mode, and benchmark gains | Conductor 0.104.4 adds GPT-6.3 Astra model for Codex",
        before: { storyId: 1407, mergedInto: null }, after: { storyId: 1407, mergedInto: 1402 }, created_at: ts,
      },
      {
        id: 2, actor: "ops:manual", action: "content.translation.retry", subject: "content:r5jgb62rqfl88e8ohmztpom87",
        reason: "Retry exhausted Chinese copy after service recovery",
        before: null, after: null, created_at: ts,
      },
      {
        id: 3, actor: "ops.recover", action: "receipt.release", subject: "receipt:16569",
        reason: "结果未知，自动放行一次",
        before: { status: "unknown" }, after: { status: "failed" }, created_at: ts,
      },
    ],
  } satisfies AdminAudit;
  if (path === "/api/admin/content") return {
    rows: [{ id: "art-1", title: longTitle, url: "https://example.org/post-1", source: "OpenAI Official Engineering Blog", discovered_at: ts, processing_state: "analyzed", visibility: "public", selected: true, score: 88, category: "software-release", tags: ["domain:developer-tools", "domain:software-engineering", "domain:network-distributed"] }],
  } satisfies AdminContentSearch;
  if (path === "/api/admin/feedback") return {
    page: 1, counts: { new: 1 }, kinds: { bug: 1 }, ideas: [{ idea: "Mobile layout polish", people: 2 }], bans: [],
    rows: [{ id: 7, content: longText, email: "reader@example.com", page_url: "https://example.org/very/long/path/" + "x".repeat(60), screenshot: null, source_hash: "abc123456789", status: "new", kind: "bug", idea: null, note: null, created_at: ts, updated_at: ts, banned: false, email_banned: false, from_source: 1 }],
  } satisfies AdminFeedback;
  if (path === "/api/site/zh/topics") return { groups: [], topics: [] };
  if (path === "/api/site/zh/hot") return { computedAt: at, windowHours: 48, entries: [] };
  if (path === "/api/site/zh/timeline") return { filters: { channel: "all", category: null, tag: null }, cards: [groupCard], nextCursor: null, hot: null, dayCountAnchors: { "2026-10-04": Array(1).fill(Date.parse(at)) } };
  if (path === "/api/site/zh/groups/f1/reports") {
    return { factId: "f1", reports: [
      { id: "rep-1", title: "代表文章", source: { name: "Fixture" }, timelineAt: at, originalUrl: "https://example.org/1" },
      { id: "other-2", title: longTitle, source: { name: "Fixture" }, timelineAt: at, originalUrl: "https://example.org/2" },
    ] };
  }
  const match = /^\/api\/site\/zh\/reports\/(daily|weekly|monthly)\/latest-page$/.exec(path);
  if (match) {
    const kind = match[1] as ReportKind;
    const report: ReportDetail = {
      kind, key: keys[kind], issueNumber: 1, title: "报告宽度", generatedAt: "2026-10-15T00:00:00Z",
      lead: { title: "今日头条", leadParagraph: longText }, leadItemId: "fixture", overview: longText,
      highlights: [], sections: [{ label: "动态", summary: null, items: [{ itemId: "fixture", title: "今日头条", summary: longText, sourceName: "Fixture", sourceUrl: "https://example.org/article", sourceIconUrl: null, firstParty: true, publishedAt: null, available: true }] }],
      flashes: [], cover: null, metrics: {}, readingMinutes: 1, prev: null, next: null, mentions: [],
    };
    return { index: [{ key: report.key, issueNumber: 1 }], report };
  }
});
let web: WebServer;
let chrome: Browser;
let safari: Browser;
before(async () => {
  web = await startWebServer(api);
  chrome = await chromium.launch({ channel: "chromium" });
  safari = await webkit.launch();
});
after(async () => { await chrome?.close(); await safari?.close(); await web?.stop(); });

/** Each page with what widened it: a report's long lead, and the home list with its reading group open. */
const PAGES: Array<{ path: string; ready: (page: Page, width: number) => Promise<void> }> = [
  ...["daily", "weekly", "monthly"].map((kind) => ({
    path: `/zh/${kind}`,
    ready: async (page: Page) => {
      await expect(page.getByRole("heading", { name: "今日头条", exact: true })).toBeVisible();
      await expect(page.getByRole("link", { name: "周报", exact: true }).filter({ visible: true })).toBeVisible();
    },
  })),
  {
    path: "/zh/items/fit",
    ready: async (page: Page) => {
      await expect(page.getByText("固定推荐理由", { exact: true }).filter({ visible: true })).toBeVisible();
      await expect(page.getByRole("link", { name: "固定主题" }).filter({ visible: true })).toBeVisible();
      await expect(page.getByRole("link", { name: /原文/ }).filter({ visible: true }).first()).toBeVisible();
      await page.getByRole("button", { name: "目录", exact: true }).filter({ visible: true }).click();
      await expect(page.getByRole("dialog", { name: "目录" }).getByRole("link", { name: "第4部分" })).toBeVisible();
      await page.keyboard.press("Escape");
      await expect(page.getByRole("dialog", { name: "目录" })).toBeHidden();
    },
  },
  {
    path: "/zh",
    ready: async (page: Page, width: number) => {
      // Desktop opens the group in place; phones open it in a sheet.
      if (width < 700) return expect(page.getByRole("link", { name: "代表文章", exact: true })).toBeVisible();
      await page.getByRole("button", { name: "另外 1 家也报道了" }).filter({ visible: true }).click();
      await expect(page.getByRole("link", { name: longTitle })).toBeVisible();
    },
  },
];

/**
 * What reaches past the screen's right edge: the page's own scrolling width (overflowing text), and boxes
 * drawn past it outside the ones that scroll or clip their content sideways.
 */
function pastEdge(width: number): string[] {
  const clipped = (el: Element) => {
    for (let box = el.parentElement; box; box = box.parentElement) if (getComputedStyle(box).overflowX !== "visible") return true;
    return false;
  };
  const page = document.documentElement.scrollWidth;
  return [
    ...(page > width + 1 ? [`the page scrolls to ${page}px`] : []),
    ...[...document.body.querySelectorAll("*")].flatMap((el) => {
      const box = el.getBoundingClientRect();
      return box.width > 0 && box.right > width + 1 && !clipped(el) ? [`${el.tagName.toLowerCase()} "${el.textContent!.slice(0, 20)}" ends at ${Math.round(box.right)}px`] : [];
    }),
  ];
}

/** The boxes around the open 更多 panel, below the page itself, that clip what they hold or keep a fixed box inside them. */
function confiners(): string[] {
  const panel = document.querySelector('[role="dialog"][aria-label="更多"]')!;
  const out: string[] = [];
  for (let box = panel.parentElement; box && box !== document.body; box = box.parentElement) {
    const s = getComputedStyle(box);
    const holds = [
      s.overflowX !== "visible" || s.overflowY !== "visible" ? `overflow ${s.overflowX}/${s.overflowY}` : "",
      ...["transform", "translate", "scale", "rotate", "perspective", "filter", "backdrop-filter", "contain"]
        .map((p) => (s.getPropertyValue(p) || "none") !== "none" ? `${p} ${s.getPropertyValue(p)}` : ""),
      /transform|filter|contain/.test(s.getPropertyValue("will-change")) ? "will-change" : "",
      (s.getPropertyValue("container-type") || "normal") !== "normal" ? "container-type" : "",
    ].filter(Boolean);
    if (holds.length) out.push(`<${box.tagName.toLowerCase()} class="${box.className}"> ${holds.join(", ")}`);
  }
  return out;
}

// An unfolded foldable (2026-12-11): in a window short enough that the full sidebar scrolls, the reader's touch
// browser cut the sidebar's 更多 panel at the sidebar's edge, though the panel is fixed. Desktop engines draw it
// whole either way, so the check is on the structure: nothing between the panel and the page may clip it or hold
// it inside itself. It also covers the timeline, whose times once drew over the panel.
for (const engine of ["Chromium", "WebKit"] as const) test(`${engine}: the sidebar's 更多 panel opens whole over the page in a short window`, async () => {
  const context = await (engine === "Chromium" ? chrome : safari).newContext({ viewport: { width: 950, height: 620 }, hasTouch: true, reducedMotion: "reduce" });
  try {
    const page = await context.newPage();
    await visit(page, web.origin + "/zh");
    await expect(page.getByRole("link", { name: "代表文章", exact: true })).toBeVisible();
    const sidebar = page.locator("aside").filter({ has: page.getByRole("button", { name: "更多", exact: true }) });
    assert.equal(await sidebar.evaluate((el) => getComputedStyle(el).overflowY), "auto", "the sidebar scrolls in this window");
    // The reader scrolls down to 更多 first; a scroll after the tap would close the panel again.
    await sidebar.evaluate((el) => new Promise((done) => { el.scrollTop = el.scrollHeight; requestAnimationFrame(() => requestAnimationFrame(done)); }));
    await page.getByRole("button", { name: "更多", exact: true }).click();
    const panel = page.getByRole("dialog", { name: "更多" });
    await expect(panel).toBeVisible();
    assert.deepEqual(await page.evaluate(confiners), []);
    const box = (await panel.boundingBox())!;
    const edge = (await sidebar.boundingBox())!;
    assert.ok(box.x + box.width > edge.x + edge.width, "the panel reaches past the sidebar");
    for (const y of [box.y + 8, box.y + box.height / 2, box.y + box.height - 8]) {
      assert.ok(await panel.evaluate((el, [x, y]) => el.contains(document.elementFromPoint(x, y)), [box.x + box.width - 6, y]), `topmost at its right edge, ${Math.round(y)}px down`);
    }
  } finally { await context.close(); }
});

for (const engine of ["Chromium", "WebKit"] as const) test(`${engine}: pages stay within the screen at 320, 393, 669, 711 and 941 pixels`, async () => {
  for (const width of [393, 320, 669, 711, 941]) {
    const context = await (engine === "Chromium" ? chrome : safari).newContext({ viewport: { width, height: 873 }, isMobile: width < 941, reducedMotion: "reduce" });
    try {
      const page = await context.newPage();
      for (const { path, ready } of PAGES) {
        await visit(page, web.origin + path);
        await ready(page, width);
        assert.deepEqual(await page.evaluate(pastEdge, width), [], `${path} at ${width}px`);
      }
    } finally { await context.close(); }
  }
});

test("an article timestamp follows the browser's system timezone across midnight", async () => {
  for (const [timezoneId, timestamp] of [
    ["Europe/Dublin", "2026-10-04 09:00"],
    ["Pacific/Honolulu", "2026-10-03 22:00"],
  ]) {
    const context = await chrome.newContext({ timezoneId });
    try {
      const page = await context.newPage();
      await visit(page, web.origin + "/zh/items/fit");
      const time = page.locator(`article time[datetime="${at}"]`).filter({ visible: true });
      await expect(time).toHaveText(timestamp);
      await expect(time).toHaveAttribute("datetime", at);
      if (ADMIN) {
        await context.addCookies([{ name: "aihot_admin", value: "fixture", url: web.origin }]);
        await visit(page, web.origin + "/admin/runs");
        const entry = page.locator("tr, div").filter({ hasText: "reports.compose" }).filter({ hasText: "Waiting for input" }).filter({ visible: true }).last();
        await expect(entry).toBeVisible();
        await expect(entry.locator("time").first()).toHaveAttribute("title", timestamp);
      }
    } finally { await context.close(); }
  }
});

test("admin pages never require horizontal scrolling or fixed-height card clipping across viewports in Chinese and English", { skip: !ADMIN }, async () => {
  const adminPages = ["/admin/sources", "/admin/runs", "/admin/models", "/admin/settings", "/admin/audit", "/admin/content?q=test", "/admin/feedback"];
  const overflowContainers = () => [...document.body.querySelectorAll("*")].flatMap((el) => {
    const s = getComputedStyle(el);
    if (el.clientWidth === 0 || (s.overflowX !== "auto" && s.overflowX !== "scroll")) return [];
    return el.scrollWidth > el.clientWidth + 2 ? [`<${el.tagName.toLowerCase()}> scrolls ${el.scrollWidth}px inside ${el.clientWidth}px`] : [];
  });
  const fixedHeightCards = () => [...document.querySelectorAll("main section")].flatMap((el) => {
    const s = getComputedStyle(el);
    return s.maxHeight !== "none" ? [`<section> has fixed maxHeight ${s.maxHeight}`] : [];
  });
  for (const locale of ["zh", "en"] as const) {
    for (const width of [320, 393, 669, 941, 1280]) {
      const context = await chrome.newContext({ viewport: { width, height: 873 }, isMobile: width < 941, reducedMotion: "reduce" });
      try {
        await context.addCookies([
          { name: "aihot_admin", value: "fixture", url: web.origin },
          { name: "myhot_admin_locale", value: locale, url: web.origin },
        ]);
        const page = await context.newPage();
        for (const path of adminPages) {
          await visit(page, web.origin + path);
          await expect(page.locator("main h1")).toBeVisible();
          assert.deepEqual(await page.evaluate(pastEdge, width), [], `${path} (${locale}) pastEdge at ${width}px`);
          assert.deepEqual(await page.evaluate(overflowContainers), [], `${path} (${locale}) horizontal scroll container at ${width}px`);
          assert.deepEqual(await page.evaluate(fixedHeightCards), [], `${path} (${locale}) fixed-height card at ${width}px`);
        }
      } finally { await context.close(); }
    }
  }
});
