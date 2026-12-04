-- Review links (#19). A link points at one take (#10); the take's snapshot is
-- what reviewers see, so the link stores no copy of the scene. Only the
-- SHA-256 of the token is stored, as for sessions.
CREATE TABLE review_links (
  id             TEXT PRIMARY KEY,
  user_id        TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  scene_id       TEXT NOT NULL REFERENCES scenes (id) ON DELETE CASCADE,
  take_id        TEXT NOT NULL REFERENCES takes (id) ON DELETE CASCADE,
  take_name      TEXT NOT NULL,
  scene_revision INTEGER NOT NULL,
  token_hash     TEXT NOT NULL UNIQUE,
  access         TEXT NOT NULL CHECK (access IN ('view','comment')),
  expires_at     TEXT,
  password_hash  TEXT,
  visit_count    INTEGER NOT NULL DEFAULT 0,
  last_opened_at TEXT,
  revoked_at     TEXT,
  created_at     TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX idx_review_links_user ON review_links (user_id, created_at DESC);
CREATE INDEX idx_review_links_scene ON review_links (scene_id);

-- Named camera stops. A stop with a take id belongs to that take; a stop with
-- no take id applies to every take of the scene. Film-lens cameras (#15) in
-- the take are offered as further stops without being stored here.
CREATE TABLE review_viewpoints (
  id          TEXT PRIMARY KEY,
  user_id     TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  scene_id    TEXT NOT NULL REFERENCES scenes (id) ON DELETE CASCADE,
  take_id     TEXT REFERENCES takes (id) ON DELETE CASCADE,
  name        TEXT NOT NULL,
  position_x  REAL NOT NULL, position_y REAL NOT NULL, position_z REAL NOT NULL,
  target_x    REAL NOT NULL, target_y   REAL NOT NULL, target_z   REAL NOT NULL,
  fov         REAL,
  sort_order  INTEGER NOT NULL DEFAULT 0,
  created_at  TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX idx_review_viewpoints_scene ON review_viewpoints (scene_id, sort_order);

CREATE TABLE review_comments (
  id           TEXT PRIMARY KEY,
  link_id      TEXT NOT NULL REFERENCES review_links (id) ON DELETE CASCADE,
  user_id      TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  scene_id     TEXT NOT NULL REFERENCES scenes (id) ON DELETE CASCADE,
  take_id      TEXT,
  object_id    TEXT,
  anchor_x     REAL, anchor_y REAL, anchor_z REAL,
  pin_number   INTEGER,
  parent_id    TEXT REFERENCES review_comments (id) ON DELETE CASCADE,
  author_name  TEXT NOT NULL,
  body         TEXT NOT NULL,
  resolved_at  TEXT,
  created_at   TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX idx_review_comments_link ON review_comments (link_id, created_at);
CREATE INDEX idx_review_comments_scene ON review_comments (scene_id, resolved_at);

CREATE TABLE review_decisions (
  id            TEXT PRIMARY KEY,
  link_id       TEXT NOT NULL REFERENCES review_links (id) ON DELETE CASCADE,
  user_id       TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  scene_id      TEXT NOT NULL REFERENCES scenes (id) ON DELETE CASCADE,
  take_id       TEXT,
  decision      TEXT NOT NULL CHECK (decision IN ('approved','changes_requested')),
  note          TEXT,
  reviewer_name TEXT NOT NULL,
  created_at    TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX idx_review_decisions_scene ON review_decisions (scene_id, created_at DESC);
CREATE INDEX idx_review_decisions_link ON review_decisions (link_id);
