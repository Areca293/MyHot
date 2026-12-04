import { collectionEnabled } from "../../config.ts";
import { credential } from "../../config.ts";
import { TWITTER_PROVIDERS, type TwitterProviderName } from "./types.ts";

function integer(name: string, fallback: number, min: number, max: number): number {
  const value = Number(process.env[name] ?? fallback);
  return Number.isSafeInteger(value) && value >= min && value <= max ? value : fallback;
}

export function twitterEnabled(): boolean {
  return collectionEnabled() && process.env.TWITTER_SOURCE_ENABLED === "true" && process.env.TWITTER_ALLOW_PAID_USAGE !== "true";
}

export function twitterConfig() {
  const requested = (process.env.TWITTER_PROVIDER_PRIORITY ?? "weir,brightdata").split(",").map(value => value.trim());
  const priority = [...new Set(requested.filter((value): value is TwitterProviderName => TWITTER_PROVIDERS.some(name => name === value)))];
  return {
    priority,
    interval: integer("TWITTER_FETCH_INTERVAL_MINUTES", 60, 15, 1440),
    language: /^[a-z]{2,8}(-[a-z0-9]{1,8})?$/i.test(process.env.TWITTER_LANGUAGE ?? "") ? process.env.TWITTER_LANGUAGE! : "en",
    target: integer("TWITTER_DAILY_NEW_POST_TARGET", 100, 1, 1000),
    windowHours: integer("TWITTER_LOOKBACK_HOURS", 24, 1, 48),
    pageSize: integer("TWITTER_PAGE_SIZE", 10, 1, 20),
    batchSize: integer("TWITTER_BATCH_SIZE", 8, 1, 10),
    brightPerAccount: integer("BRIGHTDATA_TWITTER_MAX_POSTS_PER_ACCOUNT", 3, 1, 10),
    retries: integer("TWITTER_PROVIDER_MAX_RETRIES", 2, 0, 3),
    threshold: integer("TWITTER_PROVIDER_FAILURE_THRESHOLD", 3, 1, 10),
    cooldown: integer("TWITTER_PROVIDER_COOLDOWN_SECONDS", 900, 60, 86400),
    reserve: integer("TWITTER_QUOTA_RESERVE_PERCENT", 10, 0, 99),
  };
}

export function providerConfig(name: TwitterProviderName) {
  const weir = name === "weir";
  const prefix = weir ? "WEIR" : "BRIGHTDATA";
  const unit = weir ? "CREDIT" : "RECORD";
  const key = credential("collectors", `${prefix}_API_KEY`)?.trim();
  const billingKey = weir ? key : credential("collectors", "BRIGHTDATA_BILLING_API_KEY")?.trim() || key;
  const dataset = process.env.BRIGHTDATA_TWITTER_DATASET_ID?.trim();
  let base: string | null = null;
  try {
    const url = new URL(process.env[`${prefix}_API_BASE_URL`] ?? (weir ? "https://api.weirapp.io/v1" : "https://api.brightdata.com"));
    const official = weir ? "https://api.weirapp.io/v1" : "https://api.brightdata.com";
    const address = url.href.replace(/\/$/, "");
    const loopback = process.env.NODE_TEST_CONTEXT && url.protocol === "http:" && url.hostname === "127.0.0.1";
    if (!url.username && !url.password && (address === official || loopback)) base = address;
  } catch {
    // Invalid credentials or endpoints disable this route without affecting startup.
  }
  const enabled = process.env[`${prefix}_ENABLED`] === undefined || process.env[`${prefix}_ENABLED`] === "true";
  const dataAllowed = process.env[`${prefix}_TWITTER_DATA_ALLOWED`] === "true";
  const modelAllowed = process.env[`${prefix}_TWITTER_MODEL_ALLOWED`] === "true";
  const reason = !enabled ? "disabled" : !key ? "missing-key" : !base ? "invalid-base-url"
    : !dataAllowed ? "data-permission-required"
    : !weir && dataset !== "gd_lwxkxvnf1cynvib9co" ? "verified-posts-dataset-required"
    : !weir && process.env.BRIGHTDATA_FREE_ONLY_CONFIRMED !== "true" ? "billing-protection-required" : null;
  return { name, base, key, billingKey, dataset, reason, modelAllowed,
    timeout: integer(`${prefix}_TIMEOUT_SECONDS`, 60, 1, 120) * 1000,
    monthly: integer(`${prefix}_MONTHLY_${unit}_LIMIT`, 4500, 0, 5000),
    daily: integer(`${prefix}_DAILY_${unit}_LIMIT`, 140, 0, 5000),
  };
}
