-- #844. One row per recovery link sent. Only a hash of the link's token is kept,
-- so a leaked row cannot be used. Rows are deleted an hour after they were made.
CREATE TABLE password_resets (
  id          TEXT PRIMARY KEY,
  user_id     TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  created_at  INTEGER NOT NULL,
  expires_at  INTEGER NOT NULL,
  used_at     INTEGER
);

CREATE INDEX idx_password_resets_user ON password_resets (user_id, created_at);
CREATE INDEX idx_password_resets_created ON password_resets (created_at);
