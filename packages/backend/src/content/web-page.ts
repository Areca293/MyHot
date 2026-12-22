// Web page reading primitives: native Markdown alternate negotiation, Next.js RSC extraction,
// and fake-200 CAPTCHA / WAF / geo-block / soft-404 detection.
// Never imports paid providers so public read surfaces and free direct fetch paths stay completely decoupled.
import { guardedFetch, type EgressRoute, type GuardedResponse } from "../lib/http-fetch.ts";
import { assertPageContent, contentDocument, UnavailablePageError } from "../lib/page-content.ts";
import { collapseWhitespace, decodeEntities, escapeXml, htmlBlockText, stripTags } from "../lib/text.ts";
import { declaredCover, hasPicture, type Cover } from "./cover.ts";
import { markdownBody } from "./markdown.ts";
import {
  extractBodyImages, isSignInRedirect, MIN_BODY_CHARS, pagePublicationDate,
  type ExtractedBody, type PageRules,
} from "./readable.ts";
import { sanitizeBody, trimTrailingChrome } from "./sanitize.ts";

export const DIRECT_MAX_BYTES = 4 * 1024 * 1024;
export const DIRECT_TIMEOUT_MS = 20_000;

/** Anchor to document start so Markdown starting with `#` or YAML frontmatter embedding HTML tags stays Markdown. */
export const HTML_DOC_PATTERN = /^\s*(?:<!--[\s\S]*?-->\s*)*(?:<!doctype\s+html\b|<html\b|<head\b|<body\b|<(?:main|article|section|div|p|nav|header|footer|aside|table|ul|ol|h[1-6]|script)\b)/i;

const stripWww = (host: string) => host.toLowerCase().replace(/^www\./, "");

/** Alternate Markdown document declared in `<link rel="alternate" type="text/markdown" href="...">`, on the same host. */
export function markdownAlternateUrl(html: string, baseUrl: string): string | null {
  if (!/text\/markdown/i.test(html)) return null;
  const base = URL.parse(baseUrl);
  if (!base || (base.protocol !== "https:" && base.protocol !== "http:")) return null;
  for (const tag of html.matchAll(/<link\b([^>]*?)\/?>/gi)) {
    const attrs = new Map<string, string>();
    for (const a of tag[1]!.matchAll(/([a-z][a-z0-9:-]*)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/gi)) {
      attrs.set(a[1]!.toLowerCase(), a[2] ?? a[3] ?? a[4] ?? "");
    }
    const rel = attrs.get("rel")?.toLowerCase().split(/\s+/) ?? [];
    const type = attrs.get("type")?.split(";")[0]?.trim().toLowerCase();
    const href = attrs.get("href")?.replace(/&amp;/gi, "&").trim();
    if (!rel.includes("alternate") || type !== "text/markdown" || !href) continue;
    const alt = URL.parse(href, base);
    if (!alt || alt.username || alt.password) continue;
    if (alt.protocol !== "https:" && !(alt.protocol === "http:" && base.protocol === "http:")) continue;
    if (stripWww(alt.hostname) !== stripWww(base.hostname) || alt.port !== base.port) continue;
    if (alt.href === base.href) continue;
    return alt.href;
  }
  return null;
}

export type AlternateMarkdownResult =
  | { status: "ok"; text: string; contentType: string; url: string; askedUrl: string }
  | { status: "blocked"; blocked: BlockedOrErrorResult };

/**
 * Fetches a same-host `<link rel="alternate" type="text/markdown">` document when present.
 * Preserves hard access blocks (HTTP 401/451, login redirects, fake-200 HTML/Markdown CAPTCHA/geo walls)
 * so callers never treat a blocked alternate as missing.
 */
