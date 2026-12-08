CREATE TABLE IF NOT EXISTS translation_segment_cache (
  cache_key text PRIMARY KEY,
  translated_text text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
