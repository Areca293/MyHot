CREATE TABLE IF NOT EXISTS prompt_proposals (
  id bigserial PRIMARY KEY,
  proposal_kind text NOT NULL CHECK (proposal_kind IN ('new', 'update')),
  target_slug text,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected')),
  fingerprint text NOT NULL,
  draft jsonb NOT NULL,
  rationale_zh text NOT NULL DEFAULT '',
  rationale_en text NOT NULL DEFAULT '',
  source_article_ids text[] NOT NULL DEFAULT '{}',
  source_urls text[] NOT NULL DEFAULT '{}',
  model_used text,
  reviewed_by text,
  reviewed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
