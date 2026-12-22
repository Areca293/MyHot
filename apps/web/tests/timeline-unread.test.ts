// Failure modes fixed before adding the timeline's reader-side unread filter (issue #185):
// - a page whose cards are all read shows nothing and stops instead of paging on;
// - a failed page is not offered for retry, or retrying loses the filter;
// - a reading group disappears because its representative is read, or a fully read one stays;
// - returning to the list drops the filter, or an ordinary card survives it.
import { readFilters } from "../app/lib/seo.ts";
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { chromium, expect, type Browser } from "@playwright/test";
import { FIXTURE_AT as at, fakeApi, feedItem, itemDetail, startWebServer, visit, type WebServer } from "./web-server.ts";

const earlier = "2026-10-03T08:00:00.000Z";

const summaryOf = (id: string, title: string, timelineAt = at) => feedItem({ id, title, publishedAt: timelineAt, timelineAt });
const card = (id: string, title: string, timelineAt = at) => ({ key: id, anchorAt: timelineAt, item: summaryOf(id, title, timelineAt), group: null });
// A reading group whose representative is read but whose other selected report is not: the filter
// must keep it, or the unread report behind the representative would be unreachable.
const groupCard = { key: "g1", anchorAt: at, item: summaryOf("rep-1", "代表文章"), group: { factId: "f1", additionalSourceCount: 1, reportCount: 2, memberIds: ["rep-1", "member-2"] } };
// ...and one whose every selected report is read: it must go.
const readGroupCard = { key: "g2", anchorAt: at, item: summaryOf("rep-3", "已读完的组"), group: { factId: "f2", additionalSourceCount: 1, reportCount: 2, memberIds: ["rep-3", "member-4"] } };

let web: WebServer;
let origin: string;
let chrome: Browser;
let failNextPage = false;

const datedCards = {
  year: [
    card("midnight-top", "Midnight top", "2027-01-01T00:01:00Z"),
    card("midnight-late", "Midnight late", "2026-12-31T20:59:00Z"),
    card("midnight-early", "Midnight early", "2026-12-31T15:42:00Z"),
    card("midnight-older", "Midnight older", "2026-12-30T20:59:00Z"),
    card("midnight-oldest", "Midnight oldest", "2026-12-29T15:42:00Z"),
  ],
  dst: [
    card("spring-after", "Spring after", "2026-03-29T01:01:00Z"),
    card("spring-before", "Spring before", "2026-03-29T00:59:00Z"),
    card("autumn-after", "Autumn after", "2025-10-26T01:30:00Z"),
    card("autumn-before", "Autumn before", "2025-10-26T00:30:00Z"),
  ],
};

