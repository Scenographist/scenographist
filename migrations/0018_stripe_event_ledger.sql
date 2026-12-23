-- #132: Stripe webhook replay and ordering. Additive.
-- stripe_events records each event id the Worker has acted on, so a redelivery
-- or replay of the same event changes nothing. users.subscription_event_at is
-- the `created` time of the newest subscription event applied to the account,
-- so an older event that arrives late (Stripe does not guarantee order) cannot
-- revert a newer plan. Rows older than 30 days are pruned by the Worker;
-- Stripe retries for up to three days. Rollback: the previous Worker ignores both.
CREATE TABLE stripe_events (
  id           TEXT PRIMARY KEY,
  type         TEXT NOT NULL,
  created      INTEGER,
  processed_at TEXT NOT NULL
);
CREATE INDEX idx_stripe_events_processed ON stripe_events (processed_at);

ALTER TABLE users ADD COLUMN subscription_event_at INTEGER;
