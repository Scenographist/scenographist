-- #545, #546, #551: private evidence of one project. Not the public Knowledge pages.
-- A source is a project file and the files that later replaced it.
CREATE TABLE evidence_sources (
  id         TEXT PRIMARY KEY,
  user_id    TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  project_id TEXT NOT NULL REFERENCES projects (id) ON DELETE CASCADE,
  name       TEXT NOT NULL,
  version    INTEGER NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX idx_evidence_sources_project ON evidence_sources (project_id, created_at DESC, id);

CREATE TABLE evidence_versions (
  source_id  TEXT NOT NULL REFERENCES evidence_sources (id) ON DELETE CASCADE,
  version    INTEGER NOT NULL,
  -- The project file: the SHA-256 of its bytes.
  file_id    TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (source_id, version)
);

-- What a person or a tool read in one version, with the brief's own assertion model.
CREATE TABLE evidence_items (
  id           TEXT PRIMARY KEY,
  user_id      TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  project_id   TEXT NOT NULL REFERENCES projects (id) ON DELETE CASCADE,
  source_id    TEXT NOT NULL REFERENCES evidence_sources (id) ON DELETE CASCADE,
  version      INTEGER NOT NULL,
  body         TEXT NOT NULL,
  decision     TEXT NOT NULL,
  status       TEXT NOT NULL,
  rationale    TEXT,
  revision     INTEGER NOT NULL,
  corrects     TEXT,
  corrected_by TEXT,
  -- What a search reads: the words, their source's name and the decision, in lower case.
  search       TEXT NOT NULL,
  operation_id TEXT NOT NULL,
  created_at   TEXT NOT NULL,
  updated_at   TEXT NOT NULL,
  UNIQUE (project_id, operation_id)
);
CREATE INDEX idx_evidence_items_project ON evidence_items (project_id, status, updated_at DESC, id);
CREATE INDEX idx_evidence_items_source ON evidence_items (source_id, version);

-- Every decision is kept. The newest one for the same version and use counts.
CREATE TABLE evidence_approvals (
  seq        INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id    TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  source_id  TEXT NOT NULL REFERENCES evidence_sources (id) ON DELETE CASCADE,
  version    INTEGER NOT NULL,
  purpose    TEXT NOT NULL,
  audience   TEXT NOT NULL,
  venue      TEXT NOT NULL,
  outcome    TEXT NOT NULL,
  expires_at INTEGER,
  note       TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX idx_evidence_approvals_source ON evidence_approvals (source_id, version, seq);

-- The sources one conversation may use, each at the version somebody chose.
CREATE TABLE evidence_pins (
  chat_id   TEXT NOT NULL REFERENCES project_chats (id) ON DELETE CASCADE,
  source_id TEXT NOT NULL REFERENCES evidence_sources (id) ON DELETE CASCADE,
  version   INTEGER NOT NULL,
  PRIMARY KEY (chat_id, source_id)
);