const calendarReads: URL[] = [];
const api = fakeApi((url, res) => {
  const p = url.pathname.replace("/api/site/zh/", "/api/site/");
  if (p === "/api/site/feed-counts") {
    const days = url.searchParams.get("days")!.split(";").map(d => d.slice(0, 10));
    return Object.fromEntries(days.map(day => [day, day === "2026-10-29" ? 0 : day === "2026-10-30" ? 44 : 32]));
  }
  if ((p === "/api/site/pool" || p === "/api/site/timeline") && url.searchParams.get("tag") === "calendar") {
    calendarReads.push(url);
    const filters = readFilters(url.searchParams);
    const dates = ["2026-10-30", "2026-10-28", "2026-10-25"] as const;
    const before = url.searchParams.get("before");
    const cursor = url.searchParams.get("cursor");
    const jump = Boolean(filters.day || cursor || before);
    let idx: number;
    if (before) {
      idx = Number(before);
    } else if (cursor) {
      idx = Number(cursor);
    } else if (filters.day) {
      idx = dates.findIndex(d => Date.parse(d + "T08:00:00Z") < filters.day!.end);
      if (idx < 0) idx = dates.length - 1;
    } else {
      idx = Number(url.searchParams.get("page") ?? 1) - 1;
    }
    const date = dates[idx] ?? dates[dates.length - 1]!;
    const cards = Array.from({ length: 18 }, (_, i) =>
      card(`${date}-${i}`, `Report ${date} #${i}`, date + "T08:00:00Z"));
    if (!jump && idx === 1) cards.unshift(card("2026-10-30-17", "Report 2026-10-30 #17", "2026-10-30T08:00:00Z"));
    const nextCursor = idx < dates.length - 1 ? String(idx + 1) : null;
    const prevCursor = idx > 0 ? String(idx - 1) : null;
    if (p === "/api/site/pool") return {
      filters: { ...filters, q: url.searchParams.get("q"), tab: jump ? "time" : (url.searchParams.get("tab") ?? "time") },
      items: cards.map(c => c.item), page: idx + 1, pageCount: dates.length, total: dates.length * 18, freshness: at,
      ...(jump && { nextCursor, prevCursor }),
    };
    return { filters, cards, nextCursor, prevCursor, hot: null, dayCountAnchors: {} };
  }
  if (p === "/api/site/topics") return { groups: [], topics: [] };
  if (p === "/api/site/pool") {
    const tag = url.searchParams.get("tag");
    if (tag === "deep") {
      const page = Number(url.searchParams.get("page") ?? 1);
      const pageCount = 52;
      const items = page >= 1 && page <= pageCount
        ? [summaryOf(`deep-${page}`, `Deep page ${page}`)]
        : [];
      return { filters: { ...readFilters(url.searchParams), q: null, tab: "time" }, items, page, pageCount, total: pageCount * 40, freshness: at };
    }
    return { filters: { ...readFilters(url.searchParams), q: null, tab: "time" }, items: [], page: 1, pageCount: 1, total: 0, freshness: at };
  }
  if (p === "/api/site/hot") return { computedAt: at, windowHours: 48, entries: [] };
  if (p === "/api/site/timeline") {
    const tag = url.searchParams.get("tag");
    if (url.searchParams.get("channel") === "x") {
      const fixture = feedItem({ id: "twitter-example", title: "来自 X 的发布", channel: "x", xSource: { handle: "Example" } });
      return { filters: { channel: "x", category: null, tag: null }, cards: [{ key: fixture.id, anchorAt: at, item: fixture, group: null }],
        nextCursor: null, hot: null, dayCountAnchors: { "2026-10-04": [Date.parse(at)] } };
    }
    const cursor = url.searchParams.get("cursor");
    if (tag === "year" || tag === "dst") {
      const fixture = datedCards[tag];
      const dayCountAnchors: Record<string, number[]> = {};
      for (const { anchorAt } of fixture) (dayCountAnchors[anchorAt.slice(0, 10)] ??= []).push(Date.parse(anchorAt));
      return {
        filters: { channel: "all", category: null, tag },
        cards: cursor ? fixture.slice(2) : fixture.slice(0, 2),
        nextCursor: cursor ? null : "dated-2", hot: null, dayCountAnchors,
      };
    }
    if (tag === "boundary") {
      const n = cursor ? Number(cursor) : 1;
      return { filters: { channel: "all", category: null, tag }, cards: [card(`boundary-${n}`, `批次 ${n}`)], nextCursor: n < 5 ? String(n + 1) : null, hot: null, dayCountAnchors: { "2026-10-04": Array(5).fill(Date.parse(at)) } };
    }
    if (tag === "group") {
      return { filters: { channel: "all", category: null, tag: "group" }, cards: [groupCard, readGroupCard], nextCursor: null, hot: null, dayCountAnchors: { "2026-10-04": Array(2).fill(Date.parse(at)) } };
    }
    if (tag === "read") {
      return { filters: { channel: "all", category: null, tag: "read" }, cards: [card("c1", "第一页文章甲")], nextCursor: null, hot: null, dayCountAnchors: { "2026-10-04": Array(1).fill(Date.parse(at)) } };
    }
    if (cursor === "p2") {
      if (failNextPage) { res.statusCode = 503; return { code: "unavailable" }; }
      return { filters: { channel: "all", category: null, tag: null }, cards: [card("c3", "第二页文章甲", earlier), card("c4", "第二页文章乙", earlier)], nextCursor: null, hot: null, dayCountAnchors: { "2026-10-03": Array(2).fill(Date.parse(earlier)) } };
    }
    return { filters: { channel: "all", category: null, tag: null }, cards: [card("c1", "第一页文章甲"), card("c2", "第一页文章乙")], nextCursor: "p2", hot: null, dayCountAnchors: { "2026-10-04": Array(2).fill(Date.parse(at)) } };
  }
  if (p === "/api/site/groups/f1/reports") {
    const report = (id: string, title: string) => ({ id, title, source: { name: "Fixture" }, timelineAt: at, originalUrl: `https://example.org/${id}` });
    return { factId: "f1", reports: [report("rep-1", "代表文章"), report("member-2", "组内未读报道"), report("other-5", "组内已读报道")] };
  }
  if (p.startsWith("/api/site/items/")) {
    const id = p.split("/").at(-1)!;
    return itemDetail({ id, title: `文章 ${id}`, originalTitle: `文章 ${id}` });
  }
});

before(async () => {
  const started = await Promise.allSettled([
    startWebServer(api).then((w) => { web = w; origin = w.origin; }),
    chromium.launch({ channel: "chromium" }).then((b) => { chrome = b; }),
  ]);
  for (const result of started) if (result.status === "rejected") throw result.reason;
});

