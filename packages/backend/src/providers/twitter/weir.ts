import { count, object, request, string, type ProviderConfig } from "./http.ts";
import { normalizeWeir, normalizeWeirArticle, postId } from "./normalize.ts";
import { TwitterError, type SearchProvider } from "./types.ts";

export function weirProvider(config: ProviderConfig): SearchProvider {
  return {
    name: "weir",
    async usage() {
      const { json } = await request(config, "/usage");
      const data = object(object(json).data);
      const grant = object(data.freeGrant);
      const free = count(grant.granted);
      const remaining = count(grant.remaining);
      const reserved = count(data.reserved);
      const available = count(data.available);
      const resetsAt = string(grant.resetsAt);
      if (data.freeGrant === null || data.spendingPaused === true) throw new TwitterError("quota", resetsAt ? Date.parse(resetsAt) : undefined);
      if (free === undefined || remaining === undefined || reserved === undefined || available === undefined || !resetsAt
        || Date.parse(resetsAt) <= Date.now() || !Number.isFinite(Date.parse(resetsAt))
        || remaining > free || data.spendingPaused !== false || count(data.balance) === undefined) throw new TwitterError("invalid-response");
      // A prepaid workspace with purchased credits could spend them after another consumer takes the free balance.
      if (count(data.balance) !== remaining) throw new TwitterError("configuration");
      return { free, remaining, spendable: Math.min(available, Math.max(0, remaining - reserved)), reserved, resetsAt, syncedAt: new Date().toISOString() };
    },
    async search({ handles, query, language, since, until, sinceId, limit, cursor }) {
      const { json, headers } = await request(config, "/x/search", {
        ...(handles.length ? { fromUsers: handles } : {}), ...(query ? { query } : {}), language, since, until, sinceId,
        sort: "latest", onlyOriginal: true, limit, cursor,
      });
      const response = object(json);
      const next = object(response.meta).nextCursor;
      if (!Array.isArray(response.data) || response.data.length > limit) throw new TwitterError("invalid-response");
      const units = count(headers.get("x-credits-charged")) ?? 1 + response.data.length;
      if (units > 1 + limit) throw new TwitterError("invalid-response");
      const posts = response.data.flatMap(value => normalizeWeir(value) ?? []);
      const validCursor = typeof next === "string" && next.length > 0 && next.length <= 4096 && next !== cursor;
      return { posts, urls: [], returned: response.data.length,
        rejected: response.data.length - posts.length, units: Math.max(units, 1 + response.data.length),
        ...(validCursor ? { next } : {}),
        ...(next != null && !validCursor ? { paginationError: true } : {}),
      };
    },
    async readPost(id) {
      if (!postId(id)) throw new TwitterError("configuration");
      const { json, headers } = await request(config, `/x/posts/${id}`);
      const data = object(object(json).data);
      const post = normalizeWeir(data);
      const units = count(headers.get("x-credits-charged")) ?? 1;
      if (!post || post.id !== id || units > 1) throw new TwitterError("invalid-response");
      const articleBody = normalizeWeirArticle(data.article);
      if (articleBody) post.articleBody = articleBody;
      return { posts: [post], urls: [], returned: 1, rejected: 0, units };
    },
  };
}
