-- Links that let a recipient download one package (#1096). Off until
-- PACKAGE_SHARING is "on". Only the hash of a link's secret is stored.
CREATE TABLE package_share_grants (
  id                TEXT PRIMARY KEY,
  package_id        TEXT NOT NULL REFERENCES export_packages (id) ON DELETE CASCADE,
  user_id           TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  -- The receipt it stands on: the link stops when that receipt is revoked or no longer matches the files.
  receipt           INTEGER NOT NULL,
  receipt_digest    TEXT NOT NULL,
  recipient         TEXT NOT NULL,
  token_hash        TEXT NOT NULL UNIQUE,
  password_hash     TEXT,
  expires_at        TEXT NOT NULL,
  revoked_at        TEXT,
  download_count    INTEGER NOT NULL DEFAULT 0,
  last_download_at  TEXT,
  created_at        TEXT NOT NULL
);
CREATE INDEX idx_package_share_grants_package ON package_share_grants (package_id, created_at);
CREATE INDEX idx_package_share_grants_revoked ON package_share_grants (revoked_at) WHERE revoked_at IS NOT NULL;

-- One row for each download through a link. No address or browser is kept.
CREATE TABLE package_downloads (
  id          TEXT PRIMARY KEY,
  grant_id    TEXT NOT NULL REFERENCES package_share_grants (id) ON DELETE CASCADE,
  package_id  TEXT NOT NULL REFERENCES export_packages (id) ON DELETE CASCADE,
  -- Null for the whole package as a ZIP.
  path        TEXT,
  at          TEXT NOT NULL
);
CREATE INDEX idx_package_downloads_grant ON package_downloads (grant_id, at);

-- An index of the receipts and claims stored beside each package (#1097), so
-- they can be listed for a project and found by digest. The stored files are
-- the record; these rows can be built again from them.
CREATE TABLE package_receipts (
  package_id     TEXT NOT NULL REFERENCES export_packages (id) ON DELETE CASCADE,
  sequence       INTEGER NOT NULL,
  digest         TEXT NOT NULL,
  recipient      TEXT NOT NULL,
  purpose        TEXT NOT NULL,
  issued_at      TEXT NOT NULL,
  file_digests   TEXT NOT NULL CHECK (json_valid(file_digests)),
  revoked_at     TEXT,
  PRIMARY KEY (package_id, sequence)
);
CREATE INDEX idx_package_receipts_digest ON package_receipts (digest);
CREATE TABLE package_receipt_claims (
  package_id   TEXT NOT NULL REFERENCES export_packages (id) ON DELETE CASCADE,
  sequence     INTEGER NOT NULL,
  number       INTEGER NOT NULL,
  source       TEXT NOT NULL CHECK (source IN ('owner','recipient')),
  aspect       TEXT NOT NULL,
  result       TEXT NOT NULL,
  recorded_at  TEXT NOT NULL,
  PRIMARY KEY (package_id, sequence, number)
);
-- Null until the package's receipts are in the tables above.
ALTER TABLE export_packages ADD COLUMN receipts_indexed_at TEXT;

-- Estimates taken off a project's list (#1097). The estimate itself is kept.
CREATE TABLE project_estimate_archives (
  project_id   TEXT NOT NULL REFERENCES projects (id) ON DELETE CASCADE,
  estimate_id  TEXT NOT NULL,
  archived_at  TEXT NOT NULL,
  PRIMARY KEY (project_id, estimate_id)
);
