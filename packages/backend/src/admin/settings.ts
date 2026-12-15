import { adminReads } from "./parallel.ts";
// Operator settings: about-page QR codes (replaced without a release), notification targets
// (switching a group on records enabled_at so older content is never back-filled) and per-service
// request budgets (the circuit breaker paid calls check before sending).
import type { AdminBudget, AdminNotifyTarget, AdminSettings, BeforeJson } from "@aihot/contracts/admin";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import sharp from "sharp";
import { config } from "../config.ts";
import { adminSql as sql } from "../db.ts";
import { sha256 } from "../lib/ids.ts";
import { loadContact, saveContact, type ContactSettings } from "../site/contact.ts";
import { audit } from "../audit.ts";
import { pushEnabled } from "../notify/deliver.ts";

const MAX_QR_BYTES = 2 * 1024 * 1024;

async function storeQr(slot: keyof ContactSettings, image: Buffer): Promise<string> {
  const invalid = (message: string) => Object.assign(new Error(message), { statusCode: 400 });
  if (image.length > MAX_QR_BYTES) throw invalid("QR images must be at most 2 MB.");
  const meta = await sharp(image).metadata().catch(() => null);
  if (!meta || !["png", "jpeg", "webp"].includes(meta.format ?? "")) throw invalid("Use a PNG, JPEG or WebP image.");
  if ((meta.width ?? 0) < 120 || (meta.height ?? 0) < 120) throw invalid("The QR image must be at least 120 by 120 pixels.");
  const ext = meta.format === "jpeg" ? "jpg" : meta.format!;
  const name = `qr-${slot === "wechatQr" ? "wechat" : "feishu"}-${sha256(image).slice(0, 8)}.${ext}`;
  const dir = path.join(config.dataDir, "uploads");
  await mkdir(dir, { recursive: true });
  await writeFile(path.join(dir, name), image);
  return `/contact/${name}`;
}

export async function replaceContactQr(input: { slot: keyof ContactSettings; data: Buffer | null }, actor: string) {
  const { slot } = input;
  const url = input.data === null ? null : await storeQr(slot, input.data);
  return sql.begin(async db => {
    const { before, after } = await saveContact(db, slot, url, actor);
    await audit(actor, "settings.contact_qr", "settings:contact_qr", null, { [slot]: before[slot] }, { [slot]: after[slot] }, { db });
    return after;
  });
}

/** The settings page: contact QR codes, content push targets and paid-service budgets. */
export async function settingsOverview(): Promise<BeforeJson<AdminSettings>> {
  const [contact, targets, budgets] = await adminReads([() => loadContact(sql), listTargets, listBudgets]);
  return { contact, targets, budgets };
}

export async function listTargets(): Promise<BeforeJson<AdminNotifyTarget>[]> {
  return sql<BeforeJson<AdminNotifyTarget>[]>`
    SELECT t.key, t.purpose, t.kind, t.enabled, t.enabled_at, t.config_ref, t.note, t.updated_at,
           (SELECT count(*)::int FROM deliveries d WHERE d.target_key = t.key AND d.created_at > now() - interval '7 days') AS deliveries_7d,
           (SELECT max(d.sent_at) FROM deliveries d WHERE d.target_key = t.key) AS last_sent_at
    FROM notify_targets t ORDER BY t.purpose, t.key`;
}

export async function setTargetEnabled(key: string, enabled: boolean, reason: string, actor: string) {
  if (!reason?.trim()) throw new Error("reason is required");
  const [before] = await sql`SELECT enabled, enabled_at FROM notify_targets WHERE key = ${key}`;
  if (!before) return null;
  const [after] = await sql`
    UPDATE notify_targets SET enabled = ${enabled}, enabled_at = CASE WHEN ${enabled} AND NOT enabled THEN now() ELSE enabled_at END, updated_at = now()
    WHERE key = ${key} RETURNING key, enabled, enabled_at, kind`;
  await audit(actor, enabled ? "notify.enable" : "notify.disable", `notify-target:${key}`, reason, before, after);
  return { ...after, pushEnabledHere: pushEnabled(after.kind) };
}

/** Paid services retired from active collection stay in historical receipts/budgets without exposing live budget knobs. */
const RETIRED_BUDGET_SERVICES = ["dajiala"];

export async function listBudgets(): Promise<BeforeJson<AdminBudget>[]> {
  return sql<BeforeJson<AdminBudget>[]>`
    SELECT b.service, b.per_minute, b.per_hour, b.per_day, b.note, b.updated_at,
           (SELECT count(*)::int FROM receipt_attempts a WHERE a.service = b.service AND a.origin = 'live' AND a.started_at > now() - interval '1 day') AS used_day,
           (SELECT count(*)::int FROM receipt_attempts a WHERE a.service = b.service AND a.origin = 'live' AND a.started_at > now() - interval '1 hour') AS used_hour
    FROM budgets b WHERE b.service <> ALL(${RETIRED_BUDGET_SERVICES}::text[]) ORDER BY b.service`;
}

export async function updateBudget(service: string, input: { perMinute: number; perHour: number; perDay: number; reason: string }, actor: string) {
  if (RETIRED_BUDGET_SERVICES.includes(service)) throw new Error(`retired service budget cannot be modified: ${service}`);
  if (!input.reason?.trim()) throw new Error("reason is required");
  for (const v of [input.perMinute, input.perHour, input.perDay]) if (!Number.isInteger(v) || v < 0) throw new Error("budgets are non-negative integers (0 stops the service)");
  const [before] = await sql`SELECT per_minute, per_hour, per_day FROM budgets WHERE service = ${service}`;
  const [after] = await sql`
    INSERT INTO budgets (service, per_minute, per_hour, per_day, note) VALUES (${service}, ${input.perMinute}, ${input.perHour}, ${input.perDay}, ${input.reason})
    ON CONFLICT (service) DO UPDATE SET per_minute = EXCLUDED.per_minute, per_hour = EXCLUDED.per_hour, per_day = EXCLUDED.per_day, note = EXCLUDED.note, updated_at = now()
    RETURNING service, per_minute, per_hour, per_day`;
  await audit(actor, "budget.update", `budget:${service}`, input.reason, before ?? null, after);
  return after;
}
