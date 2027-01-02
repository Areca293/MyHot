CREATE INDEX CONCURRENTLY IF NOT EXISTS prompt_proposals_review_state_idx
  ON prompt_proposals (review_state, review_score DESC NULLS LAST, created_at ASC)
  WHERE status = 'pending';
