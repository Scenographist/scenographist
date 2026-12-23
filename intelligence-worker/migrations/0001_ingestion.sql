-- SCENO-INT-19 (#599): the tables the ingestion API writes in INTEL_DB
-- (sceno-intel-metadata). #600 owns the rest of the metadata schema and the
-- outbox; it adds tables, and does not change these without a new migration.

-- Nonces claimed by signed requests. The primary key makes a claim atomic:
-- of two copies of one request, exactly one INSERT changes a row. Rows may be
-- deleted once expires_at (unix seconds) has passed; a replay after that is
-- refused as expired by its timestamp.
CREATE TABLE ingestion_nonces (
  key_id     TEXT    NOT NULL,
  nonce      TEXT    NOT NULL,
  expires_at INTEGER NOT NULL,
  PRIMARY KEY (key_id, nonce)
) WITHOUT ROWID;
CREATE INDEX ingestion_nonces_expiry ON ingestion_nonces (expires_at);

-- The kill switch (resource plan killSwitch). One row; a missing row counts
-- as engaged. It starts engaged. The ingestion API only ever sets engaged = 1;
-- release (engaged = 0) is the owner's, after an interactive sign-in.
-- alerted records that the owner was told of the current engagement: an
-- engage from released sets it to 0, and it becomes 1 only after an alert was
-- sent, so a lost alert is sent again by the next kill-switch request. The
-- initial engaged state is not an incident and starts as alerted.
-- engagement counts engagements, so an alert is marked against the one it
-- was sent for and never against a later one.
CREATE TABLE kill_switch (
  id          INTEGER PRIMARY KEY CHECK (id = 1),
  engaged     INTEGER NOT NULL CHECK (engaged IN (0, 1)),
  alerted     INTEGER NOT NULL DEFAULT 0 CHECK (alerted IN (0, 1)),
  engagement  INTEGER NOT NULL DEFAULT 0 CHECK (engagement >= 0),
  changed_at  TEXT    NOT NULL,
  changed_by  TEXT    NOT NULL,
  reason_code TEXT,
  batch_id    TEXT
);
INSERT INTO kill_switch (id, engaged, alerted, changed_at, changed_by, reason_code, batch_id)
VALUES (1, 1, 1, '1970-01-01T00:00:00.000Z', 'initial-state', NULL, NULL);

-- One row per accepted batch body: batch_id is the SHA-256 of the body bytes,
-- which are in INTEL_QUARANTINE at quarantine_key. state is validated or
-- rejected; problems is a JSON array of { line, code, path } (codes only).
CREATE TABLE ingestion_batches (
  batch_id       TEXT    NOT NULL CHECK (length(batch_id) = 64),
  kind           TEXT    NOT NULL,
  state          TEXT    NOT NULL CHECK (state IN ('validated', 'rejected')),
  record_count   INTEGER NOT NULL CHECK (record_count >= 0),
  problems       TEXT    NOT NULL,
  key_id         TEXT    NOT NULL,
  identity       TEXT    NOT NULL,
  nonce          TEXT    NOT NULL,
  received_at    TEXT    NOT NULL,
  quarantine_key TEXT    NOT NULL,
  PRIMARY KEY (batch_id, kind)
) WITHOUT ROWID;
CREATE INDEX ingestion_batches_state ON ingestion_batches (state, received_at);
