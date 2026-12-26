-- Local fleet fixture only: signed node receipts and the clean-up sweep's report.
-- Ed25519 public key a node registered for its receipts, and each attempt's signature.
ALTER TABLE fleet_nodes ADD COLUMN receipt_key TEXT;
ALTER TABLE fleet_fixture_attempts ADD COLUMN receipt TEXT CHECK (receipt IS NULL OR json_valid(receipt));

-- What the clean-up sweep did, for the admin page (#449). IDs and fixed reasons only.
CREATE TABLE fleet_sweep_events (
  environment TEXT NOT NULL,
  at_ms INTEGER NOT NULL,
  resource_id TEXT NOT NULL,
  action TEXT NOT NULL CHECK (action IN ('destroyed','failed','refused','blocked')),
  kind TEXT CHECK (kind IN ('instance','disk','address','snapshot')),
  reason TEXT NOT NULL,
  PRIMARY KEY (environment, at_ms, resource_id, action)
);
