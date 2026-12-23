-- Takes (#10): named snapshots of a scene's JSON in a tree. Assets stay in R2
-- once; a take stores keys only. Current, Approved and the contact-sheet
-- camera live in scene.settings.takes, not here.
CREATE TABLE takes (
  id               TEXT PRIMARY KEY,
  scene_id         TEXT NOT NULL REFERENCES scenes (id) ON DELETE CASCADE,
  user_id          TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  parent_take_id   TEXT REFERENCES takes (id) ON DELETE SET NULL,
  number           INTEGER NOT NULL,
  name             TEXT NOT NULL,
  summary          TEXT NOT NULL,
  snapshot         TEXT NOT NULL,
  scene_revision   INTEGER NOT NULL,
  thumbnail_r2_key TEXT,
  created_at       TEXT NOT NULL
);
CREATE UNIQUE INDEX takes_scene_number ON takes (scene_id, number);
CREATE INDEX takes_scene_created ON takes (scene_id, created_at);
