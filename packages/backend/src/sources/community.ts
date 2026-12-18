// Free, unauthenticated public discussion APIs for multi-user tech communities
// (Lobsters, Lemmy tech instances, V2EX). Zero LLM cost; each verified author counts once per story.
import { z } from "zod";
import { guardedFetch, requireOk } from "../lib/http-fetch.ts";

export const LOBSTERS_ADAPTER = "lobsters";
export const LEMMY_ADAPTER = "lemmy";
export const V2EX_ADAPTER = "v2ex";

export type CommunityPlatform = typeof LOBSTERS_ADAPTER | typeof LEMMY_ADAPTER | typeof V2EX_ADAPTER;

export const COMMUNITY_ADAPTERS: ReadonlySet<string> = new Set([
  LOBSTERS_ADAPTER,
  LEMMY_ADAPTER,
  V2EX_ADAPTER,
]);

export function isCommunityAdapter(adapter: unknown): adapter is CommunityPlatform {
  return typeof adapter === "string" && COMMUNITY_ADAPTERS.has(adapter);
}

export interface CommunityComment {
  id: string;
  author: string;
  createdAt: Date;
  url: string;
}

export interface CommunityThread {
  platform: CommunityPlatform;
  threadId: string;
  title: string;
  url: string | null;
  discussionUrl: string;
  author: string;
  createdAt: Date;
  score: number;
  commentCount: number;
  readComments: (limit: number) => Promise<CommunityComment[]>;
}

const ACCOUNT_RE = /^[A-Za-z0-9_.\-@]{1,80}$/;

function validAuthor(name: string | null | undefined): string | null {
  const trimmed = name?.trim() ?? "";
  return ACCOUNT_RE.test(trimmed) ? trimmed : null;
}

async function fetchJson(url: string, label: string, maxBytes = 1_500_000): Promise<unknown> {
  const res = requireOk(
    await guardedFetch(url, {
      timeoutMs: 10_000,
      maxBytes,
      maxRedirects: 2,
      headers: { accept: "application/json" },
    }),
    label,
  );
  return JSON.parse(res.text());
}

// ── Lobsters (https://lobste.rs) ────────────────────────────────────────────────────────

const LobstersStory = z.object({
  short_id: z.string().min(1),
  created_at: z.string(),
  title: z.string().min(1),
  url: z.string().optional().default(""),
  comments_url: z.string().optional(),
  short_id_url: z.string().optional(),
  score: z.number().int().optional().default(0),
  comment_count: z.number().int().optional().default(0),
  submitter_user: z.string().optional(),
});

const LobstersComment = z.object({
  short_id: z.string().min(1),
  created_at: z.string(),
  commenting_user: z.string().optional(),
  is_deleted: z.boolean().optional(),
  is_moderated: z.boolean().optional(),
});

const LobstersDetail = z.object({
  comments: z.array(LobstersComment).default([]),
});

