import { ProviderRejectedError } from "../receipts.ts";
import type { MediaItem } from "../../content/materials.ts";

export const TWITTER_PROVIDERS = ["weir", "brightdata"] as const;
export type TwitterProviderName = (typeof TWITTER_PROVIDERS)[number];
export type TwitterFailure = "authentication" | "permission" | "configuration" | "billing-protection-required" | "rate-limit" | "quota" | "server" | "timeout" | "invalid-response" | "unknown";

export class TwitterRejected extends ProviderRejectedError {
  readonly kind: TwitterFailure;
  readonly retryAt?: number;
  constructor(kind: TwitterFailure, status: number, retryAt?: number) {
    super(`Twitter provider: ${kind} (HTTP ${status})`, status, kind === "server" || kind === "rate-limit");
    this.kind = kind;
    this.retryAt = retryAt;
  }
}

export class TwitterError extends Error {
  readonly kind: TwitterFailure;
  readonly retryAt?: number;
  constructor(kind: TwitterFailure, retryAt?: number) {
    super(`Twitter provider: ${kind}`);
    this.kind = kind;
    this.retryAt = retryAt;
  }
}

export interface TwitterPost {
  id: string;
  handle: string;
  authorId?: string;
  name?: string;
  avatar?: string;
  text: string;
  url: string;
  createdAt: string;
  language?: string;
  likes?: number;
  replies?: number;
  reposts?: number;
  quotes?: number;
  views?: number;
  media: MediaItem[];
  article?: { id: string; title: string };
  articleBody?: TwitterArticle;
  links: string[];
  isReply?: boolean;
  isRepost?: boolean;
  isQuote?: boolean;
}

export interface TwitterArticle {
  title: string;
  text: string;
  markdown?: string;
  media: MediaItem[];
}

export interface TwitterUsage {
  free: number;
  remaining: number;
  spendable: number;
  reserved: number;
  resetsAt: string;
  syncedAt: string;
}

export interface TwitterPage {
  posts: TwitterPost[];
  urls: string[];
  returned: number;
  rejected: number;
  units: number;
  next?: string;
  paginationError?: boolean;
}

export interface TwitterSearch {
  handles: string[];
  query?: string;
  language?: string;
  since: string;
  until: string;
  sinceId?: string;
  limit: number;
  cursor?: string;
}

interface Provider {
  usage(): Promise<TwitterUsage>;
}

export interface SearchProvider extends Provider {
  name: "weir";
  search(input: TwitterSearch): Promise<TwitterPage>;
  readPost(id: string): Promise<TwitterPage>;
}

export interface SnapshotProvider extends Provider {
  name: "brightdata";
  submit(input: { handles: string[]; limit: number } | { urls: string[] }): Promise<string>;
  poll(snapshot: string): Promise<"pending" | "ready" | "failed">;
  download(snapshot: string, limit: number): Promise<TwitterPage | null>;
}

export type TwitterProvider = SearchProvider | SnapshotProvider;
