ALTER TABLE prompt_templates ADD COLUMN IF NOT EXISTS previous_revision jsonb;
