-- #472: Stripe webhook ordering and events that arrive before account linking. Additive.
-- stripe_pending_events holds a subscription event whose customer is not yet
-- linked to a user (no metadata, checkout.session.completed not yet delivered).
-- The row is written in the same transaction as the event's receipt and is
-- applied, then deleted, in the transaction that links the customer. One row
-- per event id. Rows older than 30 days are pruned by the Worker.
-- stripe_events.claim is a per-delivery token: the statements that follow the
-- receipt in a batch run only if this delivery wrote the receipt, so a
-- concurrent duplicate cannot repeat any of them.
-- Rollback: the previous Worker ignores both; pending rows are then not applied.
CREATE TABLE stripe_pending_events (
  seq             INTEGER PRIMARY KEY AUTOINCREMENT,
  event_id        TEXT NOT NULL UNIQUE,
  customer_id     TEXT NOT NULL,
  subscription_id TEXT,
  created         INTEGER,
  tier            TEXT NOT NULL,
  status          TEXT,
  received_at     TEXT NOT NULL
);
CREATE INDEX idx_stripe_pending_customer ON stripe_pending_events (customer_id, seq);

ALTER TABLE stripe_events ADD COLUMN claim TEXT;
