-- Sounds of a project (#1113). One row per uploaded version of a stem. The bytes
-- are a project file named by sha256. rights is the owner's statement, as JSON;
-- a version is released only with one, and withdrawing it is final.
CREATE TABLE sound_stem_versions (
  project_id      TEXT NOT NULL REFERENCES projects (id) ON DELETE CASCADE,
  user_id         TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  asset_id        TEXT NOT NULL,
  version         INTEGER NOT NULL CHECK (version > 0),
  name            TEXT NOT NULL,
  sha256          TEXT NOT NULL,
  byte_length     INTEGER NOT NULL CHECK (byte_length > 0),
  sample_rate     INTEGER NOT NULL CHECK (sample_rate > 0),
  channels        INTEGER NOT NULL CHECK (channels IN (1, 2)),
  frames          INTEGER NOT NULL CHECK (frames > 0),
  bits_per_sample INTEGER NOT NULL,
  rights          TEXT,
  created_at      TEXT NOT NULL,
  released_at     TEXT,
  withdrawn_at    TEXT,
  CHECK (released_at IS NULL OR rights IS NOT NULL),
  PRIMARY KEY (project_id, asset_id, version)
);
-- The same bytes are one stem of a project until they are withdrawn.
CREATE UNIQUE INDEX idx_sound_stem_versions_bytes ON sound_stem_versions (project_id, sha256) WHERE withdrawn_at IS NULL;
