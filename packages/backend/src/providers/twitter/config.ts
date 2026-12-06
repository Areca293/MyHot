import { collectionEnabled, config, credential } from "../../config.ts";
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
  const names = weir
    ? { enabled: "WEIR_ENABLED", key: "WEIR_API_KEY", base: "WEIR_API_BASE_URL", data: "WEIR_TWITTER_DATA_ALLOWED", model: "WEIR_TWITTER_MODEL_ALLOWED",
      timeout: "WEIR_TIMEOUT_SECONDS", monthly: "WEIR_MONTHLY_CREDIT_LIMIT", daily: "WEIR_DAILY_CREDIT_LIMIT" }
    : { enabled: "BRIGHTDATA_ENABLED", key: "BRIGHTDATA_API_KEY", base: "BRIGHTDATA_API_BASE_URL", data: "BRIGHTDATA_TWITTER_DATA_ALLOWED", model: "BRIGHTDATA_TWITTER_MODEL_ALLOWED",
      timeout: "BRIGHTDATA_TIMEOUT_SECONDS", monthly: "BRIGHTDATA_MONTHLY_RECORD_LIMIT", daily: "BRIGHTDATA_DAILY_RECORD_LIMIT" };
  const key = credential("collectors", names.key)?.trim();
  const billingKey = weir ? key : credential("collectors", "BRIGHTDATA_BILLING_API_KEY")?.trim() || key;
  const dataset = process.env.BRIGHTDATA_TWITTER_DATASET_ID?.trim();
  let base: string | null = null;
  try {
    const url = new URL(process.env[names.base] ?? (weir ? "https://api.weirapp.io/v1" : "https://api.brightdata.com"));
    const official = weir ? "https://api.weirapp.io/v1" : "https://api.brightdata.com";
    const address = url.href.replace(/\/$/, "");
    const testDatabase = /_(?:test|ci)$/.test(new URL(config.databaseUrl).pathname);
    const loopback = testDatabase && url.protocol === "http:" && url.hostname === "127.0.0.1";
    if (!url.username && !url.password && (address === official || loopback)) base = address;
  } catch {
    // Invalid credentials or endpoints disable this route without affecting startup.
  }
  const enabled = process.env[names.enabled] === undefined || process.env[names.enabled] === "true";
  const dataAllowed = process.env[names.data] === "true";
  const modelAllowed = process.env[names.model] === "true";
  const confirmedHardLimit = !weir && process.env.BRIGHTDATA_FREE_ONLY_CONFIRMED === "true";
  // A single key ties the free balance and payment checks to the account that will run the scraper.
  const verifyUnfunded = !weir && !confirmedHardLimit && !!key && key === billingKey;
  const issues = [!enabled && "disabled", !key && "missing-key", !base && "invalid-base-url",
    !dataAllowed && "data-permission-required", !weir && dataset !== "gd_lwxkxvnf1cynvib9co" && "verified-posts-dataset-required",
    !weir && !confirmedHardLimit && !verifyUnfunded && "billing-protection-required"]
    .filter((issue): issue is string => typeof issue === "string");
  const cap = (key: string, value: number) => process.env[key] === undefined ? value : integer(key, 0, 0, 5000);
  return { name, base, key, billingKey, dataset, reason: issues.at(0) ?? null, issues, modelAllowed, enabled, verifyUnfunded,
    timeout: integer(names.timeout, 60, 1, 120) * 1000,
    monthly: cap(names.monthly, 4500),
    daily: cap(names.daily, 140),
  };
}
