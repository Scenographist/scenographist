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
  -- 1 when the user allowed this token to confirm calls that spend credits.
  -- 0 (the default): a paid call waits as a proposal the user approves in the app.
  allow_spending INTEGER NOT NULL DEFAULT 0 CHECK (allow_spending IN (0, 1)),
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

-- Paid tool calls (regenerate) are two-step (#21). The first call stores the
-- planned calls and their credits here and changes nothing; it is applied by
-- the token's second call (allow_spending tokens) or by the user in the app,
-- through the #11 apply service. Calls are tool calls, not scene operations.
CREATE TABLE mcp_proposals (
  id          TEXT PRIMARY KEY,
  user_id     TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  scene_id    TEXT NOT NULL REFERENCES scenes (id) ON DELETE CASCADE,
  token_id    TEXT NOT NULL REFERENCES api_tokens (id) ON DELETE CASCADE,
  client_kind TEXT NOT NULL,
  calls       TEXT NOT NULL,
  rows        TEXT NOT NULL,
  credits     INTEGER NOT NULL,
  revision    INTEGER NOT NULL,
  status      TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','applied','rejected')),
  command_id  TEXT,
  created_at  TEXT NOT NULL DEFAULT (datetime('now')),
  decided_at  TEXT
);
CREATE INDEX idx_mcp_proposals_user ON mcp_proposals (user_id, status, created_at DESC);
