CREATE INDEX CONCURRENTLY IF NOT EXISTS deliveries_subject_kind_id_idx ON deliveries (subject_kind, subject_id, created_at DESC);
