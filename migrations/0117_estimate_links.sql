-- Links that let a recipient open the client copy of one saved estimate
-- (#1097). Off until PACKAGE_SHARING is "on", like package links. Only the
-- hash of a link's secret is stored.
CREATE TABLE estimate_share_grants (
  id                TEXT PRIMARY KEY,
  project_id        TEXT NOT NULL REFERENCES projects (id) ON DELETE CASCADE,
  user_id           TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  -- The SHA-256 of the saved estimate, so a link opens that version and no other.
  estimate_id       TEXT NOT NULL,
  recipient         TEXT NOT NULL,
  token_hash        TEXT NOT NULL UNIQUE,
  password_hash     TEXT,
  expires_at        TEXT NOT NULL,
  revoked_at        TEXT,
  download_count    INTEGER NOT NULL DEFAULT 0,
  last_download_at  TEXT,
  created_at        TEXT NOT NULL
);
CREATE INDEX idx_estimate_share_grants_estimate ON estimate_share_grants (project_id, estimate_id, created_at);
CREATE INDEX idx_estimate_share_grants_revoked ON estimate_share_grants (revoked_at) WHERE revoked_at IS NOT NULL;

-- One row for each download through a link. No address or browser is kept.
CREATE TABLE estimate_downloads (
  id        TEXT PRIMARY KEY,
  grant_id  TEXT NOT NULL REFERENCES estimate_share_grants (id) ON DELETE CASCADE,
  path      TEXT NOT NULL,
  at        TEXT NOT NULL
);
CREATE INDEX idx_estimate_downloads_grant ON estimate_downloads (grant_id, at);
