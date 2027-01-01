-- #1265: failed sign-ins of one account, from anywhere. The key is a hash of the
-- address that was typed, whether or not it has an account. Rows last a day.
CREATE TABLE sign_in_failures (
  account_hash TEXT PRIMARY KEY CHECK (length(account_hash) = 64),
  failures     INTEGER NOT NULL CHECK (failures > 0),
  wait_until   INTEGER NOT NULL,
  last_at      INTEGER NOT NULL
);
CREATE INDEX idx_sign_in_failures_last ON sign_in_failures (last_at);

-- #1264: the most credits a token may spend by itself. Null: no limit of its own, as before.
ALTER TABLE api_tokens ADD COLUMN spend_limit_total INTEGER CHECK (spend_limit_total IS NULL OR spend_limit_total >= 0);
ALTER TABLE api_tokens ADD COLUMN spend_limit_day INTEGER CHECK (spend_limit_day IS NULL OR spend_limit_day >= 0);
-- 1 when the token confirmed the proposal itself, 0 when the person did in the app.
ALTER TABLE mcp_proposals ADD COLUMN by_token INTEGER NOT NULL DEFAULT 0 CHECK (by_token IN (0, 1));
CREATE INDEX idx_mcp_proposals_token_spend ON mcp_proposals (token_id, decided_at) WHERE by_token = 1;
-- The hourly job that clears it is new. Counted from the first watch, it would be late before its first run, and /api/ready would fail.
INSERT OR IGNORE INTO scheduled_runs (task, watched_since) VALUES ('pruneSignInFailures', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'));
