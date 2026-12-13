-- Export integrity (#488, #489).
--
-- export_packages.take_source is the take a package was created from, captured
-- once with the snapshot: JSON {id, number, name, revision}. Every file and the
-- readiness view state the take from this record, so renaming the take later
-- cannot split one package across two names. NULL for a live-scene package and
-- for packages created before this column, which read the take row as before.
--
-- export_repairs gains the reason 'cleanup': a stored object that belongs to a
-- file which ended failed (cancelled, or given up by recovery, while it was
-- being stored) and still has to be deleted. Its target is 'cleanup:' followed
-- by the file id, so it never collides with the file's own repair record. The
-- reason CHECK cannot be altered in place, so the table is rebuilt with its
-- rows.
ALTER TABLE export_packages ADD COLUMN take_source TEXT;

CREATE TABLE export_repairs_new (
  id          TEXT PRIMARY KEY,
  package_id  TEXT NOT NULL REFERENCES export_packages (id) ON DELETE CASCADE,
  target      TEXT NOT NULL,
  reason      TEXT NOT NULL
              CHECK (reason IN ('lost_file','lost_finaliser','waiting_finaliser','stalled','cleanup')),
  detail      TEXT,
  attempts    INTEGER NOT NULL DEFAULT 0,
  progress    TEXT,
  waiting_since TEXT,
  created_at  TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at  TEXT NOT NULL DEFAULT (datetime('now')),
  resolved_at TEXT,
  UNIQUE (package_id, target)
);
INSERT INTO export_repairs_new (id, package_id, target, reason, detail, attempts, progress, waiting_since, created_at, updated_at, resolved_at)
  SELECT id, package_id, target, reason, detail, attempts, progress, waiting_since, created_at, updated_at, resolved_at FROM export_repairs;
DROP TABLE export_repairs;
ALTER TABLE export_repairs_new RENAME TO export_repairs;
CREATE INDEX idx_export_repairs_open ON export_repairs (package_id) WHERE resolved_at IS NULL;
