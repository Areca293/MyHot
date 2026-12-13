CREATE INDEX CONCURRENTLY IF NOT EXISTS job_runs_started_id_idx ON job_runs (started_at DESC, id DESC);
