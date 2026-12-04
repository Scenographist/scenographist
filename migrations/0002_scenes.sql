CREATE TABLE scenes (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  discipline TEXT NOT NULL CHECK (discipline IN ('stage','film','game','architecture','interior')),
  bounds TEXT NOT NULL,
  graph TEXT NOT NULL,
  revision INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX scenes_user_updated ON scenes(user_id, updated_at DESC);
CREATE INDEX scenes_project ON scenes(project_id);
-- Log and snapshot share a D1 transaction; DO storage is a recoverable cache.
CREATE TABLE scene_operations (
  scene_id TEXT NOT NULL REFERENCES scenes(id) ON DELETE CASCADE,
  revision INTEGER NOT NULL,
  entry TEXT NOT NULL,
  PRIMARY KEY (scene_id, revision)
);
