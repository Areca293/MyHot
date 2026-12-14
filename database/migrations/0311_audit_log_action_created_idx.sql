CREATE INDEX CONCURRENTLY IF NOT EXISTS audit_log_action_created_idx ON audit_log (action, created_at DESC);
