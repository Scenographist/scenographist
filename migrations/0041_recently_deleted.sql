-- Deleted projects and scenes stay recoverable for 30 days (#353, #362).
-- Additive: a null deleted_at is a live row, so the Worker that runs before
-- this migration and the one that runs after it read the same rows.
ALTER TABLE projects ADD COLUMN deleted_at TEXT;
ALTER TABLE scenes ADD COLUMN deleted_at TEXT;
-- 1 when the scene went with its project, so restoring the project brings back
-- those scenes and not one the person had deleted before.
ALTER TABLE scenes ADD COLUMN deleted_with_project INTEGER NOT NULL DEFAULT 0;
CREATE INDEX projects_deleted ON projects(deleted_at) WHERE deleted_at IS NOT NULL;
CREATE INDEX scenes_deleted ON scenes(deleted_at) WHERE deleted_at IS NOT NULL;
