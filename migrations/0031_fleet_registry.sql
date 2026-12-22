CREATE TABLE fleet_pools (
  environment TEXT NOT NULL,
  id TEXT NOT NULL,
  site_class TEXT NOT NULL CHECK (site_class IN ('studio', 'dedicated', 'cloud-ephemeral')),
  dispatch_enabled INTEGER NOT NULL DEFAULT 0 CHECK (dispatch_enabled IN (0, 1)),
  PRIMARY KEY (environment, id)
);

CREATE TABLE fleet_enrollment_grants (
  digest TEXT PRIMARY KEY,
  environment TEXT NOT NULL,
  pool_id TEXT NOT NULL,
  expires_ms INTEGER NOT NULL,
  FOREIGN KEY (environment, pool_id) REFERENCES fleet_pools(environment, id)
);

CREATE TABLE fleet_nodes (
  id TEXT PRIMARY KEY,
  environment TEXT NOT NULL,
  pool_id TEXT NOT NULL,
  enrollment_digest TEXT NOT NULL UNIQUE REFERENCES fleet_enrollment_grants(digest),
  display_name TEXT NOT NULL,
  credential_digest TEXT NOT NULL UNIQUE,
  credential_version INTEGER NOT NULL DEFAULT 1,
  credential_expires_ms INTEGER NOT NULL,
  desired_state TEXT NOT NULL DEFAULT 'active' CHECK (desired_state IN ('active', 'draining', 'revoked')),
  heartbeat_sequence INTEGER NOT NULL DEFAULT -1,
  last_seen_ms INTEGER,
  agent_build TEXT NOT NULL,
  slots TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(slots) AND json_type(slots) = 'array'),
  tenant_id TEXT,
  FOREIGN KEY (environment, pool_id) REFERENCES fleet_pools(environment, id)
);

CREATE INDEX fleet_nodes_by_pool ON fleet_nodes(environment, pool_id, id);
