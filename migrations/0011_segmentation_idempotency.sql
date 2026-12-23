-- Nullable for existing jobs: preserve all historical/in-flight provider work.
-- New segmentation submissions claim one active slot atomically. Status changes
-- release the slot; no rows or provider results are deleted by this migration.
ALTER TABLE generation_jobs ADD COLUMN dedupe_key TEXT;
CREATE UNIQUE INDEX idx_jobs_active_segmentation_key ON generation_jobs(dedupe_key)
WHERE dedupe_key IS NOT NULL AND kind = 'segmentation' AND status IN ('queued','running');
