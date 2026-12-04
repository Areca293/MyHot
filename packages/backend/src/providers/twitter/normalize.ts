import { normalizeUrl, tweetIdFromUrl } from "../../lib/url.ts";
import { count, object, string } from "./http.ts";
import type { TwitterPost } from "./types.ts";

export const TWITTER_HANDLE = /^[a-z0-9_]{1,15}$/i;
export const postId = (value: unknown) => typeof value === "string" && /^\d{1,19}$/.test(value) ? value : undefined;

export function postAddress(value: unknown): string | undefined {
  const url = string(value);
  const match = url && /^https?:\/\/(?:www\.|mobile\.)?(?:x|twitter)\.com\/([a-z0-9_]{1,15}|i\/web)\/status\/(\d{1,19})(?:[/?#]|$)/i.exec(url);
  return match ? `https://x.com/${match[1]}/status/${match[2]}` : undefined;
}

function addresses(values: unknown): string[] {
  return Array.isArray(values) ? [...new Set(values.flatMap(value => {
    const url = string(value);
    const normalized = url && url.length <= 2048 ? normalizeUrl(url) : null;
    return normalized ? [normalized] : [];
  }))].slice(0, 12) : [];
}

function base(raw: { id: unknown; handle: unknown; text: unknown; url: unknown; date: unknown }) {
  const id = postId(raw.id);
  const handle = string(raw.handle);
  const url = postAddress(raw.url);
  const text = string(raw.text);
  const date = string(raw.date);
  if (!id || !handle || !TWITTER_HANDLE.test(handle) || !url || tweetIdFromUrl(url) !== id || !text
    || !date || !/(?:Z|[+-]\d\d:\d\d)$/i.test(date) || !Number.isFinite(Date.parse(date))) return null;
  const pathHandle = url.split("/")[3];
  if (pathHandle !== "i" && pathHandle?.toLowerCase() !== handle.toLowerCase()) return null;
  return { id, handle, url, text: text.slice(0, 12_000), createdAt: new Date(date).toISOString() };
}

export function normalizeWeir(value: unknown): TwitterPost | null {
  const row = object(value);
  const author = object(row.author);
  const post = base({ id: row.id, handle: author.username, text: row.text, url: row.url, date: row.createdAt });
  if (!post) return null;
  return {
    ...post, name: string(author.name)?.slice(0, 100), authorId: postId(author.id),
    avatar: string(author.profileImageUrl), language: string(row.lang),
    likes: count(row.likeCount), replies: count(row.replyCount), reposts: count(row.retweetCount),
    quotes: count(row.quoteCount), views: count(row.viewCount),
    media: addresses(Array.isArray(row.media) ? row.media.flatMap(value => object(value).type === "photo" ? [object(value).url] : []) : []),
    links: addresses(object(row.entities).urls),
    isReply: row.inReplyToId === null ? false : postId(row.inReplyToId) ? true : undefined,
    isRepost: row.retweetedPost === null ? false : postId(object(row.retweetedPost).id) ? true : undefined,
    isQuote: row.quotedPost === null ? false : postId(object(row.quotedPost).id) ? true : undefined,
  };
}

export function normalizeBright(value: unknown): TwitterPost | null {
  const row = object(value);
  const post = base({ id: row.id, handle: row.user_posted, text: row.description, url: row.url, date: row.date_posted });
  if (!post) return null;
  return {
    ...post, name: string(row.name)?.slice(0, 100), authorId: postId(row.user_id), avatar: string(row.profile_image_link),
    likes: count(row.likes), replies: count(row.replies), reposts: count(row.reposts), quotes: count(row.quotes), views: count(row.views),
    media: addresses(row.photos), links: addresses([row.external_url]),
    isReply: row.parent_post_details === null ? false : Object.keys(object(row.parent_post_details)).length ? true : undefined,
    isRepost: typeof row.is_repost === "boolean" ? row.is_repost : undefined,
    isQuote: row.quoted_post === null ? false : Object.keys(object(row.quoted_post)).length ? true : undefined,
  };
}
