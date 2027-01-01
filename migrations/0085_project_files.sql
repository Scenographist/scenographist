-- An index of the files under each project's R2 prefix. R2 stays the source of
-- truth: a file missing here is added when its project is next reconciled.
CREATE TABLE project_files (
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  id TEXT NOT NULL,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  content_type TEXT NOT NULL,
  size INTEGER NOT NULL,
  origin TEXT NOT NULL CHECK (origin IN ('upload','markup','sketch','chat-attachment','generated','import')),
  source_file_id TEXT,
  thumbnail INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  PRIMARY KEY (project_id, id)
);
CREATE INDEX project_files_recent ON project_files(project_id, created_at DESC, id);
-- When this project's index last matched R2. NULL: never, so the next list does it.
ALTER TABLE projects ADD COLUMN files_indexed_at TEXT;
