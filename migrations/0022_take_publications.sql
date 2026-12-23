-- Take publications (#316). One sealed publication per frozen take, stored once.
-- The bytes are copied from the take's engine package into R2 under r2_prefix
-- (publication.json, receipt.json, files/<path>), so a retry or a second
-- publish serves what was first stored and never renders or seals again.
-- receipt is the one Connect `frozen-takes` receipt; its target stays null
-- unless the owner approves a rule for naming a receiving application.
CREATE TABLE take_publications (
  take_id        TEXT PRIMARY KEY REFERENCES takes (id) ON DELETE CASCADE,
  user_id        TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  scene_id       TEXT NOT NULL REFERENCES scenes (id) ON DELETE CASCADE,
  publication_id TEXT NOT NULL,
  digest         TEXT NOT NULL,
  manifest       TEXT NOT NULL,
  package_id     TEXT NOT NULL,
  r2_prefix      TEXT NOT NULL,
  receipt        TEXT NOT NULL,
  created_at     TEXT NOT NULL
);
CREATE INDEX idx_take_publications_user ON take_publications (user_id, created_at DESC);
