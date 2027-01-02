ALTER TABLE prompt_proposals ADD COLUMN IF NOT EXISTS review_state text NOT NULL DEFAULT 'unreviewed';
