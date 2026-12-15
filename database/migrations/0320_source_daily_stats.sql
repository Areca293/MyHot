CREATE TABLE IF NOT EXISTS source_daily_stats (
  source_id text NOT NULL REFERENCES sources (id) ON DELETE CASCADE,
  day date NOT NULL,
  fetch_ok integer NOT NULL DEFAULT 0,
  fetch_failed integer NOT NULL DEFAULT 0,
  fetch_provider_failed integer NOT NULL DEFAULT 0,
  fetch_budget integer NOT NULL DEFAULT 0,
  fetch_304 integer NOT NULL DEFAULT 0,
  found_count integer NOT NULL DEFAULT 0,
  new_count integer NOT NULL DEFAULT 0,
  detail_attempts integer NOT NULL DEFAULT 0,
  detail_failures integer NOT NULL DEFAULT 0,
  duration_ms_sum bigint NOT NULL DEFAULT 0,
  duration_ms_count integer NOT NULL DEFAULT 0,
  PRIMARY KEY (source_id, day)
);
