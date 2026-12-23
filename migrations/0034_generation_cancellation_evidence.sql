-- #360. Historical cancellations retain NULL because their dispatch outcome is unknown.
ALTER TABLE generation_jobs ADD COLUMN cancellation_disposition TEXT
  CHECK (cancellation_disposition IN ('before-dispatch', 'provider-refused', 'unverified'));
