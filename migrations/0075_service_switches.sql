-- What an operator has paused, for everyone, one plan or one account (#1329).
-- No row means nothing is paused. The most specific row applies, so a feature can
-- be paused for everyone and left on for one account.
CREATE TABLE service_switches (
  name TEXT NOT NULL,
  scope TEXT NOT NULL,
  paused INTEGER NOT NULL CHECK (paused IN (0, 1)),
  reason TEXT CHECK (reason IS NULL OR length(reason) BETWEEN 1 AND 200),
  changed_at TEXT NOT NULL,
  changed_by TEXT NOT NULL,
  PRIMARY KEY (name, scope)
);
