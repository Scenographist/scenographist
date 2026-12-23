-- #159: blocked, interrupted and cancelled job statuses, each with a reason.
-- The status CHECK from 0004 cannot be altered in place, so the table is
-- copied once more with every existing column and value kept as it is. The
-- reason lives in its own nullable column; error keeps provider failures.
-- Rollback: the previous Worker never writes the new statuses and reads only
-- the old columns; existing rows keep their values.
PRAGMA defer_foreign_keys = true;

CREATE TABLE generation_jobs_next (
  id              TEXT PRIMARY KEY,
  user_id         TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  project_id      TEXT REFERENCES projects (id) ON DELETE CASCADE,
  chat_id         TEXT REFERENCES project_chats (id) ON DELETE SET NULL,
  kind            TEXT NOT NULL DEFAULT 'prompt',
  mode            TEXT CHECK (mode IS NULL OR mode IN ('Image','Video','3D','CAD')),
  status          TEXT NOT NULL DEFAULT 'queued'
                  CHECK (status IN ('queued','running','succeeded','failed','blocked','interrupted','cancelled')),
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
  updated_at      TEXT NOT NULL DEFAULT (datetime('now')),
  dedupe_key      TEXT,
  retry_of        TEXT,
  status_reason   TEXT
);

INSERT INTO generation_jobs_next (
  id, user_id, project_id, chat_id, kind, mode, status, prompt, refined_prompt,
  provider, provider_job_id, r2_key, error, scene_id, object_id, quality,
  cost_credits, superseded_by, candidate_index, batch_id, progress,
  thumbnail_key, triangle_count, bbox_width, bbox_depth, bbox_height,
  started_at, finished_at, request_json, output_keys, created_at, updated_at,
  dedupe_key, retry_of
)
SELECT
  id, user_id, project_id, chat_id, kind, mode, status, prompt, refined_prompt,
  provider, provider_job_id, r2_key, error, scene_id, object_id, quality,
  cost_credits, superseded_by, candidate_index, batch_id, progress,
  thumbnail_key, triangle_count, bbox_width, bbox_depth, bbox_height,
  started_at, finished_at, request_json, output_keys, created_at, updated_at,
  dedupe_key, retry_of
FROM generation_jobs;

DROP TABLE generation_jobs;
ALTER TABLE generation_jobs_next RENAME TO generation_jobs;

CREATE INDEX idx_jobs_user_created ON generation_jobs (user_id, created_at DESC);
CREATE INDEX idx_jobs_project ON generation_jobs (project_id);
CREATE INDEX idx_jobs_provider ON generation_jobs (provider, provider_job_id);
CREATE INDEX idx_jobs_scene_object ON generation_jobs (scene_id, object_id);
CREATE INDEX idx_jobs_user_status ON generation_jobs (user_id, status);
CREATE UNIQUE INDEX idx_jobs_active_segmentation_key ON generation_jobs(dedupe_key)
WHERE dedupe_key IS NOT NULL AND kind = 'segmentation' AND status IN ('queued','running');
CREATE UNIQUE INDEX idx_jobs_retry_of ON generation_jobs(retry_of) WHERE retry_of IS NOT NULL;