after(async () => {
  await chrome?.close();
  await web?.stop();
});

/** A reader who has already opened these reports, in this browser only. */
async function readerWith(read: string[]) {
  const context = await chrome.newContext();
  await context.addInitScript((ids) => {
    try { window.localStorage.setItem("aihot-read-items", JSON.stringify(ids)); } catch { /* storage unavailable */ }
  }, read);
  return context;
}

test("an all-read page keeps paging, then hides the read cards and shows the unread one", async () => {
  const context = await readerWith(["c1", "c2"]);
  const page = await context.newPage();
  try {
    await visit(page, `${origin}/zh`);
    await expect(page.getByRole("link", { name: "第一页文章甲", exact: true })).toBeVisible();
    await page.getByRole("button", { name: "只看未读" }).click();
    // Both loaded cards are read: the list pages on by itself and lands on the unread report.
    await expect(page.getByRole("link", { name: "第二页文章甲", exact: true })).toBeVisible();
    assert.equal(await page.getByRole("link", { name: "第一页文章甲", exact: true }).count(), 0, "a read card is hidden");
    assert.equal(await page.getByRole("button", { name: "只看未读" }).getAttribute("aria-pressed"), "true");
  } finally {
    await context.close();
  }
});

test("a page that fails to load offers a retry that keeps the filter", async () => {
  const context = await readerWith(["c1", "c2"]);
  const page = await context.newPage();
  failNextPage = true;
  try {
    await visit(page, `${origin}/zh`);
    await expect(page.getByRole("link", { name: "第一页文章甲", exact: true })).toBeVisible();
    await page.getByRole("button", { name: "只看未读" }).click();
    const retry = page.getByRole("button", { name: "加载失败，重试" });
    await expect(retry).toBeVisible();
    failNextPage = false;
    await retry.click();
    await expect(page.getByRole("link", { name: "第二页文章甲", exact: true })).toBeVisible();
    assert.equal(await page.getByRole("button", { name: "只看未读" }).getAttribute("aria-pressed"), "true", "retrying keeps the filter");
  } finally {
    failNextPage = false;
    await context.close();
  }
});

test("returning to the list keeps the filter and finds the unread report again", async () => {
  const context = await readerWith(["c1", "c2"]);
  const page = await context.newPage();
  try {
    await visit(page, `${origin}/zh`);
    await expect(page.getByRole("link", { name: "第一页文章甲", exact: true })).toBeVisible();
    await page.getByRole("button", { name: "只看未读" }).click();
    const opened = page.getByRole("link", { name: "第二页文章甲", exact: true });
    await expect(opened).toBeVisible();
    // Opening a card marks it read in this browser, so the return has to find the other unread one.
    await opened.click();
    await expect(page.getByText("固定正文", { exact: true })).toBeVisible();
    await page.goBack();
    await expect(page.getByRole("button", { name: "只看未读" })).toHaveAttribute("aria-pressed", "true");
    await expect(page.getByRole("link", { name: "第二页文章乙", exact: true })).toBeVisible();
    assert.equal(await page.getByRole("link", { name: "第二页文章甲", exact: true }).count(), 0, "the report just opened stays hidden");
  } finally {
    await context.close();
  }
});

test("a group stays while any selected report in it is unread, and goes once all are read", async () => {
  const context = await readerWith(["rep-1", "rep-3", "member-4"]);
  const page = await context.newPage();
  try {
    await visit(page, `${origin}/zh?tag=group`);
    await expect(page.getByRole("link", { name: "代表文章", exact: true })).toBeVisible();
    await page.getByRole("button", { name: "只看未读" }).click();
    await expect(page.getByRole("link", { name: "代表文章", exact: true })).toBeVisible();
    assert.equal(await page.getByRole("link", { name: "已读完的组", exact: true }).count(), 0, "a fully read group is hidden");
  } finally {
    await context.close();
  }
});