async function readLobstersThreads(): Promise<CommunityThread[]> {
  const lists = await Promise.all(
    ["hottest", "newest"].map(async (kind) => {
      try {
        const raw = await fetchJson(`https://lobste.rs/${kind}.json`, `Lobsters ${kind}`);
        return z.array(LobstersStory).parse(raw);
      } catch {
        return [];
      }
    }),
  );
  const byId = new Map<string, z.infer<typeof LobstersStory>>();
  for (const item of lists.flat()) if (!byId.has(item.short_id)) byId.set(item.short_id, item);

  const out: CommunityThread[] = [];
  for (const item of byId.values()) {
    const author = validAuthor(item.submitter_user);
    const createdAt = new Date(item.created_at);
    if (!author || !Number.isFinite(createdAt.getTime())) continue;
    const discussionUrl = item.comments_url || item.short_id_url || `https://lobste.rs/s/${item.short_id}`;
    out.push({
      platform: LOBSTERS_ADAPTER,
      threadId: item.short_id,
      title: item.title,
      url: item.url && /^https?:\/\//i.test(item.url) ? item.url : null,
      discussionUrl,
      author,
      createdAt,
      score: item.score,
      commentCount: item.comment_count,
      readComments: async (limit) => {
        if (item.comment_count <= 0 || limit <= 0) return [];
        const raw = await fetchJson(`https://lobste.rs/s/${encodeURIComponent(item.short_id)}.json`, `Lobsters thread ${item.short_id}`);
        const parsed = LobstersDetail.parse(raw);
        const comments: CommunityComment[] = [];
        for (const c of parsed.comments) {
          if (comments.length >= limit) break;
          if (c.is_deleted || c.is_moderated) continue;
          const user = validAuthor(c.commenting_user);
          const at = new Date(c.created_at);
          if (!user || !Number.isFinite(at.getTime())) continue;
          comments.push({
            id: c.short_id,
            author: user,
            createdAt: at,
            url: `${discussionUrl}#c_${c.short_id}`,
          });
        }
        return comments;
      },
    });
  }
  return out;
}

// ── Lemmy (lemmy.world + programming.dev public v3 API) ─────────────────────────────────

const LEMMY_FEEDS: ReadonlyArray<{ host: string; community?: string }> = [
  { host: "lemmy.world", community: "technology" },
  { host: "lemmy.world", community: "programming" },
  { host: "lemmy.world", community: "artificial_intelligence" },
  { host: "lemmy.world", community: "cybersecurity" },
  { host: "lemmy.world", community: "opensource" },
  { host: "programming.dev" },
];

const LemmyPostView = z.object({
  post: z.object({
    id: z.number().int().positive(),
    name: z.string().min(1),
    url: z.string().optional(),
    ap_id: z.string().optional(),
    published: z.string(),
    deleted: z.boolean().optional(),
    removed: z.boolean().optional(),
  }),
  creator: z.object({ name: z.string().min(1) }),
  counts: z.object({
    score: z.number().int().optional().default(0),
    comments: z.number().int().optional().default(0),
  }),
});

const LemmyCommentView = z.object({
  comment: z.object({
    id: z.number().int().positive(),
    published: z.string(),
    deleted: z.boolean().optional(),
    removed: z.boolean().optional(),
  }),
  creator: z.object({ name: z.string().min(1) }),
});

function parseIsoUtc(value: string): Date {
  // Lemmy timestamps often omit trailing Z (always UTC).
  const normalized = /[Zz]|[+-]\d{2}:?\d{2}$/.test(value) ? value : `${value}Z`;
  return new Date(normalized);
}

async function readLemmyThreads(): Promise<CommunityThread[]> {
  const batches = await Promise.all(
    LEMMY_FEEDS.map(async ({ host, community }) => {
      try {
        const qs = new URLSearchParams({ sort: "Active", limit: "30" });
        if (community) qs.set("community_name", community);
        const raw = await fetchJson(`https://${host}/api/v3/post/list?${qs}`, `Lemmy ${host}/${community ?? "all"}`);
        const parsed = z.object({ posts: z.array(LemmyPostView).default([]) }).parse(raw);
        return parsed.posts.map((pv) => ({ host, pv }));
      } catch {
        return [];
      }
    }),
  );

  const seen = new Set<string>();
  const out: CommunityThread[] = [];
  for (const { host, pv } of batches.flat()) {
    if (pv.post.deleted || pv.post.removed) continue;
    const threadId = `${host}:${pv.post.id}`;
    if (seen.has(threadId)) continue;
    seen.add(threadId);
    const author = validAuthor(pv.creator.name);
    const createdAt = parseIsoUtc(pv.post.published);
    if (!author || !Number.isFinite(createdAt.getTime())) continue;
    const discussionUrl = pv.post.ap_id || `https://${host}/post/${pv.post.id}`;
    const extUrl = pv.post.url && /^https?:\/\//i.test(pv.post.url) ? pv.post.url : null;
    out.push({
      platform: LEMMY_ADAPTER,
      threadId,
      title: pv.post.name,
      url: extUrl,
      discussionUrl,
      author,
      createdAt,
      score: pv.counts.score,
      commentCount: pv.counts.comments,
      readComments: async (limit) => {
        if (pv.counts.comments <= 0 || limit <= 0) return [];
        const take = Math.min(limit, 50);
        const raw = await fetchJson(
          `https://${host}/api/v3/comment/list?post_id=${pv.post.id}&sort=New&limit=${take}`,
          `Lemmy comments ${threadId}`,
        );
        const parsed = z.object({ comments: z.array(LemmyCommentView).default([]) }).parse(raw);
        const comments: CommunityComment[] = [];
        for (const cv of parsed.comments) {
          if (cv.comment.deleted || cv.comment.removed) continue;
          const user = validAuthor(cv.creator.name);
          const at = parseIsoUtc(cv.comment.published);
          if (!user || !Number.isFinite(at.getTime())) continue;
          comments.push({
            id: `${host}:${cv.comment.id}`,
            author: user,
            createdAt: at,
            url: `https://${host}/comment/${cv.comment.id}`,
          });
        }
        return comments;
      },
    });
  }
  return out;
}