export async function fetchAlternateMarkdown(
  html: string,
  baseUrl: string,
  opts: { timeoutMs?: number; maxBytes?: number; route?: EgressRoute; headers?: Record<string, string>; extraDetector?: ExtraBlockDetector } = {},
): Promise<AlternateMarkdownResult | null> {
  const alt = markdownAlternateUrl(html, baseUrl);
  if (!alt) return null;
  try {
    const md = await guardedFetch(alt, {
      headers: { ...(opts.headers ?? {}), accept: "text/markdown, text/plain;q=0.9, */*;q=0.5" },
      timeoutMs: opts.timeoutMs ?? DIRECT_TIMEOUT_MS,
      maxBytes: opts.maxBytes ?? DIRECT_MAX_BYTES,
      redirectPolicy: "same-origin",
      ...(opts.route ? { route: opts.route } : {}),
    });
    if (md.status !== 200) {
      const failure = classifyHttpFailure(md, alt, opts);
      if (failure.status === "blocked" && (failure.blockKind === "captcha" || failure.blockKind === "login_redirect" || failure.blockKind === "geo_block")) {
        return { status: "blocked", blocked: failure };
      }
      return null;
    }
    const mdType = (md.headers.get("content-type") ?? "").toLowerCase();
    const mdText = md.text();
    const landed = md.url || alt;
    const blocked = detectBlockedBody(mdText, mdType, alt, landed, md.status, opts);
    if (blocked && blocked.status === "blocked" && (blocked.blockKind === "captcha" || blocked.blockKind === "login_redirect" || blocked.blockKind === "geo_block")) {
      return { status: "blocked", blocked };
    }
    if (mdText.trim() && !mdType.includes("text/html") && !/^\s*<(?:!doctype\s+html|html\b)/i.test(mdText)) {
      return { status: "ok", text: mdText, contentType: mdType || "text/markdown", url: landed, askedUrl: alt };
    }
  } catch {
    // Alternate markdown unavailable; caller retains the HTML already fetched.
  }
  return null;
}

