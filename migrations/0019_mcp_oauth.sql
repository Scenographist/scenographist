-- #142: delegated OAuth for the MCP endpoint. Additive only.
--
-- An OAuth grant is one api_tokens row, like an app-issued token, so the
-- bearer check, the Connect list and DELETE /api/tokens/:id apply unchanged.
-- token_hash holds the grant's current access token; a refresh replaces it.
ALTER TABLE api_tokens ADD COLUMN expires_at TEXT;
-- The client the user approved (a Client ID Metadata Document URL or a
-- registered client id). NULL for app-issued tokens.
ALTER TABLE api_tokens ADD COLUMN oauth_client_id TEXT;
-- The resource (RFC 8707) the access token is bound to: this server's MCP
-- endpoint. A token is refused anywhere else.
ALTER TABLE api_tokens ADD COLUMN oauth_resource TEXT;

-- Dynamic Client Registration (RFC 7591), kept for clients that do not use
-- Client ID Metadata Documents. Public clients only: no secret is issued.
CREATE TABLE oauth_clients (
  id            TEXT PRIMARY KEY,
  client_name   TEXT NOT NULL,
  redirect_uris TEXT NOT NULL,
  created_at    TEXT NOT NULL
);

-- Authorization codes: hashed, single use, short lived.
CREATE TABLE oauth_codes (
  code_hash      TEXT PRIMARY KEY,
  user_id        TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  client_id      TEXT NOT NULL,
  -- Shown as the grant's label in Connect.
  client_name    TEXT NOT NULL,
  redirect_uri   TEXT NOT NULL,
  code_challenge TEXT NOT NULL,
  resource       TEXT NOT NULL,
  access         TEXT NOT NULL CHECK (access IN ('read', 'write')),
  project_id     TEXT REFERENCES projects (id) ON DELETE CASCADE,
  expires_at     TEXT NOT NULL,
  used_at        TEXT,
  -- The grant the code was exchanged for, revoked if the code is replayed.
  token_id       TEXT REFERENCES api_tokens (id) ON DELETE CASCADE
);

-- Refresh tokens: hashed, rotated on every use. Presenting a used one
-- revokes its grant (OAuth 2.1 section 4.3.1).
CREATE TABLE oauth_refresh_tokens (
  token_hash TEXT PRIMARY KEY,
  token_id   TEXT NOT NULL REFERENCES api_tokens (id) ON DELETE CASCADE,
  expires_at TEXT NOT NULL,
  used_at    TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX idx_oauth_refresh_grant ON oauth_refresh_tokens (token_id);

-- Outcomes only: never a token, code, verifier, redirect query or IP.
CREATE TABLE oauth_audit (
  id        TEXT PRIMARY KEY,
  at        TEXT NOT NULL,
  user_id   TEXT REFERENCES users (id) ON DELETE CASCADE,
  client_id TEXT,
  token_id  TEXT,
  event     TEXT NOT NULL,
  outcome   TEXT NOT NULL CHECK (outcome IN ('granted', 'refused')),
  reason    TEXT
);
CREATE INDEX idx_oauth_audit_user ON oauth_audit (user_id, at DESC);
