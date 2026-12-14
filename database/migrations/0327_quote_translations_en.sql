CREATE TABLE IF NOT EXISTS quote_translations_en (
  tweet_id text PRIMARY KEY,
  text_hash text NOT NULL,
  text text NOT NULL,
  origin text NOT NULL DEFAULT 'model' CHECK (origin IN ('model','reused')),
  created_at timestamptz NOT NULL DEFAULT now()
);
