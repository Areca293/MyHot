CREATE INDEX CONCURRENTLY IF NOT EXISTS publications_published_at_idx ON publications ((coalesce(published_at, discovered_at)) DESC, article_id DESC) WHERE visibility = 'public' AND eligible;
