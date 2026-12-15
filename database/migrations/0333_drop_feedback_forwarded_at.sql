-- Feedback Feishu forwarding removed.
ALTER TABLE feedback DROP COLUMN IF EXISTS forwarded_at;