// A group kept for its unread reports must not look read, and opening it shows which reports are
// still unread (read ones in the same grey as read cards).
for (const phone of [false, true]) test(`a kept group is not greyed and its ${phone ? "sheet" : "expansion"} marks the unread reports`, async () => {
  const context = await readerWith(["rep-1", "other-5"]);
  const page = await context.newPage();
  await page.setViewportSize(phone ? { width: 390, height: 844 } : { width: 1280, height: 900 });
  // Match the title's final colour after the link's colour transition.
  const hasTone = (name: string, tone: string) => page.evaluate(({ text, tone }) => {
    const node = [...document.querySelectorAll("a, a *")].find((e) => e.childElementCount === 0 && e.textContent === text && (e as HTMLElement).offsetParent)!;
    const probe = document.body.appendChild(Object.assign(document.createElement("span"), { className: tone }));
    const expected = getComputedStyle(probe).color;
    probe.remove();
    return getComputedStyle(node).color === expected;
  }, { text: name, tone });
  try {
    await visit(page, `${origin}/zh?tag=group`);
    const filter = page.getByRole("button", { name: "只看未读" });
    await filter.click();
    await expect(filter).toHaveAttribute("aria-pressed", "true");
    const title = page.getByRole("heading", { name: "代表文章" });
    await expect(title).toBeVisible();
    await expect.poll(() => hasTone("代表文章", "text-ink"), { message: "the kept group's card keeps the normal colour" }).toBe(true);
    await page.locator("article", { has: title }).getByRole("button", { name: "另外 1 家也报道了" }).filter({ visible: true }).click();
    await expect(page.getByText("组内未读报道", { exact: true }).filter({ visible: true })).toBeVisible();
    await expect.poll(() => hasTone("组内未读报道", "text-ink-2"), { message: "an unread report keeps the normal colour" }).toBe(true);
    await expect.poll(() => hasTone("组内已读报道", "text-ink-4"), { message: "a read report is grey" }).toBe(true);
  } finally {
    await context.close();
  }
});

test("with everything read and no more pages, the filter says so instead of looking empty", async () => {
  const context = await readerWith(["c1"]);
  const page = await context.newPage();
  try {
    await visit(page, `${origin}/zh?tag=read`);
    await expect(page.getByRole("link", { name: "第一页文章甲", exact: true })).toBeVisible();
    await page.getByRole("button", { name: "只看未读" }).click();
    await expect(page.getByText("没有未读的精选内容", { exact: true })).toBeVisible();
  } finally {
    await context.close();
  }
});

test("all-read pages continue automatically beyond three batches without changing local records", async () => {
  const context = await readerWith(["boundary-1", "boundary-2", "boundary-3", "boundary-4"]);
  const page = await context.newPage();
  try {
    await visit(page, `${origin}/zh?tag=boundary`);
    const raw = await page.evaluate(() => localStorage.getItem("aihot-read-items"));
    await page.getByRole("button", { name: "只看未读" }).click();
    await expect(page.getByRole("link", { name: "批次 5", exact: true })).toBeVisible();
    assert.equal(await page.evaluate(() => localStorage.getItem("aihot-read-items")), raw);
  } finally { await context.close(); }
});


for (const zone of ["Europe/Dublin", "Asia/Shanghai"]) {
  const dublin = zone === "Europe/Dublin";
  test(`timeline calendar and times survive pagination, reload and navigation in ${zone}`, async (t) => {
    const context = await chrome.newContext({ timezoneId: zone, viewport: { width: 1400, height: 900 } });
    t.after(() => context.close());
    const page = await context.newPage();
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(e.message));
    await page.clock.setFixedTime(new Date("2027-01-01T00:05:00Z"));
    await page.goto(`${origin}${dublin ? "/" : "/zh"}?tag=year`);
    const labels = dublin ? [
      ["2027-01-01", "Today", "Friday · 1 item", ["00:01"]],
      ["2026-12-31", "Yesterday", "Thursday · 2 items", ["20:59", "15:42"]],
      ["2026-12-30", "Dec 30, 2026", "Wednesday · 1 item", ["20:59"]],
      ["2026-12-29", "Dec 29, 2026", "Tuesday · 1 item", ["15:42"]],
    ] as const : [
      ["2027-01-01", "今天", "星期五 · 2 条", ["08:01", "04:59"]],
      ["2026-12-31", "昨天", "星期四 · 2 条", ["23:42", "04:59"]],
      ["2026-12-29", "2026年12月29日", "星期二 · 1 条", ["23:42"]],
    ] as const;
    const check = async () => {
      await expect(page.getByRole("link", { name: "Midnight oldest" })).toBeVisible();
      for (const [day, label, count, times] of labels) {
        const section = page.getByRole("region", { name: day, exact: true });
        await expect(section).toHaveCount(1);
        await expect(section.getByRole("button", { name: label, exact: true })).toBeVisible();
        await expect(section.getByText(count, { exact: true }).filter({ visible: true })).toBeVisible();
        await expect(section.locator("time:visible")).toHaveText([...times]);
      }
    };
    await check();
    await page.reload();
    await check();
    await page.getByRole("link", { name: "Midnight top" }).click();
    await expect(page.getByRole("heading", { name: "文章 midnight-top" })).toBeVisible();
    await page.goBack();
    await check();
    assert.deepEqual(errors, []);
  });

  test(`timeline uses the offset at each article across DST transitions in ${zone}`, async (t) => {
    const context = await chrome.newContext({ timezoneId: zone, viewport: { width: 1400, height: 900 } });
    t.after(() => context.close());
    const page = await context.newPage();
    await page.clock.setFixedTime(new Date("2026-03-30T02:05:00Z"));
    await page.goto(`${origin}${dublin ? "/" : "/zh"}?tag=dst`);
    const spring = page.getByRole("region", { name: "2026-03-29", exact: true });
    const autumn = page.getByRole("region", { name: "2025-10-26", exact: true });
    await expect(spring.getByRole("button", { name: dublin ? "Yesterday" : "昨天", exact: true })).toBeVisible();
    await expect(spring.locator("time:visible")).toHaveText(dublin ? ["02:01", "00:59"] : ["09:01", "08:59"]);
    // Dublin's two 01:30 timestamps are distinct instants and both rows stay in chronological order.
    await expect(autumn.locator("time:visible")).toHaveText(dublin ? ["01:30", "01:30"] : ["09:30", "08:30"]);
    await expect(autumn.getByRole("link")).toHaveText(["Autumn after", "Autumn before"]);
  });
}


