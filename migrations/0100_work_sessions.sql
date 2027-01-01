-- Work sessions (#1368, #1405). The row is only the list: the conversation is in
-- the WorkSession Durable Object. Not the `sessions` table, which holds sign-ins.
-- Additive: an existing chat reads as origin 'chat', and the Worker that runs
-- before this migration keeps writing such rows.
ALTER TABLE project_chats ADD COLUMN scene_id TEXT REFERENCES scenes (id) ON DELETE SET NULL;
ALTER TABLE project_chats ADD COLUMN origin TEXT NOT NULL DEFAULT 'chat';
-- 'active', 'archived', or 'starting' until its private storage exists.
ALTER TABLE project_chats ADD COLUMN state TEXT NOT NULL DEFAULT 'active';
-- The session a fork was copied from. No reference: the copy outlives it.
ALTER TABLE project_chats ADD COLUMN parent_id TEXT;
-- 1 while a proposal waits for a decision.
ALTER TABLE project_chats ADD COLUMN waiting INTEGER NOT NULL DEFAULT 0;
CREATE INDEX project_chats_newest ON project_chats (user_id, updated_at DESC, id DESC);
CREATE INDEX project_chats_scene ON project_chats (scene_id);
-- The work session a change was applied from. No reference: the change outlives it.
ALTER TABLE scene_commands ADD COLUMN session_id TEXT;
