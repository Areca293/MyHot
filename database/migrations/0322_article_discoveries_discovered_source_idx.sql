CREATE INDEX CONCURRENTLY IF NOT EXISTS article_discoveries_discovered_source_idx ON article_discoveries (discovered_at DESC, source_id);
