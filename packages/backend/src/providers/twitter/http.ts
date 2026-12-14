import { providerTransport } from "../transport.ts";
import { TwitterError, TwitterRejected, type TwitterFailure } from "./types.ts";
import type { providerConfig } from "./config.ts";

export type ProviderConfig = ReturnType<typeof providerConfig>;
export const object = (value: unknown): Record<string, unknown> =>
  value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
export const string = (value: unknown): string | undefined =>
  typeof value === "string" && value.trim() ? value.trim().replaceAll("\0", "") : undefined;
export const count = (value: unknown): number | undefined => {
  const number = typeof value === "string" && /^\d+$/.test(value) ? Number(value) : value;
  return typeof number === "number" && Number.isSafeInteger(number) && number >= 0 ? number : undefined;
};

export function nextUtcMonth(now = new Date()): string {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1)).toISOString();
}

function retryTime(value: string | null): number | undefined {
  if (!value) return undefined;
  const time = /^\d+$/.test(value) ? Date.now() + Number(value) * 1000 : Date.parse(value);
  return Number.isFinite(time) ? Math.min(time, 8.64e15) : undefined;
}

export async function request(cfg: ProviderConfig, path: string, input?: unknown, billing = false) {
  const key = billing ? cfg.billingKey : cfg.key;
  if (!cfg.base || !key || cfg.reason) throw new TwitterError("configuration");
  const signal = AbortSignal.timeout(cfg.timeout);
  try {
    const response = await fetch(cfg.base + path, {
      ...providerTransport,
      method: input === undefined ? "GET" : "POST", redirect: "error", signal,
      headers: { authorization: `Bearer ${key}`, accept: "application/json", ...(input === undefined ? {} : { "content-type": "application/json" }) },
      body: input === undefined ? undefined : JSON.stringify(input),
    });
    if (!response.ok) {
      await response.body?.cancel();
      const status = response.status;
      const kinds: Record<number, TwitterFailure> = {
        401: "authentication", 402: "quota", 403: "permission", 408: "timeout", 429: "rate-limit", 504: "timeout",
      };
      const kind = kinds[status] ?? (status >= 500 ? "server" : "configuration");
      const retryAt = retryTime(response.headers.get("retry-after"));
      // A Bright Data trigger can have been accepted before a gateway/service returned an error.
      if (cfg.name === "brightdata" && input !== undefined && (status >= 500 || status === 408)) throw new TwitterError(kind, retryAt);
      throw new TwitterRejected(kind, status, retryAt);
    }
    const reader = response.body?.getReader();
    if (!reader) throw new TwitterError("invalid-response");
    const chunks: Uint8Array[] = [];
    let size = 0;
    for (;;) {
      const part = await reader.read();
      if (part.done) break;
      size += part.value.length;
      if (size > 4 * 1024 * 1024) {
        await reader.cancel();
        throw new TwitterError("invalid-response");
      }
      chunks.push(part.value);
    }
    try {
      return { json: JSON.parse(Buffer.concat(chunks).toString("utf8")) as unknown, headers: response.headers, status: response.status };
    } catch {
      throw new TwitterError("invalid-response");
    }
  } catch (error) {
    if (error instanceof TwitterError || error instanceof TwitterRejected) throw error;
    throw new TwitterError(signal.aborted ? "timeout" : "unknown");
  }
}
