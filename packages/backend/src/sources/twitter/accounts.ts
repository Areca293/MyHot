import { z } from "zod";
import { TWITTER_HANDLE } from "../../providers/twitter/normalize.ts";
import { xHandle } from "../account.ts";
import type { SourceRow } from "../types.ts";

const twitterSourceSchema = z.object({
  priority: z.number().int().min(1).max(3).default(2),
  language: z.string().regex(/^[a-z]{2,8}(-[a-z0-9]{1,8})?$/i).optional(),
  intervalMinutes: z.number().int().min(15).max(1440).optional(),
  startAfter: z.iso.datetime().optional(),
  includeTerms: z.array(z.string().trim().min(2).max(80)).max(30).optional(),
  keywords: z.string().trim().min(1).max(200).optional(),
}).strict();

export function twitterAccount(config: SourceRow["config"]) {
  const parsed = twitterSourceSchema.safeParse(config.twitter);
  if (!parsed.success) return null;
  const handle = /^from:([A-Za-z0-9_]{1,15})(?: -filter:replies)?$/i.test(String(config.query ?? "")) ? xHandle(config) : null;
  if (!handle && (config.query || !parsed.data.keywords)) return null;
  if (handle && !TWITTER_HANDLE.test(handle)) return null;
  return { ...parsed.data, handle };
}
