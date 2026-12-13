CREATE INDEX CONCURRENTLY IF NOT EXISTS feedback_source_hash_idx ON feedback (source_hash) WHERE source_hash IS NOT NULL;
