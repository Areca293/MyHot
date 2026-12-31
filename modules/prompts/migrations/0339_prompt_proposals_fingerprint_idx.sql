CREATE UNIQUE INDEX CONCURRENTLY IF NOT EXISTS prompt_proposals_fingerprint_idx
  ON prompt_proposals (fingerprint);
