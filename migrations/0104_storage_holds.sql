-- #1119. Room set aside for uploads that are being written, so that several at
-- once cannot pass an account's storage limit together. A row lives as long as
-- one upload; one left by an interruption stops counting at expires_at.
CREATE TABLE storage_holds (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  bytes      INTEGER NOT NULL CHECK (bytes >= 0),
  expires_at INTEGER NOT NULL
);
CREATE INDEX idx_storage_holds_user ON storage_holds (user_id, id);
