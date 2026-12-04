CREATE INDEX CONCURRENTLY IF NOT EXISTS articles_twitter_outbound_links_idx ON articles USING gin ((raw->'twitter'->'links'));
