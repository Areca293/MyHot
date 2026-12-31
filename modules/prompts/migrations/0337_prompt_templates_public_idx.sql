CREATE INDEX CONCURRENTLY IF NOT EXISTS prompt_templates_public_idx
  ON prompt_templates (sort_order ASC, published_at DESC)
  WHERE status = 'published';
