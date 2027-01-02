-- #1274, #1278, #1279, #1280: billing periods, use per period, and plans given by an operator. Additive.
-- Times are unix seconds. The webhook is the only writer of the columns on users.
-- plan_ends_at: 0 when Stripe says the plan is not ending, null when nothing is known.
-- past_due_tier is the plan that waits for a payment; subscription_tier drops as before.
ALTER TABLE users ADD COLUMN plan_period_start INTEGER;
ALTER TABLE users ADD COLUMN plan_period_end INTEGER;
ALTER TABLE users ADD COLUMN plan_ends_at INTEGER;
ALTER TABLE users ADD COLUMN past_due_since INTEGER;
ALTER TABLE users ADD COLUMN past_due_tier TEXT;

ALTER TABLE stripe_pending_events ADD COLUMN plan TEXT;
ALTER TABLE stripe_pending_events ADD COLUMN period_start INTEGER;
ALTER TABLE stripe_pending_events ADD COLUMN period_end INTEGER;
ALTER TABLE stripe_pending_events ADD COLUMN ends_at INTEGER;

-- One row per account, entitlement and period. A new period is a new row, so nothing has to reset it.
CREATE TABLE usage_counters (
  user_id     TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  entitlement TEXT NOT NULL,
  period      INTEGER NOT NULL,
  used        INTEGER NOT NULL CHECK (used >= 0),
  PRIMARY KEY (user_id, entitlement, period)
);

-- A plan, or one value of it, given for a time. A row is never deleted while the account exists.
CREATE TABLE plan_overrides (
  id          TEXT PRIMARY KEY,
  user_id     TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  plan        TEXT,
  entitlement TEXT,
  value       TEXT,
  reason      TEXT NOT NULL,
  granted_by  TEXT NOT NULL,
  created_at  INTEGER NOT NULL,
  expires_at  INTEGER NOT NULL,
  removed_at  INTEGER,
  CHECK ((plan IS NULL) <> (entitlement IS NULL)),
  CHECK ((entitlement IS NULL) = (value IS NULL)),
  CHECK (expires_at > created_at)
);
CREATE INDEX idx_plan_overrides_user ON plan_overrides (user_id, expires_at);
