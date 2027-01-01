-- #1090: the signed-in owner replies in a reviewer's thread as themselves. NULL
-- for everything a reviewer wrote through a link; older Workers ignore it.
ALTER TABLE review_comments ADD COLUMN author_user_id TEXT REFERENCES users (id) ON DELETE SET NULL;

-- #1091: the owner's own comments on a saved take, without a review link.
-- review_comments.link_id is NOT NULL and SQLite cannot drop that in place, so
-- these have a table of their own. Every reviewer read asks review_comments for
-- one link_id, so nothing here can reach a reviewer, whichever Worker runs.
CREATE TABLE review_take_comments (
  id                 TEXT PRIMARY KEY,
  user_id            TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  scene_id           TEXT NOT NULL REFERENCES scenes (id) ON DELETE CASCADE,
  take_id            TEXT NOT NULL REFERENCES takes (id) ON DELETE CASCADE,
  parent_id          TEXT REFERENCES review_take_comments (id) ON DELETE CASCADE,
  author_user_id     TEXT REFERENCES users (id) ON DELETE SET NULL,
  author_name        TEXT NOT NULL,
  body               TEXT NOT NULL,
  object_id          TEXT,
  anchor_x           REAL, anchor_y REAL, anchor_z REAL,
  stop_id            TEXT,
  cue_id             TEXT,
  cue_tick           INTEGER,
  cue_scene_revision INTEGER,
  cue_rate_num       INTEGER,
  cue_rate_den       INTEGER,
  operation_id       TEXT,
  resolved_at        TEXT,
  created_at         TEXT NOT NULL
);
CREATE INDEX idx_review_take_comments_scene ON review_take_comments (scene_id, created_at);
CREATE UNIQUE INDEX idx_review_take_comments_operation
  ON review_take_comments (take_id, operation_id) WHERE operation_id IS NOT NULL;

-- #1093: notices for the account that owns the scene, kept until read so a
-- person who was away still finds them. Only ids are stored: the words are read
-- from the records themselves. seq only ever grows, so it is a safe "since".
CREATE TABLE notifications (
  seq        INTEGER PRIMARY KEY AUTOINCREMENT,
  id         TEXT NOT NULL UNIQUE,
  user_id    TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  kind       TEXT NOT NULL,
  scene_id   TEXT REFERENCES scenes (id) ON DELETE CASCADE,
  take_id    TEXT REFERENCES takes (id) ON DELETE SET NULL,
  -- The comment, decision, job or invoice the notice is about.
  subject_id TEXT,
  event_key  TEXT NOT NULL,
  created_at TEXT NOT NULL,
  read_at    TEXT,
  UNIQUE (user_id, event_key)
);
CREATE INDEX idx_notifications_user ON notifications (user_id, seq);
CREATE INDEX idx_notifications_unread ON notifications (user_id) WHERE read_at IS NULL;
