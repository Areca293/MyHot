import { normalizeUrl, tweetIdFromUrl } from "../../lib/url.ts";
import { isXVideoUrl } from "../../lib/video-url.ts";
import type { MediaItem } from "../../content/materials.ts";
import { count, object, string } from "./http.ts";
import type { TwitterArticle, TwitterPost } from "./types.ts";

export const TWITTER_HANDLE = /^[a-z0-9_]{1,15}$/i;
export const postId = (value: unknown) => typeof value === "string" && /^\d{1,19}$/.test(value) ? value : undefined;

function mediaAddress(value: unknown): string | undefined {
  const raw = string(value);
  const url = raw && raw.length <= 2048 ? URL.parse(raw) : null;
  return url?.origin === "https://pbs.twimg.com" && !url.username && !url.password && !url.hash
    && /^\/(?:media|amplify_video_thumb|ext_tw_video_thumb|tweet_video_thumb)\/.+/.test(url.pathname) ? url.href : undefined;
}

function videoAddress(value: unknown): string | undefined {
  const url = string(value);
  return url && url.length <= 2048 && isXVideoUrl(url) ? url : undefined;
}

function distinctMedia(items: MediaItem[], limit = 9): MediaItem[] {
  return [...new Map(items.map(item => [item.url, item])).values()].slice(0, limit);
}

function weirMedia(value: unknown): MediaItem[] {
  if (!Array.isArray(value)) return [];
  return distinctMedia(value.flatMap<MediaItem>(item => {
    const raw = object(item);
    if (raw.type === "photo") {
      const url = mediaAddress(raw.url);
      return url ? [{ kind: "image", url }] : [];
    }
    if (raw.type !== "video" && raw.type !== "animated_gif") return [];
    const poster = mediaAddress(raw.previewImageUrl);
    const url = videoAddress(raw.url) ?? poster;
    return url ? [{ kind: "video", url, ...(poster ? { poster } : {}) }] : [];
  }), 60);
}

export function normalizeWeirArticle(value: unknown): TwitterArticle | null {
  const row = object(value);
  const text = string(row.text);
  const title = string(row.title);
  if (!title || !text || !postId(row.id)) return null;
  return {
    title: title.slice(0, 1000), text, markdown: string(row.markdown),
    media: weirMedia([row.coverImage, ...(Array.isArray(row.media) ? row.media : [])]),
  };
}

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
  return { id, handle, url, text, createdAt: new Date(date).toISOString() };
}

export function normalizeWeir(value: unknown): TwitterPost | null {
  const row = object(value);
  const author = object(row.author);
  const post = base({ id: row.id, handle: author.username, text: row.text, url: row.url, date: row.createdAt });
  if (!post) return null;
  const article = object(row.article);
  const articleId = postId(article.id);
  const articleTitle = string(article.title);
  return {
    ...post, name: string(author.name)?.slice(0, 100), authorId: postId(author.id),
    avatar: string(author.profileImageUrl), language: string(row.lang),
    likes: count(row.likeCount), replies: count(row.replyCount), reposts: count(row.retweetCount),
    quotes: count(row.quoteCount), views: count(row.viewCount),
    media: weirMedia(row.media).slice(0, 9),
    ...(articleId && articleTitle ? { article: { id: articleId, title: articleTitle.slice(0, 1000) } } : {}),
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
    media: distinctMedia([
      ...(Array.isArray(row.photos) ? row.photos : []).flatMap<MediaItem>(value => {
        const url = mediaAddress(value);
        return url ? [{ kind: "image", url }] : [];
      }),
      ...(Array.isArray(row.videos) ? row.videos : []).flatMap<MediaItem>(value => {
        const url = videoAddress(value);
        return url ? [{ kind: "video", url }] : [];
      }),
    ]),
    links: addresses([row.external_url]),
    isReply: row.parent_post_details === null ? false : Object.keys(object(row.parent_post_details)).length ? true : undefined,
    isRepost: typeof row.is_repost === "boolean" ? row.is_repost : undefined,
    isQuote: row.quoted_post === null ? false : Object.keys(object(row.quoted_post)).length ? true : undefined,
  };
}