test("readers can hide multiple desktop shortcuts without losing All or phone filters", async (t) => {
  const page = await chrome.newPage({ viewport: { width: 1024, height: 768 } });
  t.after(() => page.close());
  await visit(page, origin + "/zh");
  const filters = page.getByRole("navigation", { name: "筛选", exact: true });
  const customize = page.getByRole("button", { name: "自定义分类栏" });
  const sheet = page.getByRole("dialog", { name: "自定义分类栏" });
  await customize.click();
  await sheet.getByRole("checkbox", { name: "软件", exact: true }).uncheck();
  await sheet.getByRole("checkbox", { name: "一手" }).uncheck();
  await page.keyboard.press("Escape");
  await page.reload();
  await expect(filters.getByRole("link", { name: /^(软件|一手)$/ })).toHaveCount(0);
  await filters.getByRole("link", { name: "漏洞", exact: true }).scrollIntoViewIfNeeded();
  await expect(filters.getByRole("link", { name: "全部", exact: true })).toBeInViewport({ ratio: 1 });
  await page.setViewportSize({ width: 320, height: 640 });
  await page.getByRole("button", { name: "筛选", exact: true }).click();
  await expect(page.getByRole("dialog").getByRole("link", { name: "软件", exact: true })).toBeVisible();
  await page.keyboard.press("Escape");
  await page.setViewportSize({ width: 1024, height: 768 });
  await customize.click();
  await sheet.getByRole("button", { name: "全选" }).click();
  await page.keyboard.press("Escape");
  await expect(filters.getByRole("link", { name: /^(软件|一手)$/ })).toHaveCount(2);
  await visit(page, origin + "/");
  const english = page.getByRole("navigation", { name: "Filter", exact: true });
  for (const name of ["Software", "Skills", "Vulnerabilities"]) {
    await expect(english.getByRole("link", { name, exact: true })).toHaveCount(1);
  }
});

test("cross-category tabs switch cleanly between top picks, all news and regular categories", async t => {
  const page = await chrome.newPage({ viewport: { width: 1280, height: 800 } });
  t.after(() => page.close());
  await visit(page, origin + "/zh?category=paper");
  const tabs = page.getByRole("navigation", { name: "筛选", exact: true });
  const benchmark = tabs.getByRole("link", { name: "评测", exact: true });
  await benchmark.click();
  await expect(benchmark).toHaveAttribute("aria-current", "page");
  assert.equal(new URL(page.url()).searchParams.get("tag"), "评测/基准");
  assert.equal(new URL(page.url()).searchParams.has("category"), false);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole("navigation", { name: "看精选或全部" }).getByRole("link", { name: "全部" }).click();
  await expect(page).toHaveURL(/\/zh\/all\?tag=/);
  await page.getByRole("button", { name: "筛选（已选）" }).click();
  const sheet = page.getByRole("dialog", { name: "筛选" });
  await expect(sheet.getByRole("link", { name: "评测" })).toHaveAttribute("aria-current", "true");
  await sheet.getByRole("link", { name: "模型", exact: true }).click();
  await expect(page).toHaveURL(origin + "/zh/all?category=ai-models");
});

