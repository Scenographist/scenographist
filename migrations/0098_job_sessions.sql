-- The work session a job was asked in (#1369). Empty for every job so far, and
-- for one asked outside a session. No reference: a job's cost outlives it.
-- Additive: a Worker from before keeps writing jobs without it.
ALTER TABLE generation_jobs ADD COLUMN session_id TEXT;
