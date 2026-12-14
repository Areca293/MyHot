CREATE INDEX CONCURRENTLY IF NOT EXISTS source_daily_stats_day_idx ON source_daily_stats (day DESC, source_id);
