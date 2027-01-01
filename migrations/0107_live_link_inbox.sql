-- Live link exchange (#1126). A tool's returned changes wait here and alter the
-- scene only when its owner accepts them, through the comparison of #561.
CREATE TABLE live_link_inbox (
  id               TEXT PRIMARY KEY,
  user_id          TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  scene_id         TEXT NOT NULL REFERENCES scenes (id) ON DELETE CASCADE,
  token_id         TEXT NOT NULL REFERENCES api_tokens (id) ON DELETE CASCADE,
  client_kind      TEXT NOT NULL,
  -- The published take the tool worked from.
  take_id          TEXT NOT NULL REFERENCES takes (id) ON DELETE CASCADE,
  return_digest    TEXT NOT NULL,
  document         TEXT NOT NULL,
  status           TEXT NOT NULL DEFAULT 'waiting' CHECK (status IN ('waiting','accepted','rejected')),
  created_at       TEXT NOT NULL,
  decided_at       TEXT,
  applied_revision INTEGER,
  -- The same change sent again is the same row, whatever was decided about it.
  UNIQUE (user_id, scene_id, client_kind, return_digest)
);

-- One record per receiving tool and scene: what the owner last offered it, and
-- what the tool itself reported. A report is the tool's word, not a check.
CREATE TABLE live_link_receivers (
  token_id            TEXT NOT NULL REFERENCES api_tokens (id) ON DELETE CASCADE,
  scene_id            TEXT NOT NULL REFERENCES scenes (id) ON DELETE CASCADE,
  user_id             TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  offered_revision    INTEGER,
  offered_at          TEXT,
  application         TEXT,
  application_version TEXT,
  reported_revision   INTEGER,
  reported_result     TEXT CHECK (reported_result IN ('applied','partly','failed')),
  reported_at         TEXT,
  PRIMARY KEY (token_id, scene_id)
);
