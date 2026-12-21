import { adminReads } from "./parallel.ts";
// Operator settings: about-page QR code (replaced without a release) and per-service
// request budgets (the circuit breaker paid calls check before sending).
import type { AdminBudget, AdminSettings, BeforeJson } from "@aihot/contracts/admin";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import sharp from "sharp";
import { config } from "../config.ts";
import { adminSql as sql } from "../db.ts";
import { sha256 } from "../lib/ids.ts";
import { loadContact, saveContact, type ContactSettings } from "../site/contact.ts";
import { audit } from "../audit.ts";
import { envProviderBudgets, syncEnvBudgets } from "../providers/budgets.ts";

const MAX_QR_BYTES = 2 * 1024 * 1024;

async function storeQr(_slot: keyof ContactSettings, image: Buffer): Promise<string> {
  const invalid = (message: string) => Object.assign(new Error(message), { statusCode: 400 });
  if (image.length > MAX_QR_BYTES) throw invalid("QR images must be at most 2 MB.");
  const meta = await sharp(image).metadata().catch(() => null);
  if (!meta || !["png", "jpeg", "webp"].includes(meta.format ?? "")) throw invalid("Use a PNG, JPEG or WebP image.");
  if ((meta.width ?? 0) < 120 || (meta.height ?? 0) < 120) throw invalid("The QR image must be at least 120 by 120 pixels.");
  const ext = meta.format === "jpeg" ? "jpg" : meta.format!;
  const name = `qr-wechat-${sha256(image).slice(0, 8)}.${ext}`;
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

/** The settings page: contact QR code and paid-service budgets. */
export async function settingsOverview(): Promise<BeforeJson<AdminSettings>> {
  const [contact, budgets] = await adminReads([() => loadContact(sql), listBudgets]);
  return { contact, budgets };
}

/** Paid services retired from active collection stay in historical receipts/budgets without exposing live budget knobs. */
const RETIRED_BUDGET_SERVICES = ["dajiala"];

export async function listBudgets(): Promise<BeforeJson<AdminBudget>[]> {
  const configured = await syncEnvBudgets(sql);
  const activeServices = configured.map((b) => b.service);
  const rows = await sql<BeforeJson<AdminBudget>[]>`
    SELECT b.service, b.per_minute, b.per_hour, b.per_day, b.note, b.updated_at,
           (SELECT count(*)::int FROM receipt_attempts a
            WHERE a.service = b.service AND a.origin = 'live' AND a.started_at > clock_timestamp() - interval '1 minute'
              AND (a.error IS NULL OR a.error NOT LIKE 'connect failed:%')
              AND NOT coalesce(a.service = 'openrouter' AND a.status = 'failed' AND a.usage#>>'{openrouter,status}' = 'rejected' AND a.error LIKE 'openrouter HTTP 400:%', false)
              AND NOT coalesce(a.service = 'gemini' AND a.status = 'failed' AND a.error LIKE 'gemini HTTP 503:%', false)
              AND NOT coalesce(a.usage ? 'cloudflare_unsent', false)
              AND a.usage->>'fortytwo_state' IS DISTINCT FROM 'unsent'
              AND a.usage#>>'{openrouter_paid,status}' IS DISTINCT FROM 'unsent') AS used_minute,
           (SELECT count(*)::int FROM receipt_attempts a
            WHERE a.service = b.service AND a.origin = 'live' AND a.started_at > clock_timestamp() - interval '1 hour'
              AND (a.error IS NULL OR a.error NOT LIKE 'connect failed:%')
              AND NOT coalesce(a.service = 'openrouter' AND a.status = 'failed' AND a.usage#>>'{openrouter,status}' = 'rejected' AND a.error LIKE 'openrouter HTTP 400:%', false)
              AND NOT coalesce(a.service = 'gemini' AND a.status = 'failed' AND a.error LIKE 'gemini HTTP 503:%', false)
              AND NOT coalesce(a.usage ? 'cloudflare_unsent', false)
              AND a.usage->>'fortytwo_state' IS DISTINCT FROM 'unsent'
              AND a.usage#>>'{openrouter_paid,status}' IS DISTINCT FROM 'unsent') AS used_hour,
           (SELECT count(*)::int FROM receipt_attempts a
            WHERE a.service = b.service AND a.origin = 'live'
              AND a.started_at >= CASE
                WHEN b.service = 'gemini' THEN date_trunc('day', clock_timestamp() AT TIME ZONE 'America/Los_Angeles') AT TIME ZONE 'America/Los_Angeles'
                WHEN b.service IN ('openrouter', 'openrouter_paid', 'cloudflare') THEN date_trunc('day', clock_timestamp() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC'
                ELSE clock_timestamp() - interval '1 day'
              END
              AND (a.error IS NULL OR a.error NOT LIKE 'connect failed:%')
              AND NOT coalesce(a.service = 'openrouter' AND a.status = 'failed' AND a.usage#>>'{openrouter,status}' = 'rejected' AND a.error LIKE 'openrouter HTTP 400:%', false)
              AND NOT coalesce(a.service = 'gemini' AND a.status = 'failed' AND a.error LIKE 'gemini HTTP 503:%', false)
              AND NOT coalesce(a.usage ? 'cloudflare_unsent', false)
              AND a.usage->>'fortytwo_state' IS DISTINCT FROM 'unsent'
              AND a.usage#>>'{openrouter_paid,status}' IS DISTINCT FROM 'unsent') AS used_day
    FROM budgets b
    WHERE b.service <> ALL(${RETIRED_BUDGET_SERVICES}::text[])
      AND (${activeServices.length === 0} OR b.service = ANY(${activeServices}::text[]))
    ORDER BY b.service`;
  if (!activeServices.length) return rows;
  const order = new Map(activeServices.map((service, index) => [service, index]));
  return rows.sort((a, b) => (order.get(a.service) ?? 999) - (order.get(b.service) ?? 999));
}

export async function syncBudgetsFromEnv(actor: string) {
  const targets = envProviderBudgets();
  const before = targets.length
    ? await sql`SELECT service, per_minute, per_hour, per_day FROM budgets WHERE service = ANY(${targets.map((t) => t.service)}::text[])`
    : [];
  await syncEnvBudgets(sql, { force: true });
  await audit(actor, "budget.sync_env", "budget:env", "Synced paid request limits from .env", before, targets);
  return { synced: targets.length, budgets: await listBudgets() };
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
