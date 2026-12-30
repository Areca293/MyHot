// Publish durable, source-owned events to the shared hub. Its documented idempotency contract makes
// uncertain HTTP results safe to retry with the same ID. Execution/claim/retry state belongs to the hub.
import { createHash } from "node:crypto";
import { config, credential } from "../config.ts";
import { sql } from "../db.ts";
import type { Finding } from "../lib/alerts.ts";

interface Event { id: string; type: string; subject: string; summary: string; detail: string; link: string }
interface Receipt { event: Event; accepted: boolean; queuedAt: string; lastError?: string; hubEvent?: number; unreadableAt?: number; unrouted?: boolean; paused?: boolean }
const hash = (text: string) => createHash("sha256").update(text).digest("hex");
const subject = (key: string) => /^[A-Za-z0-9#._:/@-]{1,100}$/.test(key) ? key : `finding:${hash(key)}`;
const clip = (text: string, n: number) => text.slice(0, n);
/** Where an alert points: the public health check. */
const runsLink = () => new URL("/api/health", config.siteUrl).href;
/** Whether an agent hub is configured to receive alerts and notifications. */
export const agentConfigured = () => !!credential("integrations", "WEBHOOK_HUB_URL") && !!credential("integrations", "WEBHOOK_HUB_KEY");

const ALERT_PIECE_BYTES = 18_000;
const jsonBytes = (text: string) => Buffer.byteLength(JSON.stringify(text)) - 2;

function splitAlertPieces(text: string): string[] {
  const pieces: string[] = [];
  let rest = text;
  while (jsonBytes(rest) > ALERT_PIECE_BYTES) {
    let end = 0;
    let bytes = 0;
    for (const ch of rest) {
      bytes += jsonBytes(ch);
      if (bytes > ALERT_PIECE_BYTES) break;
      end += ch.length;
    }
    const line = rest.lastIndexOf("\n", end - 1);
    if (line > 0) end = line + 1;
    pieces.push(rest.slice(0, end));
    rest = rest.slice(end);
  }
  pieces.push(rest);
  return pieces;
}

/**
 * Sends operational alerts and reports to the configured webhook hub's `/tell` endpoint.
 * Without `WEBHOOK_HUB_URL` + `WEBHOOK_HUB_KEY`, logs the alert locally and returns `"disabled"`.
 */
export async function sendAlert(title: string, lines: string[], privateMessageId?: string): Promise<"sent" | "disabled" | "pending"> {
  const text = `${config.environmentName === "production" ? "" : `【${config.environmentName}】`}${title}\n${lines.join("\n")}`;
  const hub = credential("integrations", "WEBHOOK_HUB_URL");
  const key = credential("integrations", "WEBHOOK_HUB_KEY");
  if (!hub || !key) {
    console.log(JSON.stringify({ level: "warn", msg: "alert (not sent: WEBHOOK_HUB_URL/WEBHOOK_HUB_KEY not configured)", title, lines }));
    return "disabled";
  }
  const pieces = splitAlertPieces(text);
  const id = privateMessageId ?? `alert-${Date.now()}-${hash(pieces.join("")).slice(0, 12)}`;
  for (const [i, piece] of pieces.entries()) {
    try {
      const res = await fetch(new URL("/tell", hub), {
        method: "POST", redirect: "error", headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
        body: JSON.stringify({ key: `${id}-${i}`, text: piece }), signal: AbortSignal.timeout(15_000),
      });
      await res.body?.cancel();
      if (res.status !== 200) throw new Error(`HTTP ${res.status}`);
    } catch (error) {
      console.error(JSON.stringify({ level: "warn", msg: "alert not taken by the hub", taken: i, error: String(error) }));
      return "pending";
    }
  }
  return "sent";
}

/** Whether the hub has the event. Accepts both empty HTTP 200 (alert-bridge) and structured hub receipts. */
async function deliver(key: string, receipt: Receipt): Promise<boolean> {
  // A paused digest must not spill the entire daily list to the owner.
  const taken = (r: Pick<Receipt, "paused" | "unrouted">) =>
    (!r.paused && !r.unrouted) || receipt.event.type === "alert.digest";
  if (receipt.accepted) return taken(receipt);
  if (!agentConfigured()) return false;
  let failure = "网络连接失败或超时";
  try {
    const res = await fetch(credential("integrations", "WEBHOOK_HUB_URL")!, {
      method: "POST", redirect: "error", headers: { authorization: `Bearer ${credential("integrations", "WEBHOOK_HUB_KEY")!}`, "content-type": "application/json" },
      body: JSON.stringify(receipt.event), signal: AbortSignal.timeout(15_000),
    });
    if (res.status === 200) {
      const text = await res.text();
      let ack: Partial<Receipt> = { accepted: true };
      if (text.trim()) {
        try {
          const result = JSON.parse(text) as { event?: unknown; paused?: unknown; routed?: unknown };
          const paused = Array.isArray(result.paused) && result.paused.length > 0;
          const unrouted = !paused && Array.isArray(result.routed) && !result.routed.length;
          const hubEvent = typeof result.event === "number" && Number.isSafeInteger(result.event) && result.event > 0 ? result.event : undefined;
          ack = { accepted: true, ...(hubEvent !== undefined && { hubEvent }), ...(unrouted && { unrouted }), ...(paused && { paused }) };
        } catch {
          // Plain HTTP 200 from lightweight alert bridges stays accepted.
        }
      }
      await sql`UPDATE settings SET value=value || ${sql.json(ack as never)},updated_at=now() WHERE key=${key}`;
      return taken(ack);
    }
    await res.body?.cancel();
    failure = `HTTP ${res.status}`;
  } catch {
    // Timeout may mean accepted: keep the exact persisted ID for the next attempt. Never block owner alerts.
  }
  await sql`UPDATE settings SET value=value || ${sql.json({lastError:failure})},updated_at=now() WHERE key=${key}`;
  return false;
}

/** Transport diagnosis only; execution and claims still belong exclusively to the hub. */
export async function agentTransportFindings(now: number): Promise<Finding[]> {
  const rows = await sql<{value:Receipt}[]>`SELECT value FROM settings WHERE key LIKE 'webhook.event.%' AND value->>'accepted'='false'`;
  const stuck = rows.filter(r => now-Date.parse(r.value.queuedAt) >= 30*60_000);
  return stuck.length ? [{key:'webhook.transport',level:'today',owner:true,title:'AI 自动处理暂时收不到新任务',
    impact:'交给 AI 处理的告警送不到它那里；恢复之前，这些告警直接发给你',heals:'尚未确认恢复',action:'把这条发给 AI，检查网站服务器到自动化中台的连接',
    detail:`${stuck.length} 项未送达；${[...new Set(stuck.map(r=>r.value.lastError ?? '尚未投递'))].join('、')}`}]:[];
}

/** Ends the ID of the event that hands an incident over once more (operations/alerts.ts). */
const AGAIN = ":again";
const TAKEOVER = ":takeover";
type Step = "initial" | "again" | "takeover";

function incidentId(f: Finding, end: string) {
  const identity = f.agentOnly ? f.key : `${f.key}:${f.since!.toISOString()}`;
  return (identity.length + end.length <= 200 ? identity : `alert:${hash(identity)}`) + end;
}

const stepId = (f: Finding, step: Step) => incidentId(f, step === "takeover" ? TAKEOVER : step === "again" ? AGAIN : "");

async function receiptFor(id: string): Promise<Receipt | undefined> {
  const [row] = await sql<{ value: Receipt }[]>`SELECT value FROM settings WHERE key = ${`webhook.event.${hash(id)}`}`;
  return row?.value;
}

/** Transport acceptance and actual routing are different. Only a deliberate pause is a stop. */
export async function agentReceipt(f: Finding, step: Step = "initial") {
  const receipt = await receiptFor(stepId(f, step));
  if (receipt?.paused) return "managed";
  if (receipt?.unrouted) return "unrouted";
  if (receipt?.accepted) return "accepted";
  if (/^HTTP (401|403)$/.test(receipt?.lastError ?? "")) return "refused";
  return "pending";
}

/** Prior incidents with timestamps and receipt ids, excluding second attempts and takeovers. */
export async function handoffs(key: string, since: Date) {
  const rows = await sql<{at:string; hub:string|null}[]>`SELECT value->>'queuedAt' AS at, value->>'hubEvent' AS hub
    FROM settings WHERE key LIKE 'webhook.event.%'
    AND value->'event'->>'subject'=${subject(key)} AND value->'event'->>'type' IN ('alert.now','alert.today')
    AND value->'event'->>'id' NOT LIKE ${`%${AGAIN}`} AND value->'event'->>'id' NOT LIKE ${`%${TAKEOVER}`}
    AND (value->>'queuedAt')::timestamptz>=${since} ORDER BY at DESC`;
  return rows;
}

async function publish(event: Event, now = Date.now()): Promise<boolean> {
  if (!agentConfigured()) return false;
  const key = `webhook.event.${hash(event.id)}`;
  await sql`INSERT INTO settings(key,value,updated_by) VALUES(${key},${sql.json({event:{...event},accepted:false,queuedAt:new Date(now).toISOString()})},'alerts') ON CONFLICT(key) DO NOTHING`;
  const [row] = await sql<{value:Receipt}[]>`SELECT value FROM settings WHERE key=${key}`;
  return deliver(key, row!.value);
}

/** Retry only pending transport receipts, never re-dispatch an accepted event. */
export async function flushAgentEvents(): Promise<void> {
  if (!agentConfigured()) return;
  const rows = await sql<{key:string;value:Receipt}[]>`SELECT key,value FROM settings WHERE key LIKE 'webhook.event.%' AND value->>'accepted'='false' ORDER BY updated_at LIMIT 20`;
  for (const row of rows) if (!await deliver(row.key, row.value)) break;
}

/** A recurrence analysis replaces the ordinary wake, keeping its id. A takeover is a fresh
 * investigation after both earlier rounds ended; it never counts as another incident. */
export async function wakeAgent(f: Finding, now = Date.now(), again?: string, takeover = false): Promise<boolean> {
  const end = takeover ? TAKEOVER : again ? AGAIN : "";
  const prefix = takeover ? "独立接续：" : again ? "再派一次：" : "";
  return publish({
    id: incidentId(f, end),
    type: f.agentOnly ? f.agentType : f.level === "today" ? "alert.today" : "alert.now",
    subject: subject(f.key), summary: clip(prefix + f.title,200),
    detail: clip([again,f.impact,f.detail].filter(Boolean).join("\n"),4000),
    link: runsLink(),
  }, now);
}

/** Called after the daily follow-up message was generated. No model or separate scheduler here. */
/** Whether the hub took the day's list. */
export async function wakeDigest(date: string, count: number): Promise<boolean> {
  return publish({id:`digest:${date}`,type:"alert.digest",subject:`digest:${date}`,summary:`系统日报 ${date}`,detail:`${count} 项待跟进`,link:runsLink()});
}

/** Deletes hub-accepted agent event receipts queued before `before` (daily retention). */
export async function pruneAcceptedAgentEvents(before: Date): Promise<number> {
  const deleted = await sql`DELETE FROM settings WHERE key LIKE 'webhook.event.%' AND value->>'accepted' = 'true'
    AND (value->>'queuedAt')::timestamptz < ${before}`;
  return deleted.count;
}
