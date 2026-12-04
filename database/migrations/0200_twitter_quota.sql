CREATE TABLE IF NOT EXISTS twitter_quota_charges (
  attempt_id bigint PRIMARY KEY REFERENCES receipt_attempts(id) ON DELETE CASCADE,
  provider text NOT NULL CHECK (provider IN ('weir', 'brightdata')),
  reserved_units integer NOT NULL CHECK (reserved_units > 0),
  consumed_units integer CHECK (consumed_units >= 0),
  returned_posts integer CHECK (returned_posts >= 0),
  outcome text NOT NULL DEFAULT 'pending' CHECK (outcome IN ('pending', 'ok', 'failed', 'uncertain')),
  started_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  settled_at timestamptz
);
