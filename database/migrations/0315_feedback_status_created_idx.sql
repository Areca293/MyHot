CREATE INDEX CONCURRENTLY IF NOT EXISTS feedback_status_created_idx ON feedback (status, created_at DESC);