test("the feed omits the X choice on desktop and phone while existing links still open", async (t) => {
  const page = await chrome.newPage();
  t.after(() => page.close());
  for (const [home, filterLabel, officialLabel] of [["/zh", "筛选", "一手"], ["/", "Filter", "Official"]]) {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(origin + home);
    await expect(page.getByRole("link", { name: officialLabel, exact: true })).toBeVisible();
    await expect(page.getByRole("link", { name: "X", exact: true })).toHaveCount(0);

    await page.setViewportSize({ width: 390, height: 844 });
    await page.getByRole("button", { name: filterLabel, exact: true }).click();
    const sheet = page.getByRole("dialog", { name: filterLabel, exact: true });
    await expect(sheet.getByRole("link", { name: officialLabel, exact: true })).toBeVisible();
    await expect(sheet.getByRole("link", { name: "X", exact: true })).toHaveCount(0);
  }

  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(`${origin}/zh?channel=x`);
  await expect(page.getByText("来自 X 的发布", { exact: true })).toBeVisible();
  await expect(page.getByText("@Example · X", { exact: true })).toBeVisible();
  await expect(page.getByText("第一页文章甲", { exact: true })).toHaveCount(0);
});

test("desktop timeline suppresses repeated same-minute rail labels and restores the label when earlier same-minute cards are filtered out", async (t) => {
  const context = await readerWith(["c1"]);
  t.after(() => context.close());
  const page = await context.newPage();
  await page.setViewportSize({ width: 1280, height: 900 });
  await visit(page, `${origin}/zh`);

  const times = page.locator("section").filter({ hasText: "第一页文章乙" }).locator("time:visible");
  const visibleLabels = () => times.evaluateAll(labels => labels.filter(label => label.getBoundingClientRect().width > 1).map(label => label.textContent));
  await expect(times).toHaveCount(2);
  const minute = await times.first().textContent();
  assert.deepEqual(await times.allTextContents(), [minute, minute], "each item retains an accessible timestamp");
  assert.deepEqual(await visibleLabels(), [minute]);

  await page.getByRole("button", { name: "只看未读" }).click();
  await expect(page.getByText("第一页文章甲")).toHaveCount(0);
  await expect(times).toHaveCount(1);
  assert.deepEqual(await visibleLabels(), [minute]);
});

