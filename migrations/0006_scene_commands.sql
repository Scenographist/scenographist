-- Command rail (#11): one row per applied rail command. The operations and
-- their inverses are not stored; the scene's operation log (#3) is the only
-- copy, read at undo time.
CREATE TABLE scene_commands (
  id               TEXT PRIMARY KEY,
  scene_id         TEXT NOT NULL REFERENCES scenes (id) ON DELETE CASCADE,
  user_id          TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  instruction      TEXT NOT NULL,
  batch_revision   INTEGER,
  undo_revision    INTEGER,
  credits_charged  INTEGER NOT NULL DEFAULT 0,
  take_id          TEXT REFERENCES takes (id) ON DELETE SET NULL,
  created_at       TEXT NOT NULL,
  undone_at        TEXT
);
CREATE INDEX scene_commands_scene ON scene_commands (scene_id, created_at);
