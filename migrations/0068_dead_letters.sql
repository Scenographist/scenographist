-- Queue messages that failed every delivery, so nobody has to open a dashboard to see them (#1325).
-- Ids only: a message can hold a prompt, and the job or package row already has what a retry needs.
CREATE TABLE dead_letters (
  message_id TEXT PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('generation','export','unknown')),
  target_id TEXT,
  recorded_at TEXT NOT NULL
);
CREATE INDEX dead_letters_recorded ON dead_letters (recorded_at);
