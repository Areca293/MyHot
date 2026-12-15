// About-page contact codes: replaceable from the admin without code changes (file names carry a content
// hash), or shipped with the site (site/brand/contact/qr-wechat…). The page shows a
// code only when set. The maker block can show the avatar of an X account the site follows as a source
// (ABOUT.maker).
import { existsSync, readdirSync } from "node:fs";
import path from "node:path";
import { ABOUT } from "@aihot/site";
import { REPO_ROOT } from "../config.ts";
import { sql, type Db } from "../db.ts";
import { proxiedImage } from "../media/imgproxy.ts";

export interface ContactSettings {
  wechatQr: string | null;
}

const PACK_CODES = path.join(REPO_ROOT, "site/brand/contact");

/** The pack's code for a slot, served under /contact/; none when the pack ships no such file. */
function packCode(slot: "wechat"): string | null {
  const file = existsSync(PACK_CODES) ? readdirSync(PACK_CODES).sort().find((f) => f.startsWith(`qr-${slot}`) && /^[\w.-]+\.(png|jpe?g|webp)$/.test(f)) : undefined;
  return file ? `/contact/${file}` : null;
}

const DEFAULTS: ContactSettings = { wechatQr: packCode("wechat") };

export async function loadContact(db: Db = sql): Promise<ContactSettings> {
  const [row] = await db<{ value: Partial<ContactSettings> }[]>`SELECT value FROM settings WHERE key = 'contact_qr'`;
  return { wechatQr: row?.value?.wechatQr !== undefined ? row.value.wechatQr : DEFAULTS.wechatQr };
}

/** Update one QR slot while the caller records the change in the same transaction. */
export async function saveContact(db: Db, slot: keyof ContactSettings, value: string | null, actor: string) {
  await db`INSERT INTO settings (key, value, updated_by) VALUES ('contact_qr', '{}'::jsonb, ${actor})
    ON CONFLICT (key) DO NOTHING`;
  const [row] = await db<{ value: Partial<ContactSettings> }[]>`SELECT value FROM settings WHERE key = 'contact_qr' FOR UPDATE`;
  const before: ContactSettings = { wechatQr: row?.value?.wechatQr !== undefined ? row.value.wechatQr : DEFAULTS.wechatQr };
  const after: ContactSettings = { ...before, [slot]: value };
  await db`UPDATE settings SET value = ${db.json({ ...after })}, updated_by = ${actor}, updated_at = now() WHERE key = 'contact_qr'`;
  return { before, after };
}

/** The maker's avatar at 400px through the image proxy, or null without a maker source or icon. */
export async function loadMakerAvatar(): Promise<string | null> {
  const sourceId = ABOUT.maker?.avatarSourceId;
  if (!sourceId) return null;
  const [row] = await sql<{ icon_url: string | null }[]>`SELECT icon_url FROM sources WHERE id = ${sourceId}`;
  const icon = row?.icon_url?.replace(/_(normal|bigger|mini)(\.\w+)$/, "_400x400$2") ?? null;
  return proxiedImage(icon, "thumb");
}
