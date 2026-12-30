// Failures: an unbroken URL in a report's lead widened the phone layout and pushed the fifth tab off
// screen; an open "另外 N 家也报道了" took its longest title's width and scrolled a narrow desktop window
// sideways (2026-10-16). Pages must fit the window at phone, narrow-phone, unfolded-foldable (669 upright,
// 711 for an Android foldable, which reads the desktop pages beside the rail) and full-sidebar (941) widths.
// Narrow desktops read in one column (2026-10-30): what a side column holds there (an article's reason,
// topics, original and outline; the switch between reports) must stay within reach.
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { chromium, webkit, expect, type Browser, type Page } from "@playwright/test";
import { ENGLISH } from "@aihot/contracts/english";
import type { ReportDetail, ReportKind } from "@aihot/contracts/reports";
import type { AdminAudit, AdminContentSearch, AdminFeedback, AdminModels, AdminProvidersOverview, AdminRuns, AdminSettings, AdminSources, Timestamp } from "@aihot/contracts/admin";
import { ADMIN } from "@aihot/site";
import { FIXTURE_AT as at, fakeApi, feedItem, itemDetail, startWebServer, visit, type WebServer } from "./web-server.ts";

const ts = at as Timestamp;
/** The report pages' lead picture; each picture is drawn at the size in its address. */
let cover: ReportDetail["cover"] = null;
const longText = "查看完整说明 https://example.org/announcements/" + "a".repeat(100) + "。";
const longTitle = "一条很长的标题".repeat(30);
const keys = { daily: "2026-10-15", weekly: "2026-W42", monthly: "2026-10" };
const groupCard = { key: "g1", anchorAt: at, item: feedItem({ id: "rep-1", title: "代表文章" }), group: { factId: "f1", additionalSourceCount: 1, reportCount: 2, memberIds: ["rep-1"] } };
const outline = Array.from({ length: 4 }, (_, i) => ({ id: `part-${i}`, level: 2, text: `第${i + 1}部分` }));
const article = itemDetail({
  id: "fit", title: "宽度检查文章", topics: [{ slug: "fixture-topic", name: "固定主题" }], outline,
  body: { zh: outline.map((o) => `<h2 id="${o.id}">${o.text}</h2><p>${"固定正文。".repeat(40)}</p>`).join(""), original: null, zhKind: "original", complete: true },
});

