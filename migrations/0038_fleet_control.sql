-- Local fleet fixture only: approved worker bundles, device classes, run-time
-- and compute limits, retry timing and node health.
CREATE TABLE fleet_releases (
  environment TEXT NOT NULL,
  digest TEXT NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('approved','withdrawn')),
  PRIMARY KEY (environment, digest)
);

ALTER TABLE fleet_nodes ADD COLUMN health_reset_ms INTEGER NOT NULL DEFAULT 0;

-- Device time one tenant may commit in total. Zero refuses all work.
ALTER TABLE fleet_fixture_quotas ADD COLUMN compute_cap_ms INTEGER NOT NULL DEFAULT 0 CHECK (compute_cap_ms >= 0);

ALTER TABLE fleet_fixture_jobs ADD COLUMN device_class TEXT NOT NULL DEFAULT 'gpu' CHECK (device_class IN ('cpu','gpu-simulated','gpu'));
-- The longest one attempt may hold a node, transfers included.
ALTER TABLE fleet_fixture_jobs ADD COLUMN attempt_limit_ms INTEGER NOT NULL DEFAULT 900000 CHECK (attempt_limit_ms > 0);
ALTER TABLE fleet_fixture_jobs ADD COLUMN not_before_ms INTEGER NOT NULL DEFAULT 0;
-- Attempts used before an operator last put the job back in the queue.
ALTER TABLE fleet_fixture_jobs ADD COLUMN attempt_base INTEGER NOT NULL DEFAULT 0;
CREATE UNIQUE INDEX fleet_fixture_job_request ON fleet_fixture_jobs(environment, tenant_id, request_id);

ALTER TABLE fleet_fixture_attempts ADD COLUMN failure TEXT;
ALTER TABLE fleet_fixture_attempts ADD COLUMN progress_sequence INTEGER NOT NULL DEFAULT 0;
ALTER TABLE fleet_fixture_attempts ADD COLUMN progress_phase TEXT;
CREATE INDEX fleet_fixture_attempts_by_node ON fleet_fixture_attempts(node_id, finished_ms);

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
