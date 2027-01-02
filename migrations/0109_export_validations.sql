-- Results of separate checks on handoff packages (#1099). A result belongs to
-- the exact bytes it was made on: it stops counting when either digest changes.
CREATE TABLE export_validations (
  id              TEXT PRIMARY KEY,
  package_id      TEXT NOT NULL REFERENCES export_packages (id) ON DELETE CASCADE,
  path            TEXT NOT NULL,
  file_sha256     TEXT NOT NULL,
  package_sha256  TEXT NOT NULL,
  tool            TEXT NOT NULL,
  tool_version    TEXT NOT NULL,
  result          TEXT NOT NULL CHECK (result IN ('passed','failed')),
  -- What was expected and what the tool saw: [{name, expected, observed}].
  checks          TEXT NOT NULL CHECK (json_valid(checks)),
  report_key      TEXT NOT NULL,
  ran_at          TEXT NOT NULL,
  recorded_at     TEXT NOT NULL
);
CREATE INDEX idx_export_validations_package ON export_validations (package_id, recorded_at);

-- The owner asked for a check. Only then can the registered runner read the package.
CREATE TABLE export_validation_requests (
  package_id    TEXT PRIMARY KEY REFERENCES export_packages (id) ON DELETE CASCADE,
  requested_at  TEXT NOT NULL,
  expires_at    TEXT NOT NULL
);

-- The SHA-256 of a stored file and the R2 upload it was read from, so an
-- unchanged file is not read again to know its digest.
ALTER TABLE export_files ADD COLUMN sha256 TEXT;
ALTER TABLE export_files ADD COLUMN sha256_version TEXT;
