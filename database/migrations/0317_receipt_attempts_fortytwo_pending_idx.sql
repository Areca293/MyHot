CREATE INDEX CONCURRENTLY IF NOT EXISTS receipt_attempts_fortytwo_pending_idx ON receipt_attempts (id) WHERE service = 'fortytwo' AND origin = 'live' AND cost IS NULL;