for (const all of [false, true]) for (const phone of [false, true]) {
  test(`${all ? "All" : "Picks"} on ${phone ? "phone" : "desktop"} appends once, folds separately and jumps directly to a local date`, async t => {
    const page = await chrome.newPage({
      timezoneId: "Europe/Dublin", reducedMotion: "reduce",
      viewport: phone ? { width: 390, height: 844 } : { width: 1024, height: 768 },
    });
    t.after(() => page.close());
    await page.clock.setFixedTime(new Date("2026-10-30T12:00:00Z"));
    const base = all ? "/all" : "/";
    await visit(page, origin + base + "?tag=calendar&category=ai-models" + (all ? "&q=model&tab=relevance" : ""));
    const articles = page.locator("main article");
    await expect(articles).toHaveCount(18);
    await expect(page.getByRole("button", { name: "Today", exact: true })).toBeVisible();
    const start = calendarReads.length;
    const y = await page.evaluate(() => {
      window.scrollTo(0, document.documentElement.scrollHeight - innerHeight - 250);
      return scrollY;
    });
    await expect(articles).toHaveCount(36);
    assert.equal(await page.evaluate(() => scrollY), y);
    if (all) {
      await expect(page.getByRole("region", { name: "2026-10-30" })).toContainText("44 items");
      await expect(page.getByRole("region", { name: "2026-10-28" })).toContainText("32 items");
    }
    const reads = calendarReads.slice(start);
    assert.equal(reads.length, 1);
    assert.equal(reads[0]!.searchParams.get(all ? "page" : "cursor"), all ? "2" : "1");
    if (!phone) {
      const railTime = (date: string) => page.getByRole("region", { name: date }).locator("time:visible").first();
      await articles.nth(12).evaluate(el => el.scrollIntoView({ block: "center" }));
      await expect(articles.first()).not.toBeInViewport();
      await expect(railTime("2026-10-30")).toBeInViewport();
      await articles.nth(24).evaluate(el => el.scrollIntoView({ block: "center" }));
      await expect(railTime("2026-10-30")).not.toBeInViewport();
      await expect(railTime("2026-10-28")).toBeInViewport();
      // Every same-minute card renders an always-lit sticky dot without hover-highlight state.
      const dots = page.getByRole("region", { name: "2026-10-30" }).locator("li span.bg-accent");
      await expect(dots).toHaveCount(18);
      await articles.nth(1).hover();
      assert.equal(await page.locator("li[data-highlight]").count(), 0);
    }
    const button = (name: string) => page.getByRole("button", { name, exact: true });
    await button("Collapse Today").press("Enter");
    await expect(articles).toHaveCount(18);
    await expect(page.getByRole("dialog", { name: "Choose date" })).toHaveCount(0);
    await button("Expand Today").press("Space");
    await expect(articles).toHaveCount(36);
    await button("Today").press("Enter");
    const calendar = page.getByRole("dialog", { name: "Choose date" });
    await expect(calendar).toBeVisible();
    await expect(calendar.getByRole("button", { name: "2026-10-30" })).toBeFocused();
    // Boundary next-month arrow is omitted on the latest month; adjacent-month cells fill the grid.
    await expect(calendar.getByRole("button", { name: "Next month" })).toHaveCount(0);
    await expect(calendar.getByRole("button", { name: "2026-09-30" })).toBeVisible();
    await page.keyboard.press("ArrowLeft");
    await expect(calendar.getByRole("button", { name: "2026-10-29" })).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(button("Today")).toBeFocused();
    await button("Today").click();
    // The date picker leaves the surrounding page interactive.
    await button("Collapse Today").click();
    await expect(calendar).toHaveCount(0);
    await button("Expand Today").click();
    await button("Today").click();
    await expect(articles).toHaveCount(36);
    await expect(calendar.getByRole("button", { name: /^(Today|Yesterday)$/ })).toHaveCount(0);
    const select = (name: string) => calendar.getByRole("button", { name, exact: true }).click();
    const browsing = calendarReads.length;
    // Aircoach-style drill-up: October, 2026 -> Months -> 2026 -> Decade Years (2020 - 2029).
    await select("October, 2026");
    await select("Sep");
    await expect(calendar.getByRole("button", { name: "2026-09-30" })).toBeVisible();
    await select("September, 2026");
    await select("2026");
    await expect(calendar.getByText("2020 - 2029", { exact: true })).toBeVisible();
    await select("2025");
    await select("Feb");
    await expect(calendar.getByRole("button", { name: "2025-02-28" })).toBeVisible();
    await select("February, 2025");
    await select("2025");
    await select("2026");
    await select("Oct");
    assert.equal(calendarReads.length, browsing, "browsing years and months does not change the feed");
    const beforeJump = calendarReads.length;
    await calendar.getByRole("button", { name: "2026-10-25" }).click();
    await expect(articles.first()).toContainText("Report 2026-10-25");
    await expect(articles).toHaveCount(18);
    // No "All dates" button after jumping; upward loading does not fire until the reader scrolls/clicks up.
    await expect(page.getByRole("link", { name: "All dates" })).toHaveCount(0);
    const jump = calendarReads.slice(beforeJump);
    assert.equal(jump.length, 1);
    const params = jump[0]!.searchParams;
    assert.equal(params.get("day"), "2026-10-25");
    assert.equal(params.get("offset"), "60,0");
    assert.equal(params.get("category"), "ai-models");
    assert.equal(params.get(all ? "page" : "cursor"), null);
    if (all) assert.deepEqual([params.get("q"), params.get("tab")], ["model", null]);

    // Scrolling up at the top of a jumped date prepends newer items and preserves the visual anchor of the first jumped card.
    const anchorTopBefore = await page.locator('[data-card-key="2026-10-25-0"]').evaluate(el => el.getBoundingClientRect().top);
    await page.evaluate(() => window.dispatchEvent(new WheelEvent("wheel", { deltaY: -120, bubbles: true })));
    await expect(articles).toHaveCount(36);
    await expect(articles.first()).toContainText("Report 2026-10-28");
    const anchorTopAfter = await page.locator('[data-card-key="2026-10-25-0"]').evaluate(el => el.getBoundingClientRect().top);
    assert.ok(Math.abs(anchorTopAfter - anchorTopBefore) < 5, `expected anchor top ${anchorTopBefore}, got ${anchorTopAfter}`);
    assert.ok(await page.evaluate(() => window.scrollY) > 100, "scrollY shifted down to keep the jumped card anchored");

    // Scrolling up toward the top loads the remaining newer page (Today) and hides the upward loader.
    await page.evaluate(() => window.scrollTo(0, 600));
    await page.evaluate(() => window.scrollTo(0, 120));
    await expect(articles).toHaveCount(54);
    await expect(articles.first()).toContainText("Report 2026-10-30");
    await expect(page.getByRole("button", { name: "Load newer" })).toHaveCount(0);

    // Clicking an empty date jumps to the nearest available news (Oct 28) instead of an empty screen.
    await page.evaluate(() => window.scrollTo(0, 0));
    await button("Today").click();
    const empty = calendar.getByRole("button", { name: "2026-10-29" });
    await expect(empty).toHaveAccessibleDescription("No news on this date");
    await empty.click();
    await expect(articles.first()).toContainText("Report 2026-10-28");
    await expect(articles).toHaveCount(18);

    if (!phone) {
      // Back to top on an earlier date returns directly to Today's top instead of the jumped date's top.
      const backToTop = page.getByRole("button", { name: "Back to top", exact: true });
      await expect(backToTop).toHaveCSS("opacity", "1");
      await backToTop.click();
      await expect(articles.first()).toContainText("Report 2026-10-30");
      await expect(page).not.toHaveURL(/day=/);
      assert.equal(await page.evaluate(() => window.scrollY), 0);

      // Pulling down while already settled at the very top refreshes the page data.
      let refreshed = false;
      const onRequest = (req: { url: () => string }) => {
        if (req.url().includes(".data")) refreshed = true;
      };
      page.on("request", onRequest);
      try {
        await expect.poll(async () => {
          if (!refreshed) {
            await page.evaluate(() => {
              window.dispatchEvent(new WheelEvent("wheel", { deltaY: -140, bubbles: true }));
              window.dispatchEvent(new WheelEvent("wheel", { deltaY: -140, bubbles: true }));
            });
          }
          return refreshed;
        }).toBe(true);
      } finally {
        page.off("request", onRequest);
      }
    } else {
      // Selecting Today returns cleanly to the head URL without day=.
      await button("Oct 28").click();
      await select("2026-10-30");
      await expect(articles.first()).toContainText("Report 2026-10-30");
      await expect(page).not.toHaveURL(/day=/);
    }
  });
}

