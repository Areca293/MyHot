// Opens the site's main pages and machine exits and checks each answers: the whole-site check after a
// deploy, and CI's check of the built site on an empty database.
//   node scripts/smoke.ts [--base http://localhost:3000]
import { inLanguage, localeOf } from "@aihot/contracts/i18n";
import { SITE } from "@aihot/site";

const at = process.argv.indexOf("--base");
const base = (at > 0 ? process.argv[at + 1] : process.env.SITE_URL) ?? "http://localhost:3000";
const isLocal = (url: string) => ["127.0.0.1", "localhost", "[::1]", "0.0.0.0"].includes(new URL(url).hostname);

const READER_PAGES = ["/", "/all", "/hot", "/daily", "/daily/archive", "/topics", "/starred", "/agent", "/about", "/feedback", "/terms", "/privacy", "/licenses", "/more"];
const PAGES = [...READER_PAGES, ...READER_PAGES.map(page => inLanguage(page, "zh")), "/admin/login"];
const MACHINE: Array<[path: string, type: RegExp]> = [
  ["/api/health", /json/],
  ["/api/healthz", /json/],
  ["/api/readyz", /json/],
  ["/api/v1/items", /json/],
  ["/api/v1/hot-topics", /json/],
  ["/api/v1/selected/snapshot", /json/],
  ["/feed.xml", /xml/],
  ["/feed/all.xml", /xml/],
  ["/zh/feed.xml", /xml/],
  ["/llms.txt", /text\/plain/],
  ["/zh/llms.txt", /text\/plain/],
  ["/robots.txt", /text\/plain/],
  ["/sitemap.xml", /xml/],
  ["/sitemaps/news.xml", /xml/],
  ["/sitemaps/zh-news.xml", /xml/],
  ["/manifest.webmanifest", /manifest/],
  ["/openapi-v1.json", /json/],
  ["/og/site.png", /image\/png/],
  ["/og/zh/site.png", /image\/png/],
  ["/icon.png", /image\/png/],
  ["/favicon.ico", /icon/],
];

let failed = 0;
async function check(path: string, expect: (res: Response, body: string) => string | null, status = 200) {
  try {
    const res = await fetch(base + path, { redirect: "manual", signal: AbortSignal.timeout(30_000) });
    const body = res.headers.get("content-type")?.startsWith("image/") ? "" : await res.text();
    if (!res.bodyUsed) await res.body?.cancel();
    const problem = res.status !== status ? `HTTP ${res.status}` : expect(res, body);
    console.log(`${problem ? "✗" : "✓"} ${path}${problem ? `  ${problem}` : ""}`);
    if (problem) failed += 1;
  } catch (error) {
    console.log(`✗ ${path}  ${String(error)}`);
    failed += 1;
  }
}

// Pages write the name as HTML text: a name such as "MyF&B" appears as "MyF&amp;B".
const htmlName = SITE.name.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#x27;");
for (const path of PAGES) await check(path, (_res, body) => {
  const language = localeOf(path) === "zh" ? "zh-CN" : "en";
  if (!body.includes(`<html lang="${language}"`)) return `Expected HTML language ${language}`;
  if (!body.includes(SITE.name) && !body.includes(htmlName)) return `The page does not name ${SITE.name}`;
  return null;
});
for (const [path, type] of MACHINE) await check(path, (res, body) => {
  if (!type.test(res.headers.get("content-type") ?? "")) return `content-type ${res.headers.get("content-type")}`;
  if (path === "/api/v1/selected/snapshot") {
    for (const item of JSON.parse(body).items) {
      const link = item.links.aihot;
      if (item.attribution.url !== link || new URL(link).pathname !== `/items/${item.id}` || (!isLocal(base) && isLocal(link))) {
        return `Invalid site or attribution link for ${item.id}`;
      }
    }
  }
  return null;
});
for (const [from, to] of [["/en", "/"], ["/en/all?category=ai-models", "/all?category=ai-models"], ["/en/feed.xml", "/feed.xml"], ["/en/llms.txt", "/llms.txt"], ["/og/en/site.png", "/og/site.png"]]) {
  await check(from!, res => res.headers.get("location") === to ? null : `Expected redirect to ${to}`, 301);
}
await check("/feed.xml", (_res, body) => body.includes("<language>en</language>") ? null : "Expected English RSS");
await check("/zh/feed.xml", (_res, body) => body.includes("<language>zh-CN</language>") ? null : "Expected Chinese RSS");
await check("/admin/login", (_res, body) => body.includes("Admin password") && body.includes("Sign in") ? null : "Expected English admin sign-in");
// MCP: the handshake answers with the site's server name.
const mcp = await fetch(`${base}/api/mcp`, {
  method: "POST",
  headers: { "content-type": "application/json", accept: "application/json, text/event-stream" },
  body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "smoke", version: "1" } } }),
}).then((r) => r.text()).catch((e) => String(e));
const mcpOk = mcp.includes(`"name":"${SITE.mcpPrefix}"`);
console.log(`${mcpOk ? "✓" : "✗"} /api/mcp initialize${mcpOk ? "" : `  ${mcp.slice(0, 200)}`}`);
if (!mcpOk) failed += 1;

// Proxies may re-encode documents. Check the origin directly on local runs or by explicit request.
if (isLocal(base) || process.argv.includes("--performance")) {
  const headers = { "accept-encoding": "br", cookie: "_ga=smoke" };
  const read = async (etag?: string) => {
    const start = performance.now();
    const res = await fetch(base + "/terms", {
      headers: { ...headers, ...(etag ? { "if-none-match": etag } : {}) }, signal: AbortSignal.timeout(8000),
    });
    await res.arrayBuffer();
    const tag = res.headers.get("etag");
    if (etag ? res.status !== 304 : res.status !== 200 || res.headers.get("content-encoding") !== "br" || !tag) {
      throw new Error(`HTTP ${res.status}, encoding=${res.headers.get("content-encoding")}, etag=${tag}`);
    }
    return { tag: tag!, ms: performance.now() - start };
  };
  try {
    const { tag } = await read();
    const samples: number[] = [];
    for (let i = 0; i < 5; i++) {
      const batch = await Promise.all(Array.from({ length: 8 }, () => read()));
      samples.push(...batch.map(sample => sample.ms));
    }
    await read(tag);
    const p95 = samples.sort((a, b) => a - b)[Math.ceil(samples.length * .95) - 1]!;
    console.log(`✓ /terms br + ETag + 304 · ${samples.length} requests · p95 ${p95.toFixed(2)} ms`);
  } catch (error) {
    console.log(`✗ /terms cache  ${String(error)}`);
    failed++;
  }
}

console.log(failed ? `\n${failed} check(s) failed` : "\nall checks passed");
process.exit(failed ? 1 : 0);
