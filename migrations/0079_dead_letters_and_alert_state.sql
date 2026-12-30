-- Queue messages that failed every delivery, so nobody has to open a dashboard to see them (#1325).
-- Ids only: a message can hold a prompt, and the job or package row already has what a retry needs.
CREATE TABLE dead_letters (
  message_id TEXT PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('generation','export','unknown')),
  target_id TEXT,
  recorded_at TEXT NOT NULL
);
CREATE INDEX dead_letters_recorded ON dead_letters (recorded_at);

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
