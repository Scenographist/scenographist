-- SCENO-INT-21 (#601): queue processing, dead letters, owner-approved replay
-- and the dead-letter queue status, in INTEL_DB (sceno-intel-metadata).
-- It adds tables and changes nothing in 0001 or 0002.
-- Rollback: intelligence-worker/rollback/0003_queue_dlq.down.sql.
-- See docs/intelligence/queue-dlq.md.
--
-- As in 0002, append-only tables guard INSERT too: a BEFORE INSERT trigger
-- refuses an existing key before conflict resolution, so INSERT OR REPLACE
-- cannot overwrite a row.

-- Why a batch was dead-lettered: one row per queued -> dead-lettered step,
-- written in the same D1 batch as that step. seq is the lifecycle seq the
-- step produced, so the row names exactly one batch_events row.
CREATE TABLE batch_dead_letters (
  batch_id    TEXT    NOT NULL,
  kind        TEXT    NOT NULL,
  seq         INTEGER NOT NULL CHECK (seq >= 1),
  reason_code TEXT    NOT NULL CHECK (reason_code IN (
                'object-missing', 'digest-mismatch', 'retries-exhausted', 'stuck-queued')),
  attempts    INTEGER NOT NULL CHECK (attempts >= 0),
  at          TEXT    NOT NULL,
  PRIMARY KEY (batch_id, kind, seq)
) WITHOUT ROWID;
CREATE TRIGGER batch_dead_letters_append BEFORE INSERT ON batch_dead_letters
WHEN EXISTS (SELECT 1 FROM batch_dead_letters d WHERE d.batch_id = NEW.batch_id AND d.kind = NEW.kind AND d.seq = NEW.seq)
  OR NOT EXISTS (SELECT 1 FROM batch_events e WHERE e.batch_id = NEW.batch_id AND e.kind = NEW.kind AND e.seq = NEW.seq
                   AND e.from_state = 'queued' AND e.to_state = 'dead-lettered')
BEGIN SELECT RAISE(ABORT, 'a dead letter names one queued -> dead-lettered event'); END;
CREATE TRIGGER batch_dead_letters_no_update BEFORE UPDATE ON batch_dead_letters
BEGIN SELECT RAISE(ABORT, 'batch_dead_letters is append-only'); END;
CREATE TRIGGER batch_dead_letters_no_delete BEFORE DELETE ON batch_dead_letters
BEGIN SELECT RAISE(ABORT, 'batch_dead_letters is append-only'); END;

-- Owner approvals of a replay (authority rule R-14: dead-letter replay needs
-- the owner, human-interactive). The owner inserts a row in the D1 console
-- after an interactive dashboard sign-in, as for keys; the Worker never
-- inserts one (a static test in test/queue.test.ts). An approval names the
-- dead-lettered step it approves (seq): it is refused unless the batch is
-- dead-lettered at exactly that seq, so an approval cannot be reused for a
-- later dead letter. The Worker only sets sent_at, once, after it sent the
-- replay.
CREATE TABLE dlq_replays (
  batch_id     TEXT    NOT NULL,
  kind         TEXT    NOT NULL,
  seq          INTEGER NOT NULL,
  approved_by  TEXT    NOT NULL CHECK (approved_by = 'owner'),
  -- An ISO 8601 UTC time that exists: YYYY-MM-DDTHH:MM:SS, optional fraction, Z.
  approved_at  TEXT    NOT NULL CHECK (
                 -- Two patterns: D1 refuses a GLOB pattern longer than 50 bytes.
                 substr(approved_at, 1, 10) GLOB '[0-9][0-9][0-9][0-9]-[0-1][0-9]-[0-3][0-9]'
                 AND substr(approved_at, 11) GLOB 'T[0-2][0-9]:[0-5][0-9]:[0-5][0-9]*Z'
                 AND (length(approved_at) = 20 OR (length(approved_at) BETWEEN 22 AND 30 AND substr(approved_at, 20, 1) = '.'
                      AND substr(approved_at, 21, length(approved_at) - 21) NOT GLOB '*[^0-9]*'))
                 AND strftime('%Y-%m-%dT%H:%M:%S', approved_at) IS substr(approved_at, 1, 19)),
  reason       TEXT    NOT NULL CHECK (length(reason) BETWEEN 1 AND 200),
  sent_at      TEXT,
  PRIMARY KEY (batch_id, kind, seq)
) WITHOUT ROWID;
CREATE INDEX dlq_replays_unsent ON dlq_replays (approved_at) WHERE sent_at IS NULL;
CREATE TRIGGER dlq_replays_dead_lettered_only BEFORE INSERT ON dlq_replays
WHEN EXISTS (SELECT 1 FROM dlq_replays r WHERE r.batch_id = NEW.batch_id AND r.kind = NEW.kind AND r.seq = NEW.seq)
  OR NEW.sent_at IS NOT NULL
  OR NOT EXISTS (SELECT 1 FROM batch_lifecycle l WHERE l.batch_id = NEW.batch_id AND l.kind = NEW.kind AND l.state = 'dead-lettered' AND l.seq = NEW.seq)
BEGIN SELECT RAISE(ABORT, 'a replay approves the current dead letter of a batch, once'); END;
CREATE TRIGGER dlq_replays_sent_once BEFORE UPDATE ON dlq_replays
WHEN NEW.batch_id IS NOT OLD.batch_id OR NEW.kind IS NOT OLD.kind OR NEW.seq IS NOT OLD.seq
  OR NEW.approved_by IS NOT OLD.approved_by OR NEW.approved_at IS NOT OLD.approved_at OR NEW.reason IS NOT OLD.reason
  OR OLD.sent_at IS NOT NULL OR NEW.sent_at IS NULL
BEGIN SELECT RAISE(ABORT, 'only sent_at may be set, once'); END;
CREATE TRIGGER dlq_replays_no_delete BEFORE DELETE ON dlq_replays
BEGIN SELECT RAISE(ABORT, 'dlq_replays rows are never deleted'); END;

-- Only an owner approval brings a dead-lettered batch back: the step
-- dead-lettered -> queued (0002's batch_state_transitions) is refused unless
-- an approval names exactly the dead letter it leaves. This trigger is on a
-- 0002 table, so the rollback drops it by name.
CREATE TRIGGER batch_lifecycle_replay_approved BEFORE UPDATE ON batch_lifecycle
WHEN OLD.state = 'dead-lettered' AND NEW.state = 'queued'
  AND NOT EXISTS (SELECT 1 FROM dlq_replays r WHERE r.batch_id = OLD.batch_id AND r.kind = OLD.kind AND r.seq = OLD.seq)
BEGIN SELECT RAISE(ABORT, 'a dead-lettered batch is queued again only with an owner approval'); END;

-- The dead-letter queue status (resource plan deadLetterQueues[0].monitoring):
-- one row, written by the daily cron from INTEL_DLQ_METRICS.metrics(). The
-- owner reads it; recorded_at shows how fresh it is (the cron stops while
-- the kill switch is engaged). alerted_on is the UTC day of the last expiry
-- alert, so the alert is sent at most once a day. dead_lettered_batches
-- counts batches in state dead-lettered in this database (the D1 record of
-- dead letters, see the doc).
CREATE TABLE dlq_status (
  id                         INTEGER PRIMARY KEY CHECK (id = 1),
  backlog_count              INTEGER NOT NULL CHECK (backlog_count >= 0),
  backlog_bytes              INTEGER NOT NULL CHECK (backlog_bytes >= 0),
  oldest_message_at          TEXT,
  oldest_message_age_seconds INTEGER CHECK (oldest_message_age_seconds >= 0),
  dead_lettered_batches      INTEGER NOT NULL CHECK (dead_lettered_batches >= 0),
  recorded_at                TEXT    NOT NULL,
  alerted_on                 TEXT,
  CHECK ((oldest_message_at IS NULL) = (oldest_message_age_seconds IS NULL))
);
