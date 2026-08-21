-- Initial Scenographist schema for D1.
--
-- Shapes mirror shared/schema.ts, with one deliberate change: every table
-- holding user-owned data carries a user_id foreign key. The Express build had
-- no ownership column at all, which is why every project was globally readable
-- and no amount of middleware could have scoped it.
--
-- D1 is SQLite: no native JSON/array columns, so structured fields
-- (designIntent, spatialConstraints, attachments, outputs, tags) are stored as
-- JSON text and parsed at the edge. Timestamps are ISO-8601 TEXT to match the
-- string timestamps the existing client already renders.

PRAGMA foreign_keys = ON;

CREATE TABLE users (
  id                   TEXT PRIMARY KEY,
  email                TEXT UNIQUE,
  password_hash        TEXT,
  first_name           TEXT,
  last_name            TEXT,
  profile_image_url    TEXT,
  google_id            TEXT UNIQUE,
  twitter_id           TEXT UNIQUE,
  auth_provider        TEXT,
  -- Billing state, authoritative source is the Stripe webhook. The Express
  -- build trusted the client for tier, so Production was free for the asking.
  stripe_customer_id   TEXT UNIQUE,
  subscription_tier    TEXT NOT NULL DEFAULT 'concept'
                       CHECK (subscription_tier IN ('concept','studio','production')),
  subscription_status  TEXT,
  created_at           TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at           TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX idx_users_email ON users (email);
CREATE INDEX idx_users_stripe_customer ON users (stripe_customer_id);

-- Server-side sessions. The session id in the cookie is the primary key; we
-- store only a hash of it so a leaked database row cannot be replayed as a
-- cookie.
CREATE TABLE sessions (
  id           TEXT PRIMARY KEY,
  user_id      TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  expires_at   INTEGER NOT NULL,
  created_at   TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX idx_sessions_user ON sessions (user_id);
CREATE INDEX idx_sessions_expires ON sessions (expires_at);

CREATE TABLE projects (
  id                  TEXT PRIMARY KEY,
  user_id             TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  title               TEXT NOT NULL,
  category            TEXT NOT NULL
                      CHECK (category IN ('set-design','stage-design','film-scenography',
                                          'interior-design','architecture-concept')),
  chat_type           TEXT NOT NULL CHECK (chat_type IN ('concept','studio','production')),
  status              TEXT NOT NULL DEFAULT 'draft'
                      CHECK (status IN ('draft','active','completed')),
  design_intent       TEXT NOT NULL DEFAULT '{}',       -- JSON
  spatial_constraints TEXT NOT NULL DEFAULT '{}',       -- JSON
  instructions        TEXT,
  last_message        TEXT,
  created_at          TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at          TEXT NOT NULL DEFAULT (datetime('now'))
);

-- Listing a user's projects newest-first is the single hottest query.
CREATE INDEX idx_projects_user_updated ON projects (user_id, updated_at DESC);

CREATE TABLE project_chats (
  id          TEXT PRIMARY KEY,
  project_id  TEXT NOT NULL REFERENCES projects (id) ON DELETE CASCADE,
  user_id     TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  title       TEXT NOT NULL,
  created_at  TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at  TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX idx_chats_project_updated ON project_chats (project_id, updated_at DESC);
CREATE INDEX idx_chats_user ON project_chats (user_id);

CREATE TABLE chat_messages (
  id          TEXT PRIMARY KEY,
  chat_id     TEXT NOT NULL REFERENCES project_chats (id) ON DELETE CASCADE,
  project_id  TEXT NOT NULL REFERENCES projects (id) ON DELETE CASCADE,
  user_id     TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  role        TEXT NOT NULL CHECK (role IN ('user','assistant')),
  content     TEXT NOT NULL,
  attachments TEXT,                                     -- JSON array, nullable
  outputs     TEXT,                                     -- JSON array, nullable
  created_at  TEXT NOT NULL DEFAULT (datetime('now'))
);

-- Messages are always read as a chat transcript, oldest-first.
CREATE INDEX idx_messages_chat_created ON chat_messages (chat_id, created_at);

CREATE TABLE project_versions (
  id            TEXT PRIMARY KEY,
  project_id    TEXT NOT NULL REFERENCES projects (id) ON DELETE CASCADE,
  user_id       TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  version       INTEGER NOT NULL,
  model_version TEXT NOT NULL,
  description   TEXT NOT NULL,
  timestamp     TEXT NOT NULL DEFAULT (datetime('now'))
);

-- Also enforces that version numbers can't collide within one project.
CREATE UNIQUE INDEX idx_versions_project_version ON project_versions (project_id, version);

CREATE TABLE sprints (
  id          TEXT PRIMARY KEY,
  user_id     TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  name        TEXT NOT NULL,
  goal        TEXT,
  start_date  TEXT NOT NULL,
  end_date    TEXT NOT NULL,
  status      TEXT NOT NULL DEFAULT 'planning'
              CHECK (status IN ('planning','active','completed')),
  created_at  TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX idx_sprints_user ON sprints (user_id);

CREATE TABLE tasks (
  id           TEXT PRIMARY KEY,
  user_id      TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  project_id   TEXT REFERENCES projects (id) ON DELETE SET NULL,
  sprint_id    TEXT REFERENCES sprints (id) ON DELETE SET NULL,
  title        TEXT NOT NULL,
  description  TEXT NOT NULL DEFAULT '',
  status       TEXT NOT NULL DEFAULT 'backlog'
               CHECK (status IN ('backlog','todo','in-progress','review','done')),
  priority     TEXT NOT NULL DEFAULT 'medium'
               CHECK (priority IN ('low','medium','high','urgent')),
  assignee     TEXT,
  due_date     TEXT,
  tags         TEXT NOT NULL DEFAULT '[]',              -- JSON array
  story_points INTEGER,
  created_at   TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at   TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX idx_tasks_user_updated ON tasks (user_id, updated_at DESC);
CREATE INDEX idx_tasks_project ON tasks (project_id);

-- Generated assets live in R2; this table is the queryable index over them and
-- the job record for long-running (3D) generations.
CREATE TABLE generation_jobs (
  id           TEXT PRIMARY KEY,
  user_id      TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  project_id   TEXT REFERENCES projects (id) ON DELETE CASCADE,
  chat_id      TEXT REFERENCES project_chats (id) ON DELETE SET NULL,
  mode         TEXT NOT NULL CHECK (mode IN ('Image','Video','3D','CAD')),
  status       TEXT NOT NULL DEFAULT 'queued'
               CHECK (status IN ('queued','running','succeeded','failed')),
  prompt       TEXT NOT NULL,
  refined_prompt TEXT,
  provider     TEXT,
  provider_job_id TEXT,
  r2_key       TEXT,
  error        TEXT,
  created_at   TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at   TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX idx_jobs_user_created ON generation_jobs (user_id, created_at DESC);
CREATE INDEX idx_jobs_project ON generation_jobs (project_id);
CREATE INDEX idx_jobs_provider ON generation_jobs (provider, provider_job_id);
