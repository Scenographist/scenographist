-- Cancelled handoff packages (#160). A cancelled package keeps status 'failed'
-- (the status CHECK is unchanged) and records when its owner cancelled it; the
-- API reports it as 'cancelled'. A build without this column ignores it.
ALTER TABLE export_packages ADD COLUMN cancelled_at TEXT;
