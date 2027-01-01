-- When a handoff package expires (#1098). All three stay null unless a lifetime
-- is set, so a package without one is kept for ever, as before.
-- expires_at: the date it was given when it was made.
ALTER TABLE export_packages ADD COLUMN expires_at TEXT;
-- expired_at: the hourly job ended it. Its files are not served from here on.
ALTER TABLE export_packages ADD COLUMN expired_at TEXT;
-- cleared_at: its stored files are known to be gone. Null with expired_at set: still to be removed.
ALTER TABLE export_packages ADD COLUMN cleared_at TEXT;
CREATE INDEX idx_export_packages_due ON export_packages (expires_at) WHERE expires_at IS NOT NULL AND cleared_at IS NULL;