const api = fakeApi((url, res) => {
  const path = url.pathname;
  const drawn = /^\/api\/img-proxy\/(\d+)x(\d+)\.svg$/.exec(path);
  if (drawn) {
    res.setHeader("Content-Type", "image/svg+xml");
    return void res.end(`<svg xmlns="http://www.w3.org/2000/svg" width="${drawn[1]}" height="${drawn[2]}"><rect width="100%" height="100%" fill="teal"/></svg>`);
  }
  if (path === "/api/site/zh/items/fit" || path === "/api/site/items/fit") return article;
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
    budgets: [
      { service: "openrouter", per_minute: 20, per_hour: 1000, per_day: 1000, note: "Synced from .env", updated_at: ts, used_minute: 1, used_hour: 22, used_day: 180 },
      { service: "gemini", per_minute: 33, per_hour: 1006, per_day: 1006, note: "Synced from .env", updated_at: ts, used_minute: 2, used_hour: 45, used_day: 320 },
      { service: "twitter-brightdata", per_minute: 30, per_hour: 140, per_day: 140, note: "Synced from .env", updated_at: ts, used_minute: 0, used_hour: 10, used_day: 60 },
    ],
  } satisfies AdminSettings;
  if (path === "/api/admin/models") return {
    days: 7,
    cloudflare: null,
    capabilities: [{
      key: "score", label: "精选评分", env: "SCORE_MODEL", defaultModel: "openrouter-nemotron-lightning-free", vision: false,
      current: { model: "openrouter-nemotron-lightning-free", source: "default" },
      fallback: { model: "gemini-flash-lite", primaryPaused: false, backupPaused: false, nextProbeAt: null },
      usage: [{
        purpose: "prefilter_batch", service: "openrouter", model: "nvidia/nemotron-3.5-lightning:free",
        promptVersion: "prefilter@20eab36cc7+b45f2b6869100cf04cc0931e8747f08cfd34a79be02da9d950d8b954599fbe9f",
        calls: 120, ok: 118, failed: 2, unknown: 0, p50: 1400, p95: 4200, tokensIn: 240000, tokensCached: 60000, tokensOut: 32000,
        actualCost: 0, currency: "USD", estimate: null,
      }],
    }],
    choices: [{ key: "openrouter-nemotron-lightning-free", service: "openrouter", vision: false }],
    history: [{ id: 1, at: ts, actor: "admin:owner", subject: "capability:score", reason: "Switch to OpenRouter free route", before: { model: "default", source: "default" }, after: { model: "openrouter-nemotron-lightning-free", source: "admin" } }],
  } satisfies AdminModels;
  if (path === "/api/admin/providers") return {
    days: 7,
    totals: { calls: 200, tokensFresh: 300000, tokensCached: 100000, tokensOut: 40000, neurons: 1200, credits: 50, spendByCurrency: { USD: { actual: 0, estimate: 0.12 } } },
    providers: [{
      id: "openrouter", configured: true, billingModel: "free_rpd", tier: 1, health: null, official: null, syncCapability: "official",
      quotas: [
        { name: "OpenRouter RPM", used: 3, limit: 20, softCap: 18, resetAt: at, held: 0, source: "ledger_only" },
        { name: "OpenRouter RPD", used: 180, limit: 1000, softCap: 990, resetAt: at, held: 0, source: "ledger_only" },
      ],
      tariff: [], period: { calls: 120, tokensFresh: 180000, tokensCached: 60000, tokensOut: 32000, neurons: 0, credits: 0, spendByCurrency: {} },
      runwayHours: null,
    }],
    dailySeries: [{ day: "2026-10-04", provider: "openrouter", calls: 120, tokensFresh: 180000, tokensCached: 60000, tokensOut: 32000, neurons: 0, credits: 0, spendByCurrency: {} }],
    byPurpose: [{ purpose: "score_article", calls: 120, tokensFresh: 180000, tokensCached: 60000, tokensOut: 32000, neurons: 0, credits: 0, spendByCurrency: { USD: { actual: 0, estimate: 0.12 } } }],
    recentEvents: [{ at: ts, provider: "openrouter", model: "nvidia/nemotron-3.5-lightning:free", kind: "rate_limit", detail: "rpm soft quota reached, pacing inline" }],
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
  if (/^\/api\/site(\/zh)?\/topics$/.test(path)) return { groups: [], topics: [] };
  if (/^\/api\/site(\/zh)?\/hot$/.test(path)) return { computedAt: at, windowHours: 48, entries: [] };
  if (/^\/api\/site(\/zh)?\/pool$/.test(path)) return { filters: { channel: "all", category: null, tag: null, q: null, tab: "time" }, items: [feedItem({ id: "pool-1", title: "全部动态文章" })], tagTopics: {}, page: 1, pageCount: 1, total: 1, freshness: at };
  if (/^\/api\/site(\/zh)?\/timeline$/.test(path)) return { filters: { channel: "all", category: null, tag: null }, cards: [groupCard], nextCursor: null, hot: null, dayCountAnchors: { "2026-10-04": Array(1).fill(Date.parse(at)) } };
  if (/^\/api\/site(\/zh)?\/groups\/f1\/reports$/.test(path)) {
    return { factId: "f1", reports: [
      { id: "rep-1", title: "代表文章", source: { name: "Fixture" }, timelineAt: at, originalUrl: "https://example.org/1" },
      { id: "other-2", title: longTitle, source: { name: "Fixture" }, timelineAt: at, originalUrl: "https://example.org/2" },
    ] };
  }
  const match = /^\/api\/site(?:\/zh)?\/reports\/(daily|weekly|monthly)\/latest-page$/.exec(path);
  if (match) {
    const kind = match[1] as ReportKind;
    const report: ReportDetail = {
      kind, key: keys[kind], issueNumber: 1, title: "报告宽度", generatedAt: "2026-10-15T00:00:00Z",
      lead: { title: "今日头条", leadParagraph: longText }, leadItemId: "fixture", overview: longText,
      highlights: [], sections: [{ label: "动态", summary: null, items: [{ itemId: "fixture", title: "今日头条", summary: longText, sourceName: "Fixture", sourceUrl: "https://example.org/article", sourceIconUrl: null, firstParty: true, publishedAt: null, available: true }] }],
      flashes: [], cover, metrics: {}, readingMinutes: 1, prev: null, next: null, mentions: [],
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

// Narrow screens (open-source #675): below 360px the home top bar's 精选 | 全部 switch ran under the wordmark and
// the filter and search buttons (280px, a folded Galaxy Z Fold; English also at 320px), and on the icon rail of an
// upright tablet the selected English label was cut to "Top Pic…". A bar's controls must not overlap or leave the
// screen, the tab bar's labels stay on one line, and every rail label shows whole, in a short window too.
const homes = ["/", "/all", "/daily"].flatMap((path) => (ENGLISH ? [path, `/zh${path === "/" ? "" : path}`] : [path]));
test("top bars with a switch keep their controls apart below 360px", async () => {
  for (const width of [280, 300, 320, 359]) {
    const context = await chrome.newContext({ viewport: { width, height: 700 }, isMobile: true, reducedMotion: "reduce" });
    try {
      const page = await context.newPage();
      for (const home of homes) {
        await visit(page, web.origin + home);
        const clashes = await page.evaluate((width) => {
          const bar = document.querySelector("header[data-phone-bar]");
          if (!bar) return [`no top bar: ${document.title}`];
          const controls = [...bar.querySelectorAll("a, button")].filter((el) => el.getBoundingClientRect().width > 0 && !el.querySelector("a, button"));
          const boxes = controls.map((el) => ({ name: (el.getAttribute("aria-label") || el.textContent || "").trim(), box: el.getBoundingClientRect() }));
          const out = boxes.filter(({ box }) => box.left < -0.5 || box.right > width + 0.5).map(({ name }) => `${name} leaves the screen`);
          for (const [i, a] of boxes.entries()) for (const b of boxes.slice(i + 1)) {
            if (a.box.left < b.box.right - 0.5 && b.box.left < a.box.right - 0.5) out.push(`${a.name} overlaps ${b.name}`);
          }
          const labels = [...document.querySelectorAll('nav[aria-label="底部导航"] a > span:not([aria-label]), nav[aria-label="Tabs"] a > span:not([aria-label])')]
            .filter((s) => !s.querySelector("svg") && s.getBoundingClientRect().height > 0);
          const lines = labels.map((s) => s.getBoundingClientRect().height);
          if (Math.max(...lines) - Math.min(...lines) > 1) out.push(`tab bar labels wrap: ${labels.map((s) => s.textContent).join(" / ")}`);
          return boxes.length >= 3 && labels.length >= 4 ? out : [`only ${boxes.length} bar controls and ${labels.length} tab labels`];
        }, width);
        assert.deepEqual(clashes, [], `${home} at ${width}px`);
      }
    } finally { await context.close(); }
  }
});

test("every rail label shows whole on upright tablets, in a short window too", async () => {
  for (const viewport of [720, 820, 932].flatMap((width) => [{ width, height: 1000 }, { width, height: 640 }])) {
    const context = await chrome.newContext({ viewport, reducedMotion: "reduce" });
    try {
      const page = await context.newPage();
      for (const home of homes) {
        await visit(page, web.origin + home);
        const rail = page.locator("aside").getByRole("navigation");
        await expect(rail).toBeVisible();
        // Where the label's text is laid out: at most two lines, each within the label's width.
        const cut = await rail.evaluate((nav) => [...nav.querySelectorAll("a > span:last-of-type")].flatMap((label) => {
          const box = label.getBoundingClientRect();
          const range = document.createRange();
          range.selectNodeContents(label);
          const runs = [...range.getClientRects()].filter((r) => r.width > 0);
          const lines = new Set(runs.map((r) => Math.round(r.top))).size;
          const outside = runs.filter((r) => r.left < box.left - 0.5 || r.right > box.right + 0.5);
          return lines > 2 || outside.length ? [`${label.textContent}: ${lines} lines, ${runs.map((r) => `${Math.round(r.left)}–${Math.round(r.right)}`).join(" ")} in ${Math.round(box.left)}–${Math.round(box.right)}`] : [];
        }));
        assert.deepEqual(cut, [], `${home} at ${viewport.width}×${viewport.height}`);
      }
    } finally { await context.close(); }
  }
});

// A lead picture wider than 2:1 lost the words at its left and right edges, and so did a wide one whose size the
// article does not give. Taller pictures keep the crop that leaves the headline on the first screen.
for (const engine of ["Chromium", "WebKit"] as const) test(`${engine}: a report's wide lead picture shows whole`, async () => {
  for (const viewport of [{ width: 1440, height: 900 }, { width: 390, height: 844 }]) {
    for (const [width, height, sized, shown] of [[2600, 1000, true, 2.6], [2600, 1000, false, 2.6], [1600, 900, true, 16 / 9], [1300, 1000, true, 1.6], [1300, 1000, false, 16 / 9]] as const) {
      cover = { url: `/api/img-proxy/${width}x${height}.svg`, width: sized ? width : null, height: sized ? height : null, caption: null };
      // A context each: a browser keeps the page it was served.
      const context = await (engine === "Chromium" ? chrome : safari).newContext({ viewport, reducedMotion: "reduce" });
      try {
        const page = await context.newPage();
        await visit(page, `${web.origin}/daily`);
        const picture = page.locator("figure img");
        await expect.poll(() => picture.evaluate((img: HTMLImageElement) => img.complete && img.naturalWidth)).toBe(width);
        const [img, frame] = await picture.evaluate((img) => [img, img.parentElement!].map((el) => { const box = el.getBoundingClientRect(); return [box.width, box.height] as const; }));
        assert.ok(Math.abs(img![0] / img![1] - shown) < 0.02, `${width}×${height}${sized ? "" : ", size not given"}: drawn ${img!.join("×")} at ${viewport.width}px`);
        assert.ok(Math.abs(img![1] - frame![1]) < 1, "the frame fits the picture");
      } finally {
        cover = null;
        await context.close();
      }
    }
  }
});

// In a window shorter than a reading page's side column, the column's lower cards came into view only at the
// page's very end.
for (const engine of ["Chromium", "WebKit"] as const) test(`${engine}: a reading page's side column taller than the window scrolls on its own`, async () => {
  const context = await (engine === "Chromium" ? chrome : safari).newContext({ viewport: { width: 1366, height: 500 }, reducedMotion: "reduce" });
  try {
    const page = await context.newPage();
    await visit(page, `${web.origin}/zh/agent`);
    const last = page.locator("main aside section").last();
    const bottom = () => last.evaluate((el) => el.getBoundingClientRect().bottom);
    assert.ok(await bottom() > 500, "the column is taller than the window");
    await page.locator("main aside section").first().hover();
    await page.mouse.wheel(0, 2000);
    await expect.poll(bottom).toBeLessThanOrEqual(500);
    assert.equal(await page.evaluate(() => scrollY), 0, "the page stays where it was");
    // Where the column follows the text, it is laid out whole.
    await page.setViewportSize({ width: 1000, height: 500 });
    await expect.poll(() => page.locator("main aside").last().evaluate((el) => el.scrollHeight - el.clientHeight)).toBe(0);
  } finally { await context.close(); }
});

// A side column's thin scrollbar stood beside it all the time, like a rule (2026-12-25): it is drawn while the
// column moves, and a moment after.
test("a side column's scrollbar is drawn only while the column moves", async () => {
  const context = await chrome.newContext({ viewport: { width: 1366, height: 500 }, reducedMotion: "reduce" });
  try {
    const page = await context.newPage();
    await visit(page, `${web.origin}/zh/agent`);
    const column = page.locator("main aside.scrollbar-thin");
    const thumb = () => column.evaluate((el) => getComputedStyle(el).scrollbarColor.split(") ")[0] + ")");
    assert.ok(await column.evaluate((el) => el.scrollHeight > el.clientHeight), "the column is taller than the window");
    assert.equal(await thumb(), "rgba(0, 0, 0, 0)", "at rest it is not drawn");
    await column.hover();
    await page.mouse.wheel(0, 200);
    await expect.poll(thumb).not.toBe("rgba(0, 0, 0, 0)");
    await expect.poll(thumb, { timeout: 5_000 }).toBe("rgba(0, 0, 0, 0)");
  } finally { await context.close(); }
});

// A browser that draws no text smaller than a size its reader sets pushed the foot links under the sidebar's
// buttons past its edge.
test("the sidebar's foot stays inside it at a browser's larger minimum font sizes", async () => {
  for (const size of [12, 16, 24]) {
    const browser = await chromium.launch({ channel: "chromium", args: [`--blink-settings=minimumFontSize=${size}`] });
    try {
      const page = await browser.newPage({ viewport: { width: 1366, height: 768 } });
      await visit(page, `${web.origin}/zh/agent`);
      const sidebar = page.locator("aside").filter({ has: page.getByRole("button", { name: "更多", exact: true }) });
      assert.equal(await page.evaluate(() => {
        const text = document.body.appendChild(document.createElement("span"));
        text.style.fontSize = "1px";
        return parseFloat(getComputedStyle(text).fontSize);
      }), size, "the browser enlarges small text");
      const past = await sidebar.evaluate((aside) => {
        const edge = aside.getBoundingClientRect();
        return [...aside.querySelectorAll('a[target="_blank"]')].flatMap((a) => {
          const text = document.createRange();
          text.selectNodeContents(a);
          return [...text.getClientRects()].some((r) => r.left < edge.left || r.right > edge.right) ? [a.textContent] : [];
        });
      });
      assert.deepEqual(past, [], `minimum ${size}px`);
    } finally { await browser.close(); }
  }
});
