-- Remote MCP server (#21). API tokens are stored as SHA-256 hashes only, like
-- sessions. scene_links records what an external tool last read; applied
-- operations are never stored here (the scene_operations log is the only copy).
CREATE TABLE api_tokens (
  id           TEXT PRIMARY KEY,
  user_id      TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  token_hash   TEXT NOT NULL UNIQUE,
  label        TEXT NOT NULL,
  client_kind  TEXT NOT NULL CHECK (client_kind IN ('blender','unreal','unity','other')),
  scene_id     TEXT REFERENCES scenes (id) ON DELETE CASCADE,
  created_at   TEXT NOT NULL DEFAULT (datetime('now')),
  last_used_at TEXT,
  revoked_at   TEXT
);
CREATE INDEX idx_api_tokens_user ON api_tokens (user_id, created_at DESC);

CREATE TABLE scene_links (
  id              TEXT PRIMARY KEY,
  user_id         TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  scene_id        TEXT NOT NULL REFERENCES scenes (id) ON DELETE CASCADE,
  token_id        TEXT NOT NULL REFERENCES api_tokens (id) ON DELETE CASCADE,
  client_kind     TEXT NOT NULL CHECK (client_kind IN ('blender','unreal','unity','other')),
  last_seen_at    TEXT,
  last_revision   INTEGER NOT NULL DEFAULT 0,
  -- Inbound changes a tool sent that were refused as conflicts, kept so the
  -- Live link tab can show the conflict row. JSON text.
  conflicts       TEXT NOT NULL DEFAULT '[]',
  UNIQUE (token_id, scene_id)
);
CREATE INDEX idx_scene_links_user ON scene_links (user_id, client_kind);
