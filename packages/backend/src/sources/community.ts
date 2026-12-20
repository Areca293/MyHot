// Free, unauthenticated public discussion APIs for multi-user tech communities
// (Lobsters, Lemmy tech instances, V2EX, Bluesky, Mastodon). Zero LLM cost; each verified author counts once per story.
import { load } from "cheerio";
import { z } from "zod";
import { guardedFetch, requireOk } from "../lib/http-fetch.ts";
import { collapseWhitespace, stripTags } from "../lib/text.ts";

export const LOBSTERS_ADAPTER = "lobsters";
export const LEMMY_ADAPTER = "lemmy";
export const V2EX_ADAPTER = "v2ex";
export const BLUESKY_ADAPTER = "bluesky";
export const MASTODON_ADAPTER = "mastodon";

export type CommunityPlatform =
  | typeof LOBSTERS_ADAPTER
  | typeof LEMMY_ADAPTER
  | typeof V2EX_ADAPTER
  | typeof BLUESKY_ADAPTER
  | typeof MASTODON_ADAPTER;

export const COMMUNITY_ADAPTERS: ReadonlySet<string> = new Set([
  LOBSTERS_ADAPTER,
  LEMMY_ADAPTER,
  V2EX_ADAPTER,
  BLUESKY_ADAPTER,
  MASTODON_ADAPTER,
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

async function fetchJson(url: string, label: string, maxBytes = 1_500_000, headers: Record<string, string> = {}): Promise<unknown> {
  const res = requireOk(
    await guardedFetch(url, {
      timeoutMs: 10_000,
      maxBytes,
      maxRedirects: 2,
      headers: { accept: "application/json", ...headers },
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

// ── Bluesky (public AT Protocol API: https://public.api.bsky.app) ───────────────────────

const BSKY_API = "https://public.api.bsky.app/xrpc";
const BSKY_FEEDS: readonly string[] = [
  "at://did:plc:cndfx4udwgvpjaakvxvh7wm5/app.bsky.feed.generator/flipboard-tech",
  "at://did:plc:ke6e3skfhjdsnky5d3ojauh3/app.bsky.feed.generator/news-tech",
  "at://did:plc:rwkarouaeku2g6qkvqkirwa5/app.bsky.feed.generator/MLSky",
  "at://did:plc:ugbenc43qu4v3hemephm2cry/app.bsky.feed.generator/aaamqhwmov3y4",
  "at://did:plc:tenurhgjptubkk5zf5qhi3og/app.bsky.feed.generator/h-cybersecurity",
  "at://did:plc:tenurhgjptubkk5zf5qhi3og/app.bsky.feed.generator/h-opensource",
];

const BskyExternal = z.object({
  uri: z.string().optional(),
  title: z.string().optional(),
});

const BskyFacet = z.object({
  features: z.array(z.object({
    $type: z.string().optional(),
    uri: z.string().optional(),
  })).optional(),
});

const BskyPost = z.object({
  uri: z.string().min(1),
  author: z.object({ handle: z.string().min(1) }),
  record: z.object({
    text: z.string().optional().default(""),
    createdAt: z.string().optional(),
    facets: z.array(BskyFacet).optional(),
    embed: z.object({
      external: BskyExternal.optional(),
      media: z.object({ external: BskyExternal.optional() }).optional(),
    }).optional(),
  }).optional(),
  embed: z.object({
    external: BskyExternal.optional(),
    media: z.object({ external: BskyExternal.optional() }).optional(),
  }).optional(),
  replyCount: z.number().int().optional().default(0),
  repostCount: z.number().int().optional().default(0),
  likeCount: z.number().int().optional().default(0),
  quoteCount: z.number().int().optional().default(0),
});

const BskyFeedResponse = z.object({
  feed: z.array(z.object({ post: BskyPost })).default([]),
});

interface BskyThreadNode {
  post?: z.infer<typeof BskyPost>;
  replies?: BskyThreadNode[];
}

function parseAtPostUri(uri: string): { did: string; rkey: string } | null {
  const m = /^at:\/\/([^/]+)\/app\.bsky\.feed\.post\/([^/]+)$/.exec(uri);
  return m ? { did: m[1]!, rkey: m[2]! } : null;
}

function bskyExternalLink(post: z.infer<typeof BskyPost>): { url: string | null; title: string | null } {
  const embeds = [
    post.embed?.external,
    post.embed?.media?.external,
    post.record?.embed?.external,
    post.record?.embed?.media?.external,
  ];
  for (const ext of embeds) {
    if (ext?.uri && /^https?:\/\//i.test(ext.uri) && !/^https?:\/\/(?:www\.)?bsky\.app\//i.test(ext.uri)) {
      return { url: ext.uri, title: ext.title?.trim() || null };
    }
  }
  for (const facet of post.record?.facets ?? []) {
    for (const feature of facet.features ?? []) {
      if (feature.$type === "app.bsky.richtext.facet#link" && feature.uri && /^https?:\/\//i.test(feature.uri)
        && !/^https?:\/\/(?:www\.)?bsky\.app\//i.test(feature.uri)) {
        return { url: feature.uri, title: null };
      }
    }
  }
  return { url: null, title: null };
}

export function parseBlueskyReplies(raw: unknown, limit: number): CommunityComment[] {
  if (!raw || typeof raw !== "object" || limit <= 0) return [];
  const root = (raw as { thread?: BskyThreadNode }).thread;
  if (!root?.replies?.length) return [];
  const queue: BskyThreadNode[] = [...root.replies];
  const seen = new Set<string>();
  const comments: CommunityComment[] = [];
  while (queue.length && comments.length < limit) {
    const node = queue.shift()!;
    const parsed = BskyPost.safeParse(node.post);
    if (parsed.success) {
      const p = parsed.data;
      const parts = parseAtPostUri(p.uri);
      const author = validAuthor(p.author.handle.toLowerCase());
      const createdAt = p.record?.createdAt ? new Date(p.record.createdAt) : null;
      if (parts && author && createdAt && Number.isFinite(createdAt.getTime())) {
        const id = `${parts.did}:${parts.rkey}`;
        if (!seen.has(id)) {
          seen.add(id);
          comments.push({
            id,
            author,
            createdAt,
            url: `https://bsky.app/profile/${encodeURIComponent(author)}/post/${encodeURIComponent(parts.rkey)}`,
          });
        }
      }
    }
    for (const child of node.replies ?? []) queue.push(child);
  }
  return comments;
}

export function parseBlueskyFeed(
  raw: unknown,
  readThread: (uri: string) => Promise<unknown>,
): CommunityThread[] {
  const parsed = BskyFeedResponse.parse(raw);
  const seen = new Set<string>();
  const out: CommunityThread[] = [];
  for (const { post } of parsed.feed) {
    const parts = parseAtPostUri(post.uri);
    if (!parts) continue;
    const threadId = `${parts.did}:${parts.rkey}`;
    if (seen.has(threadId)) continue;
    seen.add(threadId);
    const author = validAuthor(post.author.handle.toLowerCase());
    const createdAt = post.record?.createdAt ? new Date(post.record.createdAt) : null;
    if (!author || !createdAt || !Number.isFinite(createdAt.getTime())) continue;
    const ext = bskyExternalLink(post);
    const title = collapseWhitespace(ext.title || post.record?.text || "").slice(0, 240);
    if (!title) continue;
    const discussionUrl = `https://bsky.app/profile/${encodeURIComponent(author)}/post/${encodeURIComponent(parts.rkey)}`;
    const score = post.likeCount + post.repostCount * 2 + post.quoteCount * 2;
    out.push({
      platform: BLUESKY_ADAPTER,
      threadId,
      title,
      url: ext.url,
      discussionUrl,
      author,
      createdAt,
      score,
      commentCount: post.replyCount,
      readComments: async (limit) => {
        if (post.replyCount <= 0 || limit <= 0) return [];
        const threadRaw = await readThread(post.uri);
        return parseBlueskyReplies(threadRaw, limit);
      },
    });
  }
  return out;
}

async function readBlueskyThreads(): Promise<CommunityThread[]> {
  const readThread = (uri: string) =>
    fetchJson(`${BSKY_API}/app.bsky.feed.getPostThread?uri=${encodeURIComponent(uri)}&depth=2&parentHeight=0`, `Bluesky thread ${uri}`);
  const batches = await Promise.all(
    BSKY_FEEDS.map(async (feed) => {
      try {
        const raw = await fetchJson(`${BSKY_API}/app.bsky.feed.getFeed?feed=${encodeURIComponent(feed)}&limit=30`, `Bluesky feed`);
        return parseBlueskyFeed(raw, readThread);
      } catch {
        return [];
      }
    }),
  );
  const byId = new Map<string, CommunityThread>();
  for (const thread of batches.flat()) if (!byId.has(thread.threadId)) byId.set(thread.threadId, thread);
  return [...byId.values()];
}

// ── Mastodon (public v1 Instance API across tech/AI/FOSS/security instances) ────────────

const MASTODON_FEEDS: ReadonlyArray<{ host: string; path: string }> = [
  { host: "mastodon.social", path: "/api/v1/trends/statuses?limit=40" },
  { host: "hachyderm.io", path: "/api/v1/trends/statuses?limit=40" },
  { host: "fosstodon.org", path: "/api/v1/trends/statuses?limit=40" },
  { host: "infosec.exchange", path: "/api/v1/trends/statuses?limit=40" },
  { host: "hachyderm.io", path: "/api/v1/timelines/tag/ai?limit=25" },
  { host: "mastodon.social", path: "/api/v1/timelines/tag/llm?limit=25" },
];

const MastodonStatus = z.object({
  id: z.string().min(1),
  uri: z.string().optional(),
  url: z.string().nullable().optional(),
  created_at: z.string(),
  content: z.string().optional().default(""),
  replies_count: z.number().int().optional().default(0),
  reblogs_count: z.number().int().optional().default(0),
  favourites_count: z.number().int().optional().default(0),
  account: z.object({ acct: z.string().min(1) }),
  card: z.object({
    url: z.string().optional(),
    title: z.string().optional(),
  }).nullable().optional(),
});

const MastodonContext = z.object({
  descendants: z.array(MastodonStatus).default([]),
});

function mastodonAuthor(acct: string, host: string): string | null {
  const normalized = acct.includes("@") ? acct.toLowerCase() : `${acct.toLowerCase()}@${host.toLowerCase()}`;
  return validAuthor(normalized);
}

function mastodonCanonicalId(status: z.infer<typeof MastodonStatus>, host: string): string {
  const candidate = status.uri || status.url || "";
  try {
    const parsed = new URL(candidate);
    const tail = parsed.pathname.split("/").filter(Boolean).pop();
    if (tail && /^[A-Za-z0-9_-]{1,64}$/.test(tail)) return `${parsed.hostname.toLowerCase()}:${tail}`;
  } catch {
    // fall back to local instance id
  }
  return `${host.toLowerCase()}:${status.id}`;
}

function mastodonExternalUrl(status: z.infer<typeof MastodonStatus>, host: string): string | null {
  if (status.card?.url && /^https?:\/\//i.test(status.card.url)) return status.card.url;
  if (!status.content) return null;
  const $ = load(status.content);
  for (const el of $("a[href]").toArray()) {
    const href = $(el).attr("href")?.trim();
    if (!href || !/^https?:\/\//i.test(href)) continue;
    const cls = ($(el).attr("class") ?? "").toLowerCase();
    const rel = ($(el).attr("rel") ?? "").toLowerCase();
    if (cls.includes("mention") || cls.includes("hashtag") || rel.split(/\s+/).includes("tag")) continue;
    try {
      const u = new URL(href);
      if (u.hostname.toLowerCase() === host.toLowerCase() && (/^\/@|^\/tags\//i.test(u.pathname))) continue;
      return href;
    } catch {
      continue;
    }
  }
  return null;
}

export function parseMastodonContext(raw: unknown, host: string, limit: number): CommunityComment[] {
  if (limit <= 0) return [];
  const parsed = MastodonContext.parse(raw);
  const comments: CommunityComment[] = [];
  for (const s of parsed.descendants) {
    if (comments.length >= limit) break;
    const author = mastodonAuthor(s.account.acct, host);
    const createdAt = new Date(s.created_at);
    if (!author || !Number.isFinite(createdAt.getTime())) continue;
    comments.push({
      id: mastodonCanonicalId(s, host),
      author,
      createdAt,
      url: s.url || s.uri || `https://${host}/statuses/${encodeURIComponent(s.id)}`,
    });
  }
  return comments;
}

export function parseMastodonStatuses(
  raw: unknown,
  host: string,
  readContext: (statusId: string) => Promise<unknown>,
): CommunityThread[] {
  const statuses = z.array(MastodonStatus).parse(raw);
  const seen = new Set<string>();
  const out: CommunityThread[] = [];
  for (const s of statuses) {
    const threadId = mastodonCanonicalId(s, host);
    if (seen.has(threadId)) continue;
    seen.add(threadId);
    const author = mastodonAuthor(s.account.acct, host);
    const createdAt = new Date(s.created_at);
    if (!author || !Number.isFinite(createdAt.getTime())) continue;
    const title = collapseWhitespace(s.card?.title || stripTags(s.content)).slice(0, 240);
    if (!title) continue;
    const discussionUrl = s.url || s.uri || `https://${host}/statuses/${encodeURIComponent(s.id)}`;
    out.push({
      platform: MASTODON_ADAPTER,
      threadId,
      title,
      url: mastodonExternalUrl(s, host),
      discussionUrl,
      author,
      createdAt,
      score: s.reblogs_count * 2 + s.favourites_count,
      commentCount: s.replies_count,
      readComments: async (limit) => {
        if (s.replies_count <= 0 || limit <= 0) return [];
        const ctxRaw = await readContext(s.id);
        return parseMastodonContext(ctxRaw, host, limit);
      },
    });
  }
  return out;
}

async function readMastodonThreads(): Promise<CommunityThread[]> {
  const enHeaders = { "accept-language": "en-US,en;q=0.9" };
  const batches = await Promise.all(
    MASTODON_FEEDS.map(async ({ host, path }) => {
      try {
        const raw = await fetchJson(`https://${host}${path}`, `Mastodon ${host}${path}`, 1_500_000, enHeaders);
        return parseMastodonStatuses(raw, host, (id) =>
          fetchJson(`https://${host}/api/v1/statuses/${encodeURIComponent(id)}/context`, `Mastodon context ${host}:${id}`, 1_500_000, enHeaders),
        );
      } catch {
        return [];
      }
    }),
  );
  const byId = new Map<string, CommunityThread>();
  for (const thread of batches.flat()) if (!byId.has(thread.threadId)) byId.set(thread.threadId, thread);
  return [...byId.values()];
}

export async function readCommunityThreads(platform: CommunityPlatform): Promise<CommunityThread[]> {
  if (platform === LOBSTERS_ADAPTER) return readLobstersThreads();
  if (platform === LEMMY_ADAPTER) return readLemmyThreads();
  if (platform === BLUESKY_ADAPTER) return readBlueskyThreads();
  if (platform === MASTODON_ADAPTER) return readMastodonThreads();
  return readV2exThreads();
}