// ── V2EX (https://www.v2ex.com) ─────────────────────────────────────────────────────────

const V2exTopic = z.object({
  id: z.number().int().positive(),
  title: z.string().min(1),
  url: z.string().min(1),
  created: z.number().int().positive(),
  replies: z.number().int().optional().default(0),
  member: z.object({ username: z.string().min(1) }).optional(),
});

const V2exReply = z.object({
  id: z.number().int().positive(),
  created: z.number().int().positive(),
  member: z.object({ username: z.string().min(1) }).optional(),
});

async function readV2exThreads(): Promise<CommunityThread[]> {
  const lists = await Promise.all(
    ["hot", "latest"].map(async (kind) => {
      try {
        const raw = await fetchJson(`https://www.v2ex.com/api/topics/${kind}.json`, `V2EX ${kind}`);
        return z.array(V2exTopic).parse(raw);
      } catch {
        return [];
      }
    }),
  );
  const byId = new Map<number, z.infer<typeof V2exTopic>>();
  for (const t of lists.flat()) if (!byId.has(t.id)) byId.set(t.id, t);

  const out: CommunityThread[] = [];
  for (const t of byId.values()) {
    const author = validAuthor(t.member?.username);
    const createdAt = new Date(t.created * 1000);
    if (!author || !Number.isFinite(createdAt.getTime())) continue;
    out.push({
      platform: V2EX_ADAPTER,
      threadId: String(t.id),
      title: t.title,
      url: null,
      discussionUrl: t.url,
      author,
      createdAt,
      score: t.replies,
      commentCount: t.replies,
      readComments: async (limit) => {
        if (t.replies <= 0 || limit <= 0) return [];
        const raw = await fetchJson(`https://www.v2ex.com/api/replies/show.json?topic_id=${t.id}`, `V2EX replies ${t.id}`);
        const parsed = z.array(V2exReply).parse(raw);
        const comments: CommunityComment[] = [];
        for (const r of parsed) {
          if (comments.length >= limit) break;
          const user = validAuthor(r.member?.username);
          const at = new Date(r.created * 1000);
          if (!user || !Number.isFinite(at.getTime())) continue;
          comments.push({
            id: String(r.id),
            author: user,
            createdAt: at,
            url: `${t.url}#r_${r.id}`,
          });
        }
        return comments;
      },
    });
  }
  return out;
}

export async function readCommunityThreads(platform: CommunityPlatform): Promise<CommunityThread[]> {
  if (platform === LOBSTERS_ADAPTER) return readLobstersThreads();
  if (platform === LEMMY_ADAPTER) return readLemmyThreads();
  return readV2exThreads();
}
