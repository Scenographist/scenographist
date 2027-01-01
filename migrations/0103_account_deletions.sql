-- #1116, #1117. Accounts whose owner asked for deletion. A row ends access at
-- once. Cancelling in time removes the row. After the deletion the row stays, with
-- the account's opaque id and no personal data, as the record that it happened.
CREATE TABLE account_deletions (
  -- No reference to users: the row outlives the account.
  user_id TEXT PRIMARY KEY CHECK (length(user_id) BETWEEN 1 AND 128),
  requested_at TEXT NOT NULL,
  delete_after TEXT NOT NULL,
  -- waiting: can be cancelled. deleting: work has begun. deleted: nothing is left.
  stage TEXT NOT NULL DEFAULT 'waiting' CHECK (stage IN ('waiting', 'deleting', 'deleted')),
  -- The subscriptions this request told Stripe not to renew, as
  -- {"ids": [...], "done": true}. Null, or without done: Stripe has still to be told.
  stopped_subscriptions TEXT CHECK (stopped_subscriptions IS NULL OR json_valid(stopped_subscriptions)),
  finished_at TEXT,
  CHECK ((stage = 'deleted') = (finished_at IS NOT NULL))
);
CREATE INDEX idx_account_deletions_due ON account_deletions (delete_after) WHERE stage <> 'deleted';
-- The hourly job is new. Counted from the first watch, it would be late before its first run, and /api/ready would fail.
INSERT OR IGNORE INTO scheduled_runs (task, watched_since) VALUES ('sweepAccountDeletions', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'));
