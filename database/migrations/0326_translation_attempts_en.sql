CREATE TABLE IF NOT EXISTS translation_attempts_en (
  article_id text PRIMARY KEY REFERENCES articles (id) ON DELETE CASCADE,
  revision integer NOT NULL,
  attempts integer NOT NULL DEFAULT 0,
  outcome text NOT NULL CHECK (outcome IN ('translated','partial','skipped','failed')),
  reason text,
  updated_at timestamptz NOT NULL DEFAULT now()
);
