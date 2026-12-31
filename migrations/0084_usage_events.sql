-- #1192, #1193, #1194, #1215. What each attempt really used, and the price
-- version a reservation was made at. Nothing here sets a price.

ALTER TABLE workspace_credit_reservations ADD COLUMN rate_version TEXT;
-- The most one attempt may use, as a JSON object from "model unit" to a quantity. Null: a fixed price.
ALTER TABLE workspace_credit_reservations ADD COLUMN usage_scope TEXT CHECK (usage_scope IS NULL OR json_valid(usage_scope));
ALTER TABLE workspace_credit_reservations ADD COLUMN project_id TEXT;

-- A later price can never change what was agreed.
CREATE TRIGGER credit_reservation_terms BEFORE UPDATE OF rate_version, usage_scope, project_id, cap_microcredits, quote_id, quote_version ON workspace_credit_reservations
BEGIN
  SELECT RAISE(ABORT, 'the terms of a reservation cannot change');
END;

-- One meter reading per attempt and unit. Quantities come from a node's signed
-- result or from the Worker's own call, never from a browser.
CREATE TABLE usage_events (
  user_id TEXT NOT NULL CHECK (length(user_id) BETWEEN 1 AND 128),
  job_id TEXT NOT NULL CHECK (length(job_id) BETWEEN 1 AND 256),
  attempt_id TEXT NOT NULL CHECK (length(attempt_id) BETWEEN 1 AND 256),
  unit TEXT NOT NULL CHECK (length(unit) BETWEEN 1 AND 40),
  quantity INTEGER NOT NULL CHECK (typeof(quantity) = 'integer' AND quantity BETWEEN 0 AND 9007199254740991),
  model TEXT NOT NULL CHECK (length(model) BETWEEN 1 AND 200),
  model_version TEXT NOT NULL CHECK (length(model_version) BETWEEN 1 AND 200),
  outcome TEXT NOT NULL CHECK (outcome IN ('completed', 'failed', 'cancelled')),
  -- 'node:<id>' or 'worker'.
  reported_by TEXT NOT NULL CHECK (reported_by = 'worker' OR reported_by GLOB 'node:?*'),
  started_ms INTEGER NOT NULL,
  ended_ms INTEGER NOT NULL CHECK (ended_ms >= started_ms),
  PRIMARY KEY (user_id, job_id, attempt_id, unit)
);
CREATE TRIGGER usage_events_no_update BEFORE UPDATE ON usage_events
BEGIN
  SELECT RAISE(ABORT, 'usage events are permanent');
END;
CREATE TRIGGER usage_events_no_delete BEFORE DELETE ON usage_events
BEGIN
  SELECT RAISE(ABORT, 'usage events are permanent');
END;
