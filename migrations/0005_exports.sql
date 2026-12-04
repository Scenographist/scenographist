-- Handoff packages (#20). One row per package, one per planned file. The scene
-- document is frozen into `snapshot` at creation so every queue message writes
-- from the same state. generation_jobs is not touched (it belongs to #9).
CREATE TABLE export_packages (
  id          TEXT PRIMARY KEY,
  user_id     TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  scene_id    TEXT NOT NULL REFERENCES scenes (id) ON DELETE CASCADE,
  kind        TEXT NOT NULL CHECK (kind IN ('previs','stage','engine','bim')),
  options     TEXT NOT NULL DEFAULT '{}',
  snapshot    TEXT NOT NULL,
  status      TEXT NOT NULL DEFAULT 'queued'
              CHECK (status IN ('queued','running','succeeded','failed')),
  error       TEXT,
  r2_prefix   TEXT NOT NULL,
  created_at  TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at  TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX idx_export_packages_user ON export_packages (user_id, created_at DESC);
CREATE INDEX idx_export_packages_scene ON export_packages (scene_id);

CREATE TABLE export_files (
  id          TEXT PRIMARY KEY,
  package_id  TEXT NOT NULL REFERENCES export_packages (id) ON DELETE CASCADE,
  path        TEXT NOT NULL,
  writer      TEXT NOT NULL,
  size_bytes  INTEGER,
  fidelity    TEXT NOT NULL CHECK (fidelity IN ('exact','visual_only')),
  r2_key      TEXT NOT NULL,
  status      TEXT NOT NULL DEFAULT 'queued'
              CHECK (status IN ('queued','running','succeeded','failed')),
  error       TEXT,
  UNIQUE (package_id, path)
);
CREATE INDEX idx_export_files_package ON export_files (package_id);