// Next.js Flight `T` chunks carry arbitrary large string props — not only article prose,
// but also SVG path `d` attributes, inline scripts/analytics, CSS/`@font-face`/Tailwind rules,
// and JSON-LD blocks. Filter non-prose payloads at chunk level before joining.
const RSC_NON_PROSE_PREFIX = /^(?:data:|<\?xml\b|<svg\b|["']use strict["']\s*;?|[!(]?\s*(?:async\s+)?function\b|\(\s*(?:[^()]{0,120})?\)\s*=>|(?:window|globalThis|document|self)\.[A-Za-z_$]|(?:var|let|const)(?:\s+[A-Za-z_$][\w$]*\s*=|\s*[{[])|(?:import|export)\s+(?:default\b|const\b|let\b|var\b|function\b|class\b|type\b|\{|\[|\*)|@(?:font-face|media|keyframes|supports|layer|import|charset)\b|:root\b|(?:polygon|path|linear-gradient|radial-gradient)\()/i;
const RSC_SVG_PATH_START = /^[Mm]\s*-?(?:\d+\.?\d*|\.\d+)(?:[\s,]+-?(?:\d+\.?\d*|\.\d+))*/;
const RSC_CSS_DECLARATION = /(?:^|[{;\s])(?:--[a-z0-9-]+|font-family|font-weight|font-size|background(?:-color|-image)?|display|position|margin|padding|border(?:-radius)?|z-index|grid-template|flex-direction|color|opacity|transform|transition)\s*:/gi;
const RSC_JS_RUNTIME = /\b(?:Object\.defineProperty|requestAnimationFrame|addEventListener|querySelector(?:All)?|localStorage|sessionStorage|documentElement|matchMedia|dataLayer|window\.\w+|document\.\w+)\b/;
const RSC_CODE_BODY_PREFIX = /^(?:def\s+\w+\s*\(|class\s+\w+[\s(:{]|import\s+[\w{*]|\s*from\s+[\w.]+\s+import\b|#include\b|package\s+\w+|func\s+\w+\s*\(|(?:public|private|protected)\s+(?:class|static|void)\b|SELECT\s+.+\s+FROM\b)/i;

function isNonProseRscChunk(raw: string): boolean {
  const s = raw.trim();
  if (!s) return true;
  if (RSC_NON_PROSE_PREFIX.test(s)) return true;

  // SVG path `d` coordinate payloads (e.g. "m.875 157.2-.806-.592...").
  if (RSC_SVG_PATH_START.test(s)) {
    const nonPath = s.replace(/[MmLlHhVvCcSsQqTtAaZz0-9.,+\-\s]/g, "");
    if (nonPath.length <= s.length * 0.05) return true;
  }

  // JSON / JSON-LD objects and arrays.
  if ((s.startsWith("{") && s.endsWith("}")) || (s.startsWith("[") && s.endsWith("]"))) {
    if (s.includes('"@context"') || s.includes('"@type"')) return true;
    try {
      const parsed = JSON.parse(s);
      if (parsed && typeof parsed === "object") return true;
    } catch { /* not valid JSON */ }
  }

  // Inline stylesheets (CSS rules / custom properties).
  if (s.includes("{") && s.includes("}")) {
    const cssProps = s.match(RSC_CSS_DECLARATION);
    if (cssProps && cssProps.length >= 2) return true;
  }

  // Utility / Tailwind class-list blobs (e.g. "[&_img]:w_[unset] [&_a]:...").
  const tokens = s.split(/\s+/);
  if (tokens.length >= 6) {
    let utilityTokens = 0;
    for (const tok of tokens) {
      if (/(?:\[&[^\]]*\]|:(?:[a-z0-9_-]+|\[[^\]]+\])|\b(?:hover|focus|dark|sm|md|lg|xl):)/i.test(tok)) {
        utilityTokens += 1;
      }
    }
    if (utilityTokens / tokens.length >= 0.4) return true;
  }

  // Inline JavaScript / telemetry snippets not caught by prefix.
  if (RSC_JS_RUNTIME.test(s) && /[;{}]/.test(s)) {
    const syntaxChars = (s.match(/[{}();=]/g) ?? []).length;
    if (syntaxChars >= 6) return true;
  }

  return false;
}

/** Verifies extracted RSC text is genuine natural-language article prose rather than code, CSS, JSON or SVG data. */
function isNaturalLanguageProse(text: string): boolean {
  const s = text.trim();
  if (s.length < MIN_BODY_CHARS) return false;
  if (RSC_CODE_BODY_PREFIX.test(s)) return false;

  const compact = s.replace(/\s+/g, "");
  if (!compact.length) return false;

  const codeSymbols = (compact.match(/[{}[\]();=<>\\]/g) ?? []).length;
  if (codeSymbols / compact.length > 0.06) return false;
  const digits = (compact.match(/\d/g) ?? []).length;
  if (digits / compact.length > 0.25) return false;

  const cjkChars = (compact.match(/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/gu) ?? []).length;
  const alphaChars = (compact.match(/[A-Za-z]/g) ?? []).length;
  if ((cjkChars + alphaChars) / compact.length < 0.55) return false;

  if (cjkChars >= 40) {
    const punct = (s.match(/[。！？，、；：,.!?]/g) ?? []).length;
    return punct >= 2;
  }

  const words = s.match(/\b[A-Za-z]{2,}\b/g) ?? [];
  if (words.length < 25) return false;
  const avgWordLen = words.reduce((sum, w) => sum + w.length, 0) / words.length;
  if (avgWordLen < 2.8 || avgWordLen > 12) return false;
  const sentences = (s.match(/[.!?。！？](?:\s|$)/g) ?? []).length;
  return sentences >= 2;
}

/** Text chunks streamed in Next.js App Router Flight scripts (`self.__next_f.push([1, "..."])`). */
export function extractRscText(document: ReturnType<typeof contentDocument>): string {
  let payload = "";
  for (const script of document.querySelectorAll("script:not([src])")) {
    const type = script.getAttribute("type")?.toLowerCase();
    if (type && type !== "text/javascript" && type !== "application/javascript") continue;
    const text = script.textContent ?? "";
    if (!text.includes("__next_f.push")) continue;
    for (const match of text.matchAll(/(?:self|window)\.__next_f\.push\(\[1,("(?:[^"\\]|\\.)*")\]\)/g)) {
      try { payload += JSON.parse(match[1]!) as string; } catch { /* skip malformed chunk */ }
    }
  }
  if (!payload) return "";
  const buf = Buffer.from(payload, "utf8");
  const texts: string[] = [];
  let pos = 0;
  while (pos < buf.length) {
    while (pos < buf.length && (buf[pos] === 0x0a || buf[pos] === 0x0d)) pos++;
    if (pos >= buf.length) break;
    const colon = buf.indexOf(0x3a, pos);
    if (colon < 0) break;
    const id = buf.subarray(pos, colon).toString("ascii");
    if (!/^[0-9a-f]*$/i.test(id)) break;
    if (buf[colon + 1] === 0x54) {
      const comma = buf.indexOf(0x2c, colon + 2);
      if (comma < 0) break;
      const lenHex = buf.subarray(colon + 2, comma).toString("ascii");
      if (!/^[0-9a-f]+$/i.test(lenHex)) break;
      const len = parseInt(lenHex, 16);
      if (!Number.isSafeInteger(len) || len < 0 || comma + 1 + len > buf.length) break;
      const chunk = buf.subarray(comma + 1, comma + 1 + len).toString("utf8").trim();
      if (chunk && !isNonProseRscChunk(chunk)) {
        const clean = htmlBlockText(chunk).trim() || stripTags(chunk).trim();
        if (clean && !isNonProseRscChunk(clean)) texts.push(clean);
      }
      pos = comma + 1 + len;
    } else {
      const nl = buf.indexOf(0x0a, colon + 1);
      pos = nl < 0 ? buf.length : nl + 1;
    }
  }
  return texts.join("\n");
}

/** Reads publication date and declared cover from an HTML page's metadata without failing on non-article bodies. */
export function htmlPageMeta(
  html: string,
  pageUrl: string,
  utcOffset?: string,
): { publishedAt: Date | null; publicationTime: string | null; cover: Cover | null } {
  try {
    const document = contentDocument(html);
    return { ...pagePublicationDate(document, utcOffset), cover: declaredCover(document, pageUrl) };
  } catch {
    return { publishedAt: null, publicationTime: null, cover: null };
  }
}

/**
 * Drops a leading YAML metadata block: Markdown renders it as a rule and a heading, so the page's title,
 * description and agent instructions would open the stored body. Only a block that is all YAML lines (keys,
 * indented values, list items, comments, blank lines) and names a title: an article that opens with a rule,
 * a note and another rule keeps them.
 */
function withoutFrontMatter(markdown: string): string {
  const block = /^---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/.exec(markdown);
  if (!block) return markdown;
  const lines = block[1]!.split(/\r?\n/);
  const yaml = lines.every(line => /^(?:[ \t]*(?:#.*)?|[A-Za-z_][\w-]*[ \t]*:.*|[ \t]+\S.*|-[ \t].*)$/.test(line));
  return yaml && lines.some(line => /^title[ \t]*:/i.test(line)) ? markdown.slice(block[0].length) : markdown;
}

/** Parses native or alternate Markdown into a sanitized article body (never wrapped in `<pre>`). */
export function extractMarkdownBody(
  rawMarkdown: string,
  pageUrl: string,
  meta?: { publishedAt?: Date | null; publicationTime?: string | null; cover?: Cover | null },
): ExtractedBody | null {
  const trimmed = withoutFrontMatter(rawMarkdown.trim()).trim();
  if (trimmed.length < MIN_BODY_CHARS) return null;
  const html = markdownBody(trimmed, pageUrl);
  const text = stripTags(html);
  if (text.length < MIN_BODY_CHARS) return null;
  try { assertPageContent("", text); }
  catch (error) {
    if (error instanceof UnavailablePageError) return null;
    throw error;
  }
  const cover = meta?.cover && !hasPicture(html) ? meta.cover : null;
  return {
    html,
    text,
    images: extractBodyImages(html),
    via: "markdown",
    ...(meta?.publishedAt !== undefined ? { publishedAt: meta.publishedAt, publicationTime: meta.publicationTime ?? null } : {}),
    ...(cover ? { cover } : {}),
  };
}

/** Extracts article prose from Next.js App Router Flight scripts when Readability finds no DOM body. */
export function extractRscBody(html: string, pageUrl: string, rules: PageRules = {}): ExtractedBody | null {
  let document: ReturnType<typeof contentDocument>;
  try { document = contentDocument(html); }
  catch (error) {
    if (error instanceof UnavailablePageError) return null;
    throw error;
  }
  const rsc = extractRscText(document);
  if (!rsc || !isNaturalLanguageProse(rsc)) return null;
  if (detectBlockedBody(rsc, "text/plain", pageUrl, pageUrl, 200, { checkLoginRedirect: false })) return null;
  try { assertPageContent(document.querySelector("title")?.textContent ?? "", rsc); }
  catch (error) {
    if (error instanceof UnavailablePageError) return null;
    throw error;
  }
  const paragraphs = rsc.split(/\n+/).map((p) => p.trim()).filter((p) => p && !isNonProseRscChunk(p));
  const clean = trimTrailingChrome(sanitizeBody(paragraphs.map((p) => `<p>${escapeXml(p)}</p>`).join("\n"), pageUrl));
  const text = stripTags(clean);
  if (!isNaturalLanguageProse(text)) return null;
  const date = pagePublicationDate(document, rules.utcOffset);
  const declared = declaredCover(document, pageUrl);
  return { html: clean, text, images: [], via: "text", ...date, cover: declared };
}

export type PageBlockKind = "captcha" | "waf" | "login_redirect" | "geo_block";

export type BlockedOrErrorResult =
  | { status: "blocked"; blockKind: PageBlockKind; reason: string; httpStatus: number | null; url: string }
  | { status: "error"; reason: string; httpStatus: number | null; url: string };

export interface BlockDetectionContext {
  body: string;
  isMarkdown: boolean;
  title: string;
  titleHead: string;
  visible: string;
  lead: string;
  httpStatus: number;
  landedUrl: string;
  truncated: boolean;
}

export type ExtraBlockDetector = (ctx: BlockDetectionContext) => BlockedOrErrorResult | null;

// Generic block & interstitial classifiers — ordered so CAPTCHA is always detected cleanly and never bypassed,
// while honoring page-content.ts's invariant: match full-page interstitial templates, never keywords inside news prose.
const CAPTCHA_TITLE = /^(?:just a moment\.{0,3}|attention required!?|security verification|human verification|verify you are human|bot verification|安全验证|人机验证|行为验证|访问验证|环境异常|请完成验证|验证码)$/i;
const CAPTCHA_VENDOR_TITLE = /cloudflare\b[\s\S]{0,60}(?:security verification|attention required|just a moment|verify you are human|安全验证)|(?:security verification|attention required|just a moment)\b[\s\S]{0,60}cloudflare/i;
const CAPTCHA_BODY = /performing security verification|verify(?:ing)? (?:that )?you are (?:a )?human|complete the (?:security check|captcha)|checking your browser before accessing|enable javascript and cookies to continue|cloudflare[\s\S]{0,120}(?:verify you are human|security check|checking your browser)|请验证您是真人|验证您是真人|证明您是真人|正在(?:进行)?安全验证|安全校验中|请(?:完成|进行)(?:人机|安全|滑块|拼图)验证|拖动滑块完成验证|当前环境异常|请完成验证后继续访问|访问过于频繁[，,]?请(?:完成)?验证|微信公众平台[\s\S]{0,40}环境异常/i;
const CAPTCHA_WIDGET_HTML = /(?:geetest|gt4\.js|hcaptcha\.com\/1\/api\.js|challenges\.cloudflare\.com\/turnstile|google\.com\/recaptcha|turing\.captcha\.qcloud\.com|waf-captcha|cf-turnstile|cf_chl_opt|_cf_chl_|acw_sc__v2|waf-challenge)/i;
// Full-page WAF/challenge markers only; ordinary embedded widgets (Turnstile/reCAPTCHA/hCaptcha in blog footers)
// stay in CAPTCHA_WIDGET_HTML under the strict < 400-char empty-shell cap.
const CAPTCHA_INTERSTITIAL_HTML = /(?:cf_chl_opt|_cf_chl_|acw_sc__v2|waf-challenge)/i;
const GEO_BLOCK_SCRIPT_HTML = /"(?:error|errorCode|code)"\s*:\s*"REGION_NOT_AVAILABLE"/i;
const GEO_BLOCK_BODY = /暂不支持(?:您所在的?|当前)地区|当前地区(?:暂)?不可用|not available in your (?:country|region)|service is not available in your region|unsupported country or region|\bREGION_NOT_AVAILABLE\b/i;
const GEO_BLOCK_SHORT_BODY = /\bgeo[- ]?blocked\b/i;
const WAF_TITLE = /^(?:access denied|403 forbidden|forbidden|request blocked|blocked|too many requests|访问受限|无权访问|访问被拒绝|请求被拦截)$/i;
const WAF_BODY = /^(?:access denied|you don't have permission to access|request blocked|your ip has been blocked|web application firewall|您的访问受限|请求被防火墙拦截|访问过于频繁)/i;
const SOFT_404_TITLE = /^(?:(?:error\s*)?(?:404|410|500|502|503|504)(?:\s*:?\s*(?:page )?(?:not found|gone|internal server error|bad gateway|service unavailable|gateway time-?out))?|(?:page )?not found|页面不存在|找不到(?:该)?页面|您访问的页面不存在)$/i;
const SOFT_404_BODY = /^(?:404\b|page not found|we couldn't find the page you were looking for|the page you (?:are looking for|requested) (?:cannot|could not|was not) (?:be )?found|页面不存在|找不到(?:该)?页面|您访问的页面不存在|该页面已被删除)/i;

function hasArticleStructure(body: string, isMarkdown: boolean, visibleLen: number): boolean {
  if (!isMarkdown) {
    if (/<article\b/i.test(body)) return true;
    return visibleLen >= 260 && (body.match(/<p\b/gi)?.length ?? 0) >= 3;
  }
  return visibleLen >= 260 && /^#\s+\S/m.test(body);
}

export function rawHtmlTitle(html: string): string {
  const m = /<title\b[^>]*>([\s\S]*?)<\/title>/i.exec(html);
  return m ? collapseWhitespace(decodeEntities(stripTags(m[1]!))) : "";
}

/** Detects fake-200 CAPTCHA, WAF, geo-block, sign-in redirect, and soft-404 interstitial pages. */
export function detectBlockedBody(
  body: string,
  contentType: string,
  askedUrl: string,
  landedUrl: string,
  httpStatus: number,
  opts: { checkLoginRedirect?: boolean; truncated?: boolean; extraDetector?: ExtraBlockDetector } = {},
): BlockedOrErrorResult | null {
  if (opts.checkLoginRedirect !== false && isSignInRedirect(askedUrl, landedUrl)) {
    return { status: "blocked", blockKind: "login_redirect", reason: "重定向到登录页", httpStatus, url: landedUrl };
  }
  const type = contentType.toLowerCase();
  const isMarkdown = type.includes("text/markdown") || type.includes("text/plain") || !HTML_DOC_PATTERN.test(body);
  const title = isMarkdown ? "" : rawHtmlTitle(body);
  const titleParts = title.split(/\s+[|—–-]\s+/);
  const titleHead = titleParts[0] ?? "";
  const titleTail = titleParts.length > 1 ? (titleParts.at(-1) ?? "") : "";
  const visible = isMarkdown ? collapseWhitespace(body) : collapseWhitespace(stripTags(body));
  const lead = visible.slice(0, 1500);
  const truncated = opts.truncated === true;
  const articleLike = hasArticleStructure(body, isMarkdown, visible.length);

  if (opts.extraDetector) {
    const custom = opts.extraDetector({ body, isMarkdown, title, titleHead, visible, lead, httpStatus, landedUrl, truncated });
    if (custom) return custom;
  }

  if (!isMarkdown && GEO_BLOCK_SCRIPT_HTML.test(body)) {
    return { status: "blocked", blockKind: "geo_block", reason: "页面返回地区受限标记", httpStatus, url: landedUrl };
  }
  if (CAPTCHA_TITLE.test(titleHead)
    || (!articleLike && visible.length < 1500 && CAPTCHA_TITLE.test(titleTail))
    || CAPTCHA_VENDOR_TITLE.test(title)
    || (!articleLike && visible.length < 600 && CAPTCHA_BODY.test(lead))
    || (!isMarkdown && !truncated && visible.length < 1200 && CAPTCHA_INTERSTITIAL_HTML.test(body))
    || (!articleLike && !isMarkdown && !truncated && visible.length < 400 && CAPTCHA_WIDGET_HTML.test(body))) {
    return { status: "blocked", blockKind: "captcha", reason: title ? `触发验证码/安全验证（${title}）` : "触发验证码/安全验证", httpStatus, url: landedUrl };
  }
  const wafMatched = WAF_TITLE.test(titleHead) || (visible.length < 1500 && WAF_BODY.test(lead));
  if ((!articleLike && visible.length < 400 && (GEO_BLOCK_BODY.test(lead) || GEO_BLOCK_SHORT_BODY.test(lead)))
    || (!articleLike && wafMatched && (GEO_BLOCK_BODY.test(lead) || GEO_BLOCK_SHORT_BODY.test(lead)))) {
    return { status: "blocked", blockKind: "geo_block", reason: "页面提示地区受限", httpStatus, url: landedUrl };
  }
  if (wafMatched) {
    return { status: "blocked", blockKind: "waf", reason: title ? `访问被拦截（${title}）` : "访问被拦截", httpStatus, url: landedUrl };
  }
  if (SOFT_404_TITLE.test(titleHead) || (visible.length < 1500 && SOFT_404_BODY.test(lead))) {
    return { status: "error", reason: title ? `软 404/错误页（${title}）` : "软 404/错误页", httpStatus, url: landedUrl };
  }
  return null;
}

/** Classifies a non-200 HTTP response into blocked (captcha / geo / waf / login) or error. */
function classifyHttpFailure(
  res: GuardedResponse,
  askedUrl: string,
  opts: { extraDetector?: ExtraBlockDetector } = {},
): BlockedOrErrorResult {
  const landed = res.url || askedUrl;
  const status = res.status;
  if (status === 401) {
    return { status: "blocked", blockKind: "login_redirect", reason: "HTTP 401 需登录访问", httpStatus: status, url: landed };
  }
  if (status === 404 || status === 410) {
    return { status: "error", reason: `HTTP ${status}`, httpStatus: status, url: landed };
  }
  if (status === 403 || status === 429 || status === 451 || status === 503) {
    const body = res.text();
    const title = rawHtmlTitle(body);
    const titleParts = title.split(/\s+[|—–-]\s+/);
    const titleHead = titleParts[0] ?? "";
    const titleTail = titleParts.length > 1 ? (titleParts.at(-1) ?? "") : "";
    const visible = collapseWhitespace(stripTags(body)).slice(0, 1500);
    if (opts.extraDetector) {
      const custom = opts.extraDetector({ body, isMarkdown: false, title, titleHead, visible, lead: visible, httpStatus: status, landedUrl: landed, truncated: false });
      if (custom && custom.status === "blocked") {
        return { ...custom, reason: `HTTP ${status} ${custom.reason}` };
      }
    }
    if (CAPTCHA_TITLE.test(titleHead) || CAPTCHA_TITLE.test(titleTail) || CAPTCHA_VENDOR_TITLE.test(title) || CAPTCHA_BODY.test(visible) || CAPTCHA_WIDGET_HTML.test(body)) {
      return { status: "blocked", blockKind: "captcha", reason: `HTTP ${status} 触发验证码/安全验证`, httpStatus: status, url: landed };
    }
    if (status === 451 || GEO_BLOCK_SCRIPT_HTML.test(body) || GEO_BLOCK_BODY.test(visible) || GEO_BLOCK_SHORT_BODY.test(visible)) {
      return { status: "blocked", blockKind: "geo_block", reason: `HTTP ${status} 地区限制`, httpStatus: status, url: landed };
    }
    if (status === 403 || status === 429) {
      return { status: "blocked", blockKind: "waf", reason: `HTTP ${status}`, httpStatus: status, url: landed };
    }
  }
  return { status: "error", reason: `HTTP ${status}`, httpStatus: status, url: landed };
}
