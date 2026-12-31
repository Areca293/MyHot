CREATE INDEX CONCURRENTLY IF NOT EXISTS prompt_proposals_status_idx
  ON prompt_proposals (status, created_at DESC);
