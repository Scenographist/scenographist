-- What operators were last told about each section of the operations console, so one change is sent once (#1123).
-- A section with no row was last told to be ok.
CREATE TABLE alert_state (
  section TEXT PRIMARY KEY,
  status TEXT NOT NULL CHECK (status IN ('ok','degraded','unavailable')),
  told_at TEXT NOT NULL
);
