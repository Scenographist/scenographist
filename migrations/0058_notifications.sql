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
