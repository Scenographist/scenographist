-- #142: per-token access and project scope for MCP tokens. Additive.
-- Existing tokens keep working: they default to write on every scene they
-- already reached. A read token can call only list_scenes, get_scene,
-- get_object and changes_since. A project-scoped token reaches only that
-- project's scenes. Rollback: the previous Worker ignores both columns.
ALTER TABLE api_tokens ADD COLUMN access TEXT NOT NULL DEFAULT 'write'
  CHECK (access IN ('read','write'));
ALTER TABLE api_tokens ADD COLUMN project_id TEXT REFERENCES projects (id) ON DELETE CASCADE;
