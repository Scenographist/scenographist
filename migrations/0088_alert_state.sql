-- What operators were last told about each section of the operations console, so one change is sent once (#1123).
-- kind is the state and its reasons without their counts. No row, or '', means it was last told to be ok.
CREATE TABLE alert_state (
  section TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
  told_at TEXT NOT NULL
);
-- The new hourly job counts from now, not from the start of the older watch, or it would read as late at once.
-- The row is already there when the new Worker ran first.
INSERT OR IGNORE INTO scheduled_runs (task, watched_since) VALUES ('sendAlerts', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'));
