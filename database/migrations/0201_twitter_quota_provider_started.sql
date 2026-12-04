CREATE INDEX CONCURRENTLY IF NOT EXISTS twitter_quota_provider_started_idx ON twitter_quota_charges (provider, started_at);
