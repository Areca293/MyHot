import pack from "./topics.json" with { type: "json" };

// Keep specific technical directions in PoolFilters without duplicating broad domain:* buckets.
export const POOL_FIELDS = pack.topics.flatMap(({ group, slug, name, tags }) =>
  group === "field" && tags?.length && tags.some((t) => !t.startsWith("domain:")) ? [{ slug, name, tags }] : []);
