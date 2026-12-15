-- Feedback Feishu forwarding removed.
ALTER TABLE feedback DROP COLUMN IF EXISTS forward_error;
