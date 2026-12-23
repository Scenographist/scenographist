-- Preserve existing rows and ensure a failed job has at most one continuation.
-- A failed continuation can itself be retried via its own id.
ALTER TABLE generation_jobs ADD COLUMN retry_of TEXT;
CREATE UNIQUE INDEX idx_jobs_retry_of ON generation_jobs(retry_of) WHERE retry_of IS NOT NULL;
