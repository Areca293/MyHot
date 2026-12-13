CREATE INDEX CONCURRENTLY IF NOT EXISTS receipts_failed_updated_idx ON receipts (updated_at DESC, id DESC) WHERE status = 'failed';