for (const all of [false, true]) test(`${all ? "All" : "Picks"} cancels an outstanding retry when the date changes`, async t => {
  const page = await chrome.newPage({ timezoneId: "Asia/Shanghai", reducedMotion: "reduce" });
  t.after(() => page.close());
  await page.clock.setFixedTime(new Date("2026-10-30T12:00:00Z"));
  const path = all ? "/zh/all" : "/zh";
  const paging = all ? "page=2" : "cursor=1";
  let attempts = 0;
  const release = Promise.withResolvers<void>();
  t.after(() => release.resolve());
  await page.route("**/api/site/zh/**", async route => {
    if (!route.request().url().includes(paging)) return route.continue();
    if (++attempts === 1) return route.fulfill({ status: 503 });
    const response = await route.fetch();
    await release.promise;
    await route.fulfill({ response });
  });
  await visit(page, origin + path + "?tag=calendar");
  await expect(page.getByRole("button", { name: "今天", exact: true })).toBeVisible();
  await page.locator("main article").last().scrollIntoViewIfNeeded();
  const retry = page.getByRole("button", { name: "加载失败，重试" });
  await expect(retry).toBeVisible();
  assert.equal(attempts, 1);
  await retry.press("Enter");
  await expect(page.getByText("加载中…", { exact: true })).toBeVisible();
  await expect.poll(() => attempts).toBe(2);
  const aborted = page.waitForEvent("requestfailed", req => req.url().includes(paging));
  await page.getByRole("button", { name: "今天", exact: true }).click();
  await page.getByRole("dialog", { name: "选择日期" }).getByRole("button", { name: "2026-10-25" }).click();
  await expect(page.locator("main article").first()).toContainText("Report 2026-10-25");
  release.resolve();
  await aborted;
  await expect(page.locator("main article")).toHaveCount(18);
  await expect(page.locator("main")).not.toContainText("Report 2026-10-28");
});

test("All continues past page 50 without a cutoff notice or flashing Load more button", async t => {
  const page = await chrome.newPage();
  t.after(() => page.close());
  const release = Promise.withResolvers<void>();
  t.after(() => release.resolve());
  await page.route("**/api/site/**", async route => {
    if (!route.request().url().includes("page=52")) return route.continue();
    const response = await route.fetch();
    await release.promise;
    await route.fulfill({ response });
  });
  await visit(page, `${origin}/all?tag=deep&page=50`);
  await expect(page.getByRole("link", { name: "Deep page 50", exact: true })).toBeVisible();
  await expect(page.getByRole("link", { name: "Deep page 51", exact: true })).toBeVisible();
  await expect(page.getByText("Loading…", { exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Load more" })).toHaveCount(0);
  // Scroll loader shares the same single-ring spinner as pull-to-refresh (no center dot).
  assert.equal(await page.locator('[role="status"] svg circle').count(), 1);
  release.resolve();
  await expect(page.getByRole("link", { name: "Deep page 52", exact: true })).toBeVisible();
  await expect(page.getByText("That's everything", { exact: true })).toBeVisible();
  await expect(page.getByText(/first 50 pages/i)).toHaveCount(0);
});
