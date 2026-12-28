-- #1287, #1127, #1283: what a connection may do beyond scenes, which
-- application it is, and what a receiving tool said it imported. Additive.

-- Extra permissions, separated by spaces: "projects:write export".
-- Existing connections get none, so nothing they hold grows.
ALTER TABLE api_tokens ADD COLUMN scopes TEXT NOT NULL DEFAULT '';
ALTER TABLE oauth_codes ADD COLUMN scopes TEXT NOT NULL DEFAULT '';

-- The application behind a connection when client_kind cannot say it: its CHECK
-- allows four kinds only and cannot be changed without rebuilding the table.
-- Such rows keep client_kind 'other'. NULL: not known.
ALTER TABLE api_tokens ADD COLUMN application TEXT;

-- One row per connection and publication: the receiving tool read the package
-- and its digest matched. receipt is a Connect exchange receipt; its target
-- stays null until the owner approves a rule for naming the application.
CREATE TABLE publication_acknowledgements (
  id             TEXT PRIMARY KEY,
  user_id        TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  take_id        TEXT NOT NULL REFERENCES takes (id) ON DELETE CASCADE,
  token_id       TEXT NOT NULL REFERENCES api_tokens (id) ON DELETE CASCADE,
  publication_id TEXT NOT NULL,
  digest         TEXT NOT NULL,
  receipt        TEXT NOT NULL,
  created_at     TEXT NOT NULL,
  UNIQUE (token_id, publication_id)
);
CREATE INDEX idx_publication_acknowledgements_take ON publication_acknowledgements (take_id, created_at DESC);
