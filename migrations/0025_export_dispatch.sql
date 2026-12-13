-- Export dispatch and repair records (#469, #470).
--
-- export_dispatches is written in the same batch as the package and its file
-- rows, so a package can never exist without a record of what still has to be
-- sent to the queue. `sent` is the number of messages (files in insertion
-- order, then the final message) confirmed sent; recovery resumes from it.
-- request_id is the caller's Idempotency-Key, or a generated id.
--
-- export_repairs is written by the queue consumer instead of acknowledging a
-- message that still fails on its last attempt. target is a file id or 'final'.
-- waiting_since is when the message was last sent again, or when the final
-- record last saw a file change state (NULL: the message is known to be gone);
-- progress is that record's last view of the file states. reason 'stalled' is
-- written by the hourly sweep for a package left unfinished with no record.
--
-- A build without these tables ignores them.
CREATE TABLE export_dispatches (
  package_id  TEXT PRIMARY KEY REFERENCES export_packages (id) ON DELETE CASCADE,
  user_id     TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  request_id  TEXT NOT NULL,
  state       TEXT NOT NULL DEFAULT 'pending'
              CHECK (state IN ('pending','dispatched','abandoned')),
  total       INTEGER NOT NULL,
  sent        INTEGER NOT NULL DEFAULT 0,
  attempts    INTEGER NOT NULL DEFAULT 0,
  last_error  TEXT,
  created_at  TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at  TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (user_id, request_id)
);
CREATE INDEX idx_export_dispatches_pending ON export_dispatches (state) WHERE state = 'pending';

CREATE TABLE export_repairs (
  id          TEXT PRIMARY KEY,
  package_id  TEXT NOT NULL REFERENCES export_packages (id) ON DELETE CASCADE,
  target      TEXT NOT NULL,
  reason      TEXT NOT NULL
              CHECK (reason IN ('lost_file','lost_finaliser','waiting_finaliser','stalled')),
  detail      TEXT,
  attempts    INTEGER NOT NULL DEFAULT 0,
  progress    TEXT,
  waiting_since TEXT,
  created_at  TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at  TEXT NOT NULL DEFAULT (datetime('now')),
  resolved_at TEXT,
  UNIQUE (package_id, target)
);
CREATE INDEX idx_export_repairs_open ON export_repairs (package_id) WHERE resolved_at IS NULL;
