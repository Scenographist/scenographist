-- Build sheets (#24). Lengths are metres. One piece per scene object.
CREATE TABLE build_pieces (
  id           TEXT PRIMARY KEY,
  user_id      TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  scene_id     TEXT NOT NULL REFERENCES scenes (id) ON DELETE CASCADE,
  object_id    TEXT NOT NULL,
  template     TEXT NOT NULL,
  params       TEXT NOT NULL,
  source_kind  TEXT NOT NULL CHECK (source_kind IN ('template','cad_provider')),
  source_text  TEXT NOT NULL,
  fidelity     TEXT NOT NULL CHECK (fidelity IN ('exact','visual_only')),
  step_r2_key  TEXT,
  job_id       TEXT,
  status       TEXT NOT NULL DEFAULT 'ready' CHECK (status IN ('ready','working','failed')),
  created_at   TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at   TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (scene_id, object_id)
);
CREATE INDEX idx_build_pieces_user ON build_pieces (user_id);

CREATE TABLE build_parts (
  piece_id     TEXT NOT NULL REFERENCES build_pieces (id) ON DELETE CASCADE,
  part_no      INTEGER NOT NULL,
  name         TEXT NOT NULL,
  quantity     INTEGER NOT NULL,
  length_m     REAL NOT NULL,
  width_m      REAL NOT NULL,
  thickness_m  REAL NOT NULL,
  material     TEXT NOT NULL,
  notes        TEXT NOT NULL DEFAULT '',
  PRIMARY KEY (piece_id, part_no)
);

CREATE TABLE build_dimension_checks (
  piece_id     TEXT NOT NULL REFERENCES build_pieces (id) ON DELETE CASCADE,
  dim_key      TEXT NOT NULL,
  value_m      REAL NOT NULL,
  checked      INTEGER NOT NULL DEFAULT 0,
  checked_by   TEXT REFERENCES users (id) ON DELETE SET NULL,
  checked_at   TEXT,
  PRIMARY KEY (piece_id, dim_key)
);
