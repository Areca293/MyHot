CREATE TABLE IF NOT EXISTS prefilter_cache (
  cache_key text PRIMARY KEY,
  batch_key text NOT NULL,
  receipt_id bigint NOT NULL,
  model text NOT NULL,
  label text,
  reason text,
  created_at timestamptz NOT NULL DEFAULT now()
);
