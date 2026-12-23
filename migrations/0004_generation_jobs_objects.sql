-- Dress mode (#9): rebuild generation_jobs once so a job can belong to a scene
-- object. The mode CHECK cannot be altered in place, so the table is copied.
-- kind is text validated in code (no CHECK), so later issues add kinds
-- ('world', ...) without another rebuild. No other issue adds columns here.
PRAGMA defer_foreign_keys = true;

CREATE TABLE generation_jobs_next (
  id              TEXT PRIMARY KEY,
  user_id         TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  project_id      TEXT REFERENCES projects (id) ON DELETE CASCADE,
  chat_id         TEXT REFERENCES project_chats (id) ON DELETE SET NULL,
  kind            TEXT NOT NULL DEFAULT 'prompt',
  mode            TEXT CHECK (mode IS NULL OR mode IN ('Image','Video','3D','CAD')),
  status          TEXT NOT NULL DEFAULT 'queued'
                  CHECK (status IN ('queued','running','succeeded','failed')),
  prompt          TEXT NOT NULL,
  refined_prompt  TEXT,
  provider        TEXT,
  provider_job_id TEXT,
  r2_key          TEXT,
  error           TEXT,
  scene_id        TEXT REFERENCES scenes (id) ON DELETE SET NULL,
  object_id       TEXT,
  quality         TEXT CHECK (quality IS NULL OR quality IN ('draft','final')),
  cost_credits    REAL,
  superseded_by   TEXT,
  candidate_index INTEGER,
  batch_id        TEXT,
  progress        INTEGER NOT NULL DEFAULT 0,
  thumbnail_key   TEXT,
  triangle_count  INTEGER,
  bbox_width      REAL,
  bbox_depth      REAL,
  bbox_height     REAL,
  started_at      TEXT,
  finished_at     TEXT,
  request_json    TEXT,
  output_keys     TEXT NOT NULL DEFAULT '[]',
  created_at      TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at      TEXT NOT NULL DEFAULT (datetime('now'))
);

INSERT INTO generation_jobs_next (
  id, user_id, project_id, chat_id, kind, mode, status, prompt, refined_prompt,
  provider, provider_job_id, r2_key, error, output_keys, created_at, updated_at
)
SELECT
  id, user_id, project_id, chat_id, 'prompt', mode, status, prompt, refined_prompt,
  provider, provider_job_id, r2_key, error,
  CASE WHEN r2_key IS NULL THEN '[]' ELSE json_array(r2_key) END,
  created_at, updated_at
FROM generation_jobs;

DROP TABLE generation_jobs;
ALTER TABLE generation_jobs_next RENAME TO generation_jobs;

CREATE INDEX idx_jobs_user_created ON generation_jobs (user_id, created_at DESC);
CREATE INDEX idx_jobs_project ON generation_jobs (project_id);
CREATE INDEX idx_jobs_provider ON generation_jobs (provider, provider_job_id);
CREATE INDEX idx_jobs_scene_object ON generation_jobs (scene_id, object_id);
CREATE INDEX idx_jobs_user_status ON generation_jobs (user_id, status);
