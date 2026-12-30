-- When each hourly job last worked, so a schedule that stopped is noticed (#1323).
CREATE TABLE scheduled_runs (
  task TEXT PRIMARY KEY,
  watched_since TEXT NOT NULL,
  last_ok_at TEXT,
  last_failed_at TEXT
);
-- The start of the watch: a job that has never run is late counting from here.
INSERT INTO scheduled_runs (task, watched_since) VALUES ('*', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'));

-- What an operator tells customers about an incident or planned maintenance.
CREATE TABLE service_notices (
  id TEXT PRIMARY KEY,
  severity TEXT NOT NULL CHECK (severity IN ('info','maintenance','degraded','outage')),
  area TEXT NOT NULL CHECK (length(area) BETWEEN 1 AND 60),
  body TEXT NOT NULL CHECK (length(body) BETWEEN 1 AND 300),
  starts_at TEXT NOT NULL,
  ends_at TEXT CHECK (ends_at IS NULL OR ends_at > starts_at),
  created_at TEXT NOT NULL,
  created_by TEXT NOT NULL,
  ended_at TEXT,
  ended_by TEXT
);
CREATE INDEX service_notices_open ON service_notices (starts_at) WHERE ended_at IS NULL;
