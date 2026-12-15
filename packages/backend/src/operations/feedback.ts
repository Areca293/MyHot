// Feedback: content, optional email, page URL, one optional screenshot stored locally under
// FEEDBACK_SCREENSHOTS_DIR. Abuse control uses an unreadable source identifier (HMAC of client IP +
// UA family), persistent rate limits, temporary bans and exact-submission retry deduplication.
// Confirmed email abuse can be paused by a moderator; unverified contact details never link automatic
// bans across sources.
import { createHash, createHmac, randomUUID } from "node:crypto";
import { mkdir, readFile, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import sharp from "sharp";
import { config, credential } from "../config.ts";
import { sql, type Db } from "../db.ts";
import { audit } from "../audit.ts";
import { serverModules, type FeedbackGuardVerdict } from "../modules.ts";

export const FEEDBACK_SCREENSHOTS_DIR = "feedback-screenshots";

export const feedbackScreenshotsDir = () => path.join(config.dataDir, FEEDBACK_SCREENSHOTS_DIR);

export function feedbackScreenshotPath(key: string | null): string | null {
  if (!key?.startsWith("local:")) return null;
  const name = key.slice("local:".length);
  return /^[\w.-]+$/.test(name) ? path.join(feedbackScreenshotsDir(), name) : null;
}

export async function readFeedbackScreenshotData(key: string | null): Promise<Buffer | null> {
  const file = feedbackScreenshotPath(key);
  return file ? readFile(file).catch(() => null) : null;
}

export async function deleteFeedbackScreenshotFile(key: string | null): Promise<void> {
  const file = feedbackScreenshotPath(key);
  if (file) await unlink(file).catch(() => {});
}

export class FeedbackRejected extends Error {
  readonly status: number;
  readonly code: string;
  readonly retryAfter?: number;
  constructor(status: number, code: string, message: string, retryAfter?: number) {
    super(message);
    this.status = status;
    this.code = code;
    this.retryAfter = retryAfter;
  }
}

/** The picture's real type from its first bytes (what the browser claimed is not trusted). */
export function sniffImageType(data: Buffer): "image/png" | "image/jpeg" | "image/webp" | "image/gif" | null {
  if (data.length >= 8 && data.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return "image/png";
  if (data.length >= 3 && data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff) return "image/jpeg";
  if (data.length >= 12 && data.subarray(0, 4).toString("latin1") === "RIFF" && data.subarray(8, 12).toString("latin1") === "WEBP") return "image/webp";
  if (data.length >= 6 && /^GIF8[79]a$/.test(data.subarray(0, 6).toString("latin1"))) return "image/gif";
  return null;
}

/** The key of both unreadable identifiers below; prefers a dedicated secret so rotating SESSION_SECRET does not churn bans. */
const identifierSecret = () => credential("auth", "FEEDBACK_HASH_SECRET") ?? credential("auth", "SESSION_SECRET") ?? "dev-feedback-secret";

export function feedbackSourceHash(ip: string, userAgent: string): string {
  const uaFamily = (userAgent.match(/(Chrome|Safari|Firefox|Edg|MicroMessenger|Mobile|Android|iPhone|iPad|Mac OS X|Windows)/g) ?? []).slice(0, 4).join("/");
  return createHmac("sha256", identifierSecret()).update(`${ip}|${uaFamily}`).digest("base64url").slice(0, 24);
}

/** An explicit moderator ban can follow a supplied email without storing it in the ban/audit log. */
export function feedbackEmailKey(email: string): string {
  return `email:${createHmac("sha256", identifierSecret()).update(email.trim().toLowerCase()).digest("base64url")}`;
}

const HOUR = 3600_000;
/** Different reports a source may save in a rolling hour: genuine reporters never sent more over 90 days, while 10 kept letting spam in. */
const MAX_SUBMISSIONS = 3;
/** Attempts an hour, retries included, for a source and for its whole network: rotating browsers once saved 47 reports
 *  from one network, so an office or campus sharing an address shares this too. */
const MAX_ATTEMPTS = 20;
type Submission = { at: number; id: number; fingerprint: string };

/** Expiry is enforced on reads; housekeeping only removes the no-longer-effective records. */
export async function expireFeedbackBans(db: Db = sql, now = new Date(), keys?: string[]) {
  const rows = await db<{ source_hash: string; reason: string | null; expires_at: Date }[]>`
    DELETE FROM feedback_bans WHERE expires_at <= ${now} ${keys ? db`AND source_hash IN ${db(keys)}` : db``}
    RETURNING source_hash, reason, expires_at`;
  for (const row of rows) await audit("feedback-auto", "feedback.unban", `feedback-source:${row.source_hash}`, "临时封禁到期", row, null, { db });
  return rows.count;
}

export async function pruneFeedbackSubmissionState(now: Date) {
  return (await sql`DELETE FROM feedback_submission_state WHERE expires_at <= ${now}`).count;
}

/** A moderator's release also clears the rate window so the next report is not immediately banned. */
export async function resetFeedbackSubmissionState(source: string, db: Db = sql) {
  await db`DELETE FROM feedback_submission_state WHERE source_hash = ${source}`;
}

/**
 * The page a report came from, as the admin opens it: a web address or a path on this site. A script or data
 * address (the form takes it from a link) is dropped and the report kept; a leading "//" or "/\" leaves the site.
 */
function pageAddress(raw: string | null | undefined): string | null {
  const page = raw?.trim().slice(0, 500);
  if (!page) return null;
  if (page.startsWith("/")) return /^\/[/\\]/.test(page) ? null : page;
  try {
    return ["http:", "https:"].includes(new URL(page).protocol) ? page : null;
  } catch {
    return null;
  }
}

export interface FeedbackInput {
  content: string;
  email?: string | null;
  pageUrl?: string | null;
  screenshot?: { mime: string; data: Buffer } | null;
  ip: string;
  userAgent: string;
}

export async function submitFeedback(input: FeedbackInput): Promise<{ id: number }> {
  const content = input.content.trim();
  if (content.length < 2) throw new FeedbackRejected(400, "invalid_request", "请写下反馈内容。");
  if (content.length > 5000) throw new FeedbackRejected(400, "invalid_request", "反馈内容最多 5000 字。");
  const email = input.email?.trim() || null;
  if (email && (email.length > 200 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))) throw new FeedbackRejected(400, "invalid_request", "邮箱格式不正确。");
  const pageUrl = pageAddress(input.pageUrl);
  const surfaceId = sitePath(pageUrl);
  const source = feedbackSourceHash(input.ip, input.userAgent);
  const network = `network:${createHmac("sha256", identifierSecret()).update(input.ip).digest("base64url")}`;
  // A ban holds under every key the source is known by.
  const keys = [source, ...serverModules().flatMap((m) => m.feedbackKeys?.(input.ip) ?? []), ...(email ? [feedbackEmailKey(email)] : [])];
  // Check before decoding an image, then again under the per-source row lock below.
  const activeBan = async (db: Db, now: Date) => {
    const [ban] = await db<{ expires_at: Date | null }[]>`SELECT expires_at FROM feedback_bans
      WHERE source_hash IN ${db(keys)} AND (expires_at IS NULL OR expires_at > ${now})
      ORDER BY expires_at DESC NULLS FIRST LIMIT 1`;
    if (!ban) return null;
    return ban.expires_at
      ? new FeedbackRejected(429, "rate_limited", "提交太频繁，已暂停接收，请稍后再试，草稿已为你保留。", Math.max(1, Math.ceil((ban.expires_at.getTime() - now.getTime()) / 1000)))
      : new FeedbackRejected(403, "forbidden", "暂时无法提交反馈。");
  };
  const banned = await activeBan(sql, new Date());
  if (banned) throw banned;

  let mime: ReturnType<typeof sniffImageType> = null;
  if (input.screenshot) {
    // Some phones send JPEGs as image/jpg or with no type at all: the bytes decide.
    mime = sniffImageType(input.screenshot.data);
    if (!mime) throw new FeedbackRejected(400, "invalid_request", "截图需要是 PNG、JPG、WebP 或 GIF。");
    if (input.screenshot.data.length > 8 * 1024 * 1024) throw new FeedbackRejected(400, "invalid_request", "截图最大 8MB。");
  }
  // Preserve code and whitespace inside reports. Changed contact, page or screenshot is a new report.
  const fingerprint = createHash("sha256").update(JSON.stringify([content, email, pageUrl,
    input.screenshot ? createHash("sha256").update(input.screenshot.data).digest("hex") : null])).digest("hex");
  let file: string | null = null;
  try {
    const result = await sql.begin(async (tx): Promise<{ id: number } | FeedbackRejected> => {
      // Concurrent retries and blue/green API processes must share the same decision and saved ID.
      // The upsert also prevents housekeeping from deleting an expired row before it is locked.
      // Lock the shared network before the browser source in every API process.
      const [networkState] = await tx<{ attempts: number[] }[]>`
        INSERT INTO feedback_submission_state (source_hash, expires_at) VALUES (${network}, ${new Date(Date.now() + HOUR)})
        ON CONFLICT (source_hash) DO UPDATE SET expires_at = EXCLUDED.expires_at RETURNING attempts`;
      const [state] = await tx<{ attempts: number[]; submissions: Submission[] }[]>`
        INSERT INTO feedback_submission_state (source_hash, expires_at) VALUES (${source}, ${new Date(Date.now() + HOUR)})
        ON CONFLICT (source_hash) DO UPDATE SET expires_at = EXCLUDED.expires_at RETURNING attempts, submissions`;
      const now = Date.now();
      const ban = await activeBan(tx, new Date(now));
      if (ban) return ban;
      await expireFeedbackBans(tx, new Date(now), keys);
      const attempts = state!.attempts.filter(t => t > now - HOUR);
      const submissions = state!.submissions.filter(s => s.at > now - HOUR);
      const duplicate = submissions.find(s => s.fingerprint === fingerprint);
      // A lost response or a few repeated clicks are safe retries. A continuing replay is still abuse.
      if (attempts.length >= MAX_ATTEMPTS || (!duplicate && submissions.length >= MAX_SUBMISSIONS)) {
        const until = new Date(now + HOUR);
        const reason = duplicate ? "持续重复提交反馈" : "一小时内持续提交反馈";
        await tx`INSERT INTO feedback_bans (source_hash, reason, created_by, expires_at)
          VALUES (${source}, ${reason}, 'feedback-auto', ${until})
          ON CONFLICT (source_hash) DO NOTHING`;
        await audit("feedback-auto", "feedback.ban", `feedback-source:${source}`, reason, null, { expires_at: until.toISOString() }, { db: tx });
        return new FeedbackRejected(429, "rate_limited", "反馈提交过于频繁，已暂停 1 小时。请稍后再试，草稿会保留。", 3600);
      }
      // A shared quota throttles rotating UA families without banning the whole network.
      const networkAttempts = networkState!.attempts.filter(t => t > now - HOUR);
      if (networkAttempts.length >= MAX_ATTEMPTS) {
        return new FeedbackRejected(429, "rate_limited", "当前网络提交太频繁，请稍后再试，草稿已为你保留。", Math.max(1, Math.ceil((networkAttempts[0]! + HOUR - now) / 1000)));
      }
      networkAttempts.push(now);
      await tx`UPDATE feedback_submission_state SET attempts = ${tx.json(networkAttempts)} WHERE source_hash = ${network}`;
      attempts.push(now);
      await tx`UPDATE feedback_submission_state SET attempts = ${tx.json(attempts)}, submissions = ${tx.json(submissions)}, expires_at = ${new Date(now + HOUR)} WHERE source_hash = ${source}`;
      if (duplicate) return { id: duplicate.id };
      let screenshotKey: string | null = null;
      if (input.screenshot && mime) {
        const image = await sharp(input.screenshot.data, { limitInputPixels: 16_000_000, failOn: "error" }).metadata().catch(() => null);
        if (!image || image.width * image.height * (image.pages ?? 1) > 16_000_000) {
          return new FeedbackRejected(400, "invalid_request", "截图无法识别或像素过多，请换一张图片。");
        }
        const name = `${randomUUID()}.${mime.split("/")[1]}`;
        const dir = feedbackScreenshotsDir();
        await mkdir(dir, { recursive: true });
        file = path.join(dir, name);
        await writeFile(file, input.screenshot.data);
        screenshotKey = `local:${name}`;
      }
      const [row] = await tx<{ id: number }[]>`
        INSERT INTO feedback (content, email, page_url, surface_id, screenshot_key, source_hash)
        VALUES (${content}, ${email}, ${pageUrl}, ${surfaceId}, ${screenshotKey}, ${source}) RETURNING id`;
      const id = row!.id;
      submissions.push({ id, at: now, fingerprint });
      await tx`UPDATE feedback_submission_state SET submissions = ${tx.json(submissions)} WHERE source_hash = ${source}`;
      return { id };
    });
    // Rejections are thrown after commit so their counters and temporary bans survive.
    if (result instanceof FeedbackRejected) throw result;
    return { id: result.id };
  } catch (error) {
    if (file) await unlink(file).catch(() => {});
    throw error;
  }
}

/** The canonical path on this site a report was sent from, stripping www/case/preview/trailing-slash; null elsewhere. */
export function sitePath(pageUrl: string | null): string | null {
  const raw = pageUrl?.trim();
  if (!raw) return null;
  if (raw.startsWith("/") ? /^\/[/\\]/.test(raw) : !/^https?:\/\//i.test(raw)) return null;
  const site = URL.parse(config.siteUrl);
  const page = URL.parse(raw, config.siteUrl);
  if (!site || !page || !["http:", "https:"].includes(page.protocol)) return null;
  const host = (u: URL) => u.hostname.toLowerCase().replace(/^www\./, "");
  if (host(page) !== host(site) || page.port !== site.port) return null;
  return page.pathname.toLowerCase().replace(/^\/preview(?=\/|$)/, "").replace(/\/+$/, "") || "/";
}

export function moduleHandlesFeedback(pageUrl: string | null, surfaceId?: string | null): boolean {
  const from = surfaceId ?? sitePath(pageUrl);
  return from !== null && serverModules().some((module) => module.feedbackPages?.includes(from));
}

/** Deterministic pre-model guard declared by the module that handles this report's page, if any. */
export function guardModuleFeedback(fb: { content: string; screenshot_key: string | null; page_url: string | null; surface_id?: string | null }): FeedbackGuardVerdict | null {
  const pagePath = fb.surface_id ?? sitePath(fb.page_url);
  if (pagePath === null) return null;
  for (const module of serverModules()) {
    if (!module.feedbackPages?.includes(pagePath) || !module.feedbackGuard) continue;
    const verdict = module.feedbackGuard({ content: fb.content, hasScreenshot: fb.screenshot_key !== null, pagePath });
    if (verdict) return verdict;
  }
  return null;
}
