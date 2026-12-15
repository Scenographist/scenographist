-- Retain replay receipts after scene/project deletion, until the owning user is
-- deleted. A replay must never recreate a deliberately deleted workspace.
CREATE TABLE scene_creations (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  request_id TEXT NOT NULL,
  request TEXT NOT NULL,
  project_id TEXT NOT NULL,
  scene_id TEXT NOT NULL,
  take_id TEXT NOT NULL,
  completed INTEGER NOT NULL DEFAULT 0 CHECK (completed IN (0,1)),
  created_at TEXT NOT NULL,
  PRIMARY KEY (user_id, request_id)
);
