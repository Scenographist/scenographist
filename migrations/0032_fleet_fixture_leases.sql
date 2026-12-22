-- Offline scheduling trials only. No billing or asset publication tables are touched.
CREATE TABLE fleet_fixture_quotas (
  environment TEXT NOT NULL,
  tenant_id TEXT NOT NULL,
  pending_cap INTEGER NOT NULL CHECK (pending_cap BETWEEN 1 AND 20),
  PRIMARY KEY (environment, tenant_id)
);

CREATE TABLE fleet_fixture_jobs (
  id TEXT PRIMARY KEY,
  environment TEXT NOT NULL,
  tenant_id TEXT NOT NULL,
  pool_id TEXT NOT NULL,
  request_id TEXT NOT NULL,
  manifest_digest TEXT NOT NULL,
  recipe_digest TEXT NOT NULL,
  runtime_digest TEXT NOT NULL,
  minimum_vram INTEGER NOT NULL,
  slots_required INTEGER NOT NULL CHECK (slots_required BETWEEN 1 AND 16),
  queued_ms INTEGER NOT NULL,
  max_attempts INTEGER NOT NULL CHECK (max_attempts BETWEEN 1 AND 4),
  attempt_number INTEGER NOT NULL DEFAULT 0,
  attempt_id TEXT,
  status TEXT NOT NULL DEFAULT 'queued' CHECK (status IN ('queued','leased','succeeded','exhausted','cancelled')),
  node_id TEXT REFERENCES fleet_nodes(id),
  slot_id TEXT,
  deadline_ms INTEGER,
  leased_ms INTEGER,
  finished_ms INTEGER,
  result_digest TEXT,
  FOREIGN KEY (environment,pool_id) REFERENCES fleet_pools(environment,id),
  FOREIGN KEY (environment,tenant_id) REFERENCES fleet_fixture_quotas(environment,tenant_id)
);
CREATE INDEX fleet_fixture_job_order ON fleet_fixture_jobs(environment,pool_id,status,queued_ms,id);
CREATE INDEX fleet_fixture_tenant_pending ON fleet_fixture_jobs(environment,tenant_id,status);
CREATE UNIQUE INDEX fleet_fixture_one_active_node ON fleet_fixture_jobs(node_id) WHERE status = 'leased';

CREATE TABLE fleet_fixture_attempts (
  id TEXT PRIMARY KEY,
  job_id TEXT NOT NULL REFERENCES fleet_fixture_jobs(id),
  number INTEGER NOT NULL,
  node_id TEXT NOT NULL REFERENCES fleet_nodes(id),
  slot_id TEXT NOT NULL,
  started_ms INTEGER NOT NULL,
  finished_ms INTEGER,
  outcome TEXT NOT NULL DEFAULT 'leased',
  UNIQUE (job_id, number)
);

CREATE TRIGGER fleet_fixture_claim
AFTER UPDATE OF status ON fleet_fixture_jobs
WHEN OLD.status = 'queued' AND NEW.status = 'leased'
BEGIN
  UPDATE fleet_nodes SET tenant_id = NEW.tenant_id WHERE id = NEW.node_id AND tenant_id IS NULL;
  INSERT INTO fleet_fixture_attempts (id,job_id,number,node_id,slot_id,started_ms)
  VALUES (NEW.attempt_id,NEW.id,NEW.attempt_number,NEW.node_id,NEW.slot_id,NEW.leased_ms);
END;

CREATE TRIGGER fleet_fixture_finish
AFTER UPDATE OF status ON fleet_fixture_jobs
WHEN OLD.status = 'leased' AND NEW.status <> 'leased'
BEGIN
  UPDATE fleet_fixture_attempts
  SET outcome = CASE WHEN NEW.status IN ('queued','exhausted') THEN 'expired' ELSE NEW.status END,
      finished_ms = NEW.finished_ms
  WHERE id = OLD.attempt_id;
END;
