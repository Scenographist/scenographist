-- Versioned connectors (#1124, #1125). Speckle import is the first; it is off
-- unless SPECKLE_IMPORT_ENABLED is "on". See docs/speckle-import.md.
--
-- token_ciphertext is a read-only access token, encrypted by the Worker
-- (worker/lib/token-box.ts). It is never returned, and revoking clears it.
CREATE TABLE connector_connections (
  id               TEXT PRIMARY KEY,
  user_id          TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  connector        TEXT NOT NULL CHECK (connector IN ('speckle')),
  label            TEXT NOT NULL,
  host             TEXT NOT NULL,
  -- Null: every project, or every scene of the project.
  project_id       TEXT REFERENCES projects (id) ON DELETE CASCADE,
  scene_id         TEXT REFERENCES scenes (id) ON DELETE CASCADE,
  token_ciphertext TEXT,
  created_at       TEXT NOT NULL,
  expires_at       TEXT,
  revoked_at       TEXT
);
CREATE INDEX idx_connector_connections_user ON connector_connections (user_id, created_at DESC);

-- What an accepted preview would write. Taken once: reading it deletes it.
CREATE TABLE connector_previews (
  id            TEXT PRIMARY KEY,
  user_id       TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  connection_id TEXT NOT NULL REFERENCES connector_connections (id) ON DELETE CASCADE,
  scene_id      TEXT NOT NULL REFERENCES scenes (id) ON DELETE CASCADE,
  plan          TEXT NOT NULL,
  expires_at    TEXT NOT NULL
);
CREATE INDEX idx_connector_previews_scene ON connector_previews (user_id, connection_id, scene_id);
CREATE INDEX idx_connector_previews_expiry ON connector_previews (expires_at);

-- One connect/v1 receipt per exchange. Never changed after it is written.
CREATE TABLE connector_receipts (
  exchange_id   TEXT PRIMARY KEY,
  user_id       TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  connection_id TEXT NOT NULL REFERENCES connector_connections (id) ON DELETE CASCADE,
  scene_id      TEXT REFERENCES scenes (id) ON DELETE CASCADE,
  status        TEXT NOT NULL CHECK (status IN ('applied','unchanged','refused')),
  receipt       TEXT NOT NULL,
  at            TEXT NOT NULL
);
CREATE INDEX idx_connector_receipts_connection ON connector_receipts (connection_id, at DESC);
