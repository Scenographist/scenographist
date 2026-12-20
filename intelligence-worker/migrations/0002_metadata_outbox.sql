-- SCENO-INT-20 (#600): batch metadata, provenance, rights, a closed state
-- machine, the outbox and reconciliation findings, in INTEL_DB
-- (sceno-intel-metadata). It adds tables and changes none of 0001.
-- Rollback: intelligence-worker/rollback/0002_metadata_outbox.down.sql.
--
-- One accepted batch is written in one D1 batch (one transaction): the
-- ingestion_batches row of 0001, its records, its lifecycle row, its first
-- event and, for a validated batch other than kill-switch, its outbox
-- message. Either all of them exist or none does. See
-- docs/intelligence/metadata-outbox.md.
--
-- Append-only and closed tables guard INSERT as well as UPDATE and DELETE: a
-- BEFORE INSERT trigger refuses a row whose key already exists. It fires
-- before conflict resolution, so INSERT OR REPLACE (which deletes without
-- firing delete triggers) cannot overwrite a row either.

-- 0001's batch rows are the source of the lifecycle and the outbox below, so
-- from here on they are append-only too. The ingest write inserts with
-- WHERE NOT EXISTS, so a repeated body changes nothing instead of failing.
CREATE TRIGGER ingestion_batches_no_replace BEFORE INSERT ON ingestion_batches
WHEN EXISTS (SELECT 1 FROM ingestion_batches b WHERE b.batch_id = NEW.batch_id AND b.kind = NEW.kind)
BEGIN SELECT RAISE(ABORT, 'ingestion_batches is append-only'); END;
CREATE TRIGGER ingestion_batches_no_update BEFORE UPDATE ON ingestion_batches
BEGIN SELECT RAISE(ABORT, 'ingestion_batches is append-only'); END;
CREATE TRIGGER ingestion_batches_no_delete BEFORE DELETE ON ingestion_batches
BEGIN SELECT RAISE(ABORT, 'ingestion_batches is append-only'); END;

-- One row per record of a validated batch. (batch_id, kind, line) is the
-- record's id; record_digest is the SHA-256 of the record's canonical JSON.
-- Provenance is what the record says (repository, tested_sha, run) next to
-- what the ingestion API saw (key_id, identity, received_at), kept apart.
-- Rights (admission, generation) are the effective rights, all four set or
-- none, and training is never granted: a generation's rights block as it is;
-- an admission's only while its state is approved, every right denied in any
-- other state (schemas.md: a pending, rejected or revoked admission grants
-- nothing, whatever its rights block says). record_state and record_version
-- (the history length, 1 to 3) of an admission order its records:
-- admission_rights_current below gives the rights of its latest one.
CREATE TABLE ingestion_records (
  batch_id         TEXT    NOT NULL CHECK (length(batch_id) = 64),
  kind             TEXT    NOT NULL,
  line             INTEGER NOT NULL CHECK (line >= 1),
  record_digest    TEXT    NOT NULL CHECK (length(record_digest) = 64),
  schema           TEXT    NOT NULL,
  record_key       TEXT,
  repository       TEXT,
  tested_sha       TEXT    CHECK (tested_sha IS NULL OR length(tested_sha) = 40),
  run_id           TEXT,
  run_attempt      INTEGER CHECK (run_attempt IS NULL OR run_attempt >= 1),
  key_id           TEXT    NOT NULL,
  identity         TEXT    NOT NULL CHECK (identity IN ('collector', 'reviewer')),
  received_at      TEXT    NOT NULL,
  record_state     TEXT    CHECK (record_state IN ('pending-review', 'approved', 'rejected', 'revoked')),
  record_version   INTEGER CHECK (record_version BETWEEN 1 AND 3),
  rights_retrieval TEXT    CHECK (rights_retrieval IN ('granted', 'denied')),
  rights_evaluation TEXT   CHECK (rights_evaluation IN ('granted', 'denied')),
  rights_repair    TEXT    CHECK (rights_repair IN ('granted', 'denied')),
  rights_training  TEXT    CHECK (rights_training = 'denied'),
  PRIMARY KEY (batch_id, kind, line),
  CHECK ((rights_retrieval IS NULL) = (rights_evaluation IS NULL)
     AND (rights_retrieval IS NULL) = (rights_repair IS NULL)
     AND (rights_retrieval IS NULL) = (rights_training IS NULL)),
  CHECK ((kind = 'admission') = (record_state IS NOT NULL) AND (record_state IS NULL) = (record_version IS NULL)),
  CHECK (kind <> 'admission'
     OR ((record_state = 'pending-review' AND record_version = 1)
      OR (record_state IN ('approved', 'rejected') AND record_version = 2)
      OR (record_state = 'revoked' AND record_version = 3))),
  CHECK (kind <> 'admission' OR rights_retrieval IS NOT NULL),
  CHECK (kind <> 'admission' OR record_state = 'approved'
     OR (rights_retrieval = 'denied' AND rights_evaluation = 'denied' AND rights_repair = 'denied')),
  FOREIGN KEY (batch_id, kind) REFERENCES ingestion_batches (batch_id, kind)
) WITHOUT ROWID;
CREATE INDEX ingestion_records_key ON ingestion_records (kind, record_key) WHERE record_key IS NOT NULL;
CREATE INDEX ingestion_records_revision ON ingestion_records (repository, tested_sha);
CREATE TRIGGER ingestion_records_no_replace BEFORE INSERT ON ingestion_records
WHEN EXISTS (SELECT 1 FROM ingestion_records r WHERE r.batch_id = NEW.batch_id AND r.kind = NEW.kind AND r.line = NEW.line)
  OR NOT EXISTS (SELECT 1 FROM ingestion_batches b WHERE b.batch_id = NEW.batch_id AND b.kind = NEW.kind AND b.state = 'validated')
BEGIN SELECT RAISE(ABORT, 'ingestion_records is append-only, for validated batches'); END;
CREATE TRIGGER ingestion_records_no_update BEFORE UPDATE ON ingestion_records
BEGIN SELECT RAISE(ABORT, 'ingestion_records is append-only'); END;
CREATE TRIGGER ingestion_records_no_delete BEFORE DELETE ON ingestion_records
BEGIN SELECT RAISE(ABORT, 'ingestion_records is append-only'); END;

-- The rights of each admission id as of its latest record (highest
-- record_version). Two different records at that version (conflicting
-- signed documents) grant nothing.
CREATE VIEW admission_rights_current AS
SELECT r.record_key AS admission_id,
       r.record_version AS version,
       CASE WHEN count(DISTINCT r.record_digest) = 1 THEN min(r.record_state) ELSE 'conflict' END AS state,
       CASE WHEN count(DISTINCT r.record_digest) = 1 THEN min(r.rights_retrieval) ELSE 'denied' END AS retrieval,
       CASE WHEN count(DISTINCT r.record_digest) = 1 THEN min(r.rights_evaluation) ELSE 'denied' END AS evaluation,
       CASE WHEN count(DISTINCT r.record_digest) = 1 THEN min(r.rights_repair) ELSE 'denied' END AS repair_guidance,
       'denied' AS training
FROM ingestion_records r
WHERE r.kind = 'admission'
  AND r.record_version = (SELECT max(r2.record_version) FROM ingestion_records r2 WHERE r2.kind = 'admission' AND r2.record_key = r.record_key)
GROUP BY r.record_key, r.record_version;

-- The closed state machine of a batch. Seeded here; the triggers below make
-- the table read-only, so adding a transition needs a new migration.
--   validated     -> queued          the outbox message was sent to INTEL_QUEUE (#601)
--   queued        -> processed       the consumer finished it (#601)
--   queued        -> dead-lettered   every retry failed (#601)
--   dead-lettered -> queued          replay, after the owner approved it (#601)
-- rejected and processed are final. A kill-switch batch stays validated: the
-- step trigger refuses to move it.
CREATE TABLE batch_state_transitions (
  from_state TEXT NOT NULL,
  to_state   TEXT NOT NULL,
  PRIMARY KEY (from_state, to_state)
) WITHOUT ROWID;
INSERT INTO batch_state_transitions (from_state, to_state) VALUES
  ('validated', 'queued'),
  ('queued', 'processed'),
  ('queued', 'dead-lettered'),
  ('dead-lettered', 'queued');
CREATE TRIGGER batch_state_transitions_closed_insert BEFORE INSERT ON batch_state_transitions
BEGIN SELECT RAISE(ABORT, 'batch_state_transitions is closed'); END;
CREATE TRIGGER batch_state_transitions_closed_update BEFORE UPDATE ON batch_state_transitions
BEGIN SELECT RAISE(ABORT, 'batch_state_transitions is closed'); END;
CREATE TRIGGER batch_state_transitions_closed_delete BEFORE DELETE ON batch_state_transitions
BEGIN SELECT RAISE(ABORT, 'batch_state_transitions is closed'); END;

-- The current state of each batch. seq counts its transitions, from 0; an
-- update must move one step along batch_state_transitions and add 1 to seq,
-- so two writers that read the same state cannot both apply a step.
CREATE TABLE batch_lifecycle (
  batch_id   TEXT    NOT NULL,
  kind       TEXT    NOT NULL,
  state      TEXT    NOT NULL CHECK (state IN ('validated', 'rejected', 'queued', 'processed', 'dead-lettered')),
  seq        INTEGER NOT NULL CHECK (seq >= 0),
  updated_at TEXT    NOT NULL,
  PRIMARY KEY (batch_id, kind),
  FOREIGN KEY (batch_id, kind) REFERENCES ingestion_batches (batch_id, kind)
) WITHOUT ROWID;
CREATE INDEX batch_lifecycle_state ON batch_lifecycle (state, updated_at);
CREATE TRIGGER batch_lifecycle_initial BEFORE INSERT ON batch_lifecycle
WHEN EXISTS (SELECT 1 FROM batch_lifecycle l WHERE l.batch_id = NEW.batch_id AND l.kind = NEW.kind)
  OR NEW.seq <> 0 OR NEW.state NOT IN ('validated', 'rejected')
  OR NOT EXISTS (SELECT 1 FROM ingestion_batches b WHERE b.batch_id = NEW.batch_id AND b.kind = NEW.kind AND b.state = NEW.state)
BEGIN SELECT RAISE(ABORT, 'a batch starts once, in the state of its ingestion_batches row, at seq 0'); END;
CREATE TRIGGER batch_lifecycle_step BEFORE UPDATE ON batch_lifecycle
WHEN NEW.batch_id IS NOT OLD.batch_id OR NEW.kind IS NOT OLD.kind OR NEW.seq IS NOT OLD.seq + 1 OR OLD.kind = 'kill-switch'
  OR NOT EXISTS (SELECT 1 FROM batch_state_transitions t WHERE t.from_state = OLD.state AND t.to_state = NEW.state)
BEGIN SELECT RAISE(ABORT, 'not a transition of batch_state_transitions'); END;
CREATE TRIGGER batch_lifecycle_no_delete BEFORE DELETE ON batch_lifecycle
BEGIN SELECT RAISE(ABORT, 'batch_lifecycle rows are never deleted'); END;

-- Every state a batch entered, written by the lifecycle triggers below only:
-- an insert must be new and match the lifecycle row as it now stands, so no
-- event can be forged or overwritten. event_id is unique and deterministic:
-- <batch_id>:<kind>:<seq>.
CREATE TABLE batch_events (
  event_id   TEXT    NOT NULL PRIMARY KEY,
  batch_id   TEXT    NOT NULL,
  kind       TEXT    NOT NULL,
  seq        INTEGER NOT NULL,
  from_state TEXT,
  to_state   TEXT    NOT NULL,
  at         TEXT    NOT NULL,
  UNIQUE (batch_id, kind, seq)
) WITHOUT ROWID;
CREATE TRIGGER batch_events_from_lifecycle BEFORE INSERT ON batch_events
WHEN EXISTS (SELECT 1 FROM batch_events e WHERE e.event_id = NEW.event_id OR (e.batch_id = NEW.batch_id AND e.kind = NEW.kind AND e.seq = NEW.seq))
  OR NEW.event_id IS NOT NEW.batch_id || ':' || NEW.kind || ':' || NEW.seq
  OR NOT EXISTS (SELECT 1 FROM batch_lifecycle l WHERE l.batch_id = NEW.batch_id AND l.kind = NEW.kind AND l.seq = NEW.seq AND l.state = NEW.to_state AND l.updated_at = NEW.at)
  OR NEW.seq IS NULL OR (NEW.seq = 0) <> (NEW.from_state IS NULL)
BEGIN SELECT RAISE(ABORT, 'batch_events are written by the lifecycle only'); END;
CREATE TRIGGER batch_lifecycle_first_event AFTER INSERT ON batch_lifecycle
BEGIN
  INSERT INTO batch_events (event_id, batch_id, kind, seq, from_state, to_state, at)
  VALUES (NEW.batch_id || ':' || NEW.kind || ':0', NEW.batch_id, NEW.kind, 0, NULL, NEW.state, NEW.updated_at);
END;
CREATE TRIGGER batch_lifecycle_next_event AFTER UPDATE ON batch_lifecycle
BEGIN
  INSERT INTO batch_events (event_id, batch_id, kind, seq, from_state, to_state, at)
  VALUES (NEW.batch_id || ':' || NEW.kind || ':' || NEW.seq, NEW.batch_id, NEW.kind, NEW.seq, OLD.state, NEW.state, NEW.updated_at);
END;
CREATE TRIGGER batch_events_no_update BEFORE UPDATE ON batch_events
BEGIN SELECT RAISE(ABORT, 'batch_events is append-only'); END;
CREATE TRIGGER batch_events_no_delete BEFORE DELETE ON batch_events
BEGIN SELECT RAISE(ABORT, 'batch_events is append-only'); END;

-- The transactional outbox: one message per validated batch that needs
-- processing, written in the same transaction as the batch. #601 sends it to
-- INTEL_QUEUE and sets dispatched_at; the message id is the deduplication key
-- of the consumer. payload is a sceno.intelligence.outbox/v1 message
-- (src/metadata.ts, OutboxMessage).
CREATE TABLE outbox (
  message_id    TEXT    NOT NULL PRIMARY KEY,
  batch_id      TEXT    NOT NULL,
  kind          TEXT    NOT NULL CHECK (kind <> 'kill-switch'),
  topic         TEXT    NOT NULL CHECK (topic = 'process-batch'),
  payload       TEXT    NOT NULL CHECK (json_valid(payload)),
  created_at    TEXT    NOT NULL,
  dispatched_at TEXT,
  attempts      INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  UNIQUE (batch_id, kind, topic),
  FOREIGN KEY (batch_id, kind) REFERENCES ingestion_batches (batch_id, kind)
) WITHOUT ROWID;
CREATE INDEX outbox_pending ON outbox (created_at) WHERE dispatched_at IS NULL;
CREATE TRIGGER outbox_validated_only BEFORE INSERT ON outbox
WHEN EXISTS (SELECT 1 FROM outbox o WHERE o.message_id = NEW.message_id OR (o.batch_id = NEW.batch_id AND o.kind = NEW.kind AND o.topic = NEW.topic))
  OR NOT EXISTS (SELECT 1 FROM ingestion_batches b WHERE b.batch_id = NEW.batch_id AND b.kind = NEW.kind AND b.state = 'validated')
BEGIN SELECT RAISE(ABORT, 'outbox messages are new, for validated batches only'); END;
CREATE TRIGGER outbox_immutable BEFORE UPDATE ON outbox
WHEN NEW.message_id IS NOT OLD.message_id OR NEW.batch_id IS NOT OLD.batch_id OR NEW.kind IS NOT OLD.kind
  OR NEW.topic IS NOT OLD.topic OR NEW.payload IS NOT OLD.payload OR NEW.created_at IS NOT OLD.created_at
  OR (OLD.dispatched_at IS NOT NULL AND NEW.dispatched_at IS NOT OLD.dispatched_at)
  OR NEW.attempts IS NULL OR NEW.attempts < OLD.attempts
BEGIN SELECT RAISE(ABORT, 'only dispatched_at (once) and attempts (up) may change'); END;
CREATE TRIGGER outbox_no_delete BEFORE DELETE ON outbox
BEGIN SELECT RAISE(ABORT, 'outbox rows are never deleted'); END;

-- What reconciliation found and could not repair: a quarantine object with
-- no batch row, or a batch row whose quarantine object is missing. Nothing
-- is deleted here; deletion and retention are #602. finding_id is
-- <code>:<subject>, so a second run writes nothing for an open finding;
-- a resolved one that is true again is reopened (resolved_at back to NULL).
CREATE TABLE reconciliation_findings (
  finding_id  TEXT NOT NULL PRIMARY KEY,
  code        TEXT NOT NULL CHECK (code IN ('object-without-batch', 'batch-without-object')),
  subject     TEXT NOT NULL,
  first_seen  TEXT NOT NULL,
  resolved_at TEXT
) WITHOUT ROWID;
CREATE INDEX reconciliation_findings_open ON reconciliation_findings (code) WHERE resolved_at IS NULL;

-- Where the last reconciliation run stopped in its scan of unprocessed
-- batches, ordered by (received_at, batch_id, kind). The next run resumes
-- after it and wraps to the start once it reaches the end, so every batch is
-- checked within ceil(unprocessed / maxRows) runs. One row.
CREATE TABLE reconcile_state (
  id               INTEGER PRIMARY KEY CHECK (id = 1),
  scan_received_at TEXT NOT NULL,
  scan_batch_id    TEXT NOT NULL,
  scan_kind        TEXT NOT NULL
);
INSERT INTO reconcile_state (id, scan_received_at, scan_batch_id, scan_kind) VALUES (1, '', '', '');

-- Batches recorded before this migration: their lifecycle starts now, in the
-- state of their row. Their outbox messages are left to reconciliation, which
-- adds a missing one (src/metadata.ts, reconcile).
INSERT INTO batch_lifecycle (batch_id, kind, state, seq, updated_at)
SELECT batch_id, kind, state, 0, received_at FROM ingestion_batches;
