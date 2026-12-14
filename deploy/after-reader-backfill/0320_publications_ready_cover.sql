CREATE INDEX CONCURRENTLY IF NOT EXISTS publications_pool_timeline_ready_idx
  ON publications (timeline_at DESC, article_id DESC) INCLUDE (score, channel, category, source_id, selected, visible_after, zh_ready, en_ready)
  WHERE visibility = 'public' AND eligible;
