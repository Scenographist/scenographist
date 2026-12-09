-- Follow-up to PR166's telemetry schema. No grant/session/auth schema changes.
CREATE TABLE telemetry_control (
  name TEXT PRIMARY KEY CHECK(name='TELEMETRY'),
  enabled INTEGER NOT NULL CHECK(enabled IN (0,1))
);
INSERT INTO telemetry_control(name,enabled) VALUES('TELEMETRY',1);

-- Earlier code inferred these values from arbitrary URL parameters. Erase
-- those diagnostic links without deleting the associated correlation sample.
UPDATE request_errors SET job_id=NULL,export_id=NULL;

-- Reject accidental high-cardinality/content dimensions at the storage boundary.
CREATE TRIGGER telemetry_rollup_group_insert BEFORE INSERT ON request_rollups
WHEN NEW.route NOT IN ('/api/auth','/api/projects','/api/scenes','/api/generation','/api/assets','/api/exports','/api/review','/api/integrations','/api/mcp','/api/stripe','/api/admin','/api/jobs','/api/health','(unmatched)') BEGIN
  SELECT RAISE(ABORT,'invalid_telemetry_group');
END;
CREATE TRIGGER telemetry_rollup_group_update BEFORE UPDATE ON request_rollups
WHEN NEW.route NOT IN ('/api/auth','/api/projects','/api/scenes','/api/generation','/api/assets','/api/exports','/api/review','/api/integrations','/api/mcp','/api/stripe','/api/admin','/api/jobs','/api/health','(unmatched)') BEGIN
  SELECT RAISE(ABORT,'invalid_telemetry_group');
END;
CREATE TRIGGER telemetry_error_group_insert BEFORE INSERT ON request_errors
WHEN NEW.route NOT IN ('/api/auth','/api/projects','/api/scenes','/api/generation','/api/assets','/api/exports','/api/review','/api/integrations','/api/mcp','/api/stripe','/api/admin','/api/jobs','/api/health','(unmatched)') BEGIN
  SELECT RAISE(ABORT,'invalid_telemetry_group');
END;
CREATE TRIGGER telemetry_error_group_update BEFORE UPDATE ON request_errors
WHEN NEW.route NOT IN ('/api/auth','/api/projects','/api/scenes','/api/generation','/api/assets','/api/exports','/api/review','/api/integrations','/api/mcp','/api/stripe','/api/admin','/api/jobs','/api/health','(unmatched)') BEGIN
  SELECT RAISE(ABORT,'invalid_telemetry_group');
END;
CREATE TRIGGER telemetry_auth_kind_insert BEFORE INSERT ON auth_events
WHEN NEW.kind NOT IN ('signin.success.password','signin.success.google','signin.success.twitter','signin.failure.password','signin.failure.google','signin.failure.twitter','rate_limited.RL_AUTH','rate_limited.RL_GENERATION','rate_limited.RL_DEFAULT','rate_limited.RL_REVIEW','rate_limited.RL_REVIEW_STRICT','rate_limited.RL_REVIEW_ASSETS','rate_limited.RL_MCP') BEGIN
  SELECT RAISE(ABORT,'invalid_telemetry_kind');
END;
CREATE TRIGGER telemetry_auth_kind_update BEFORE UPDATE ON auth_events
WHEN NEW.kind NOT IN ('signin.success.password','signin.success.google','signin.success.twitter','signin.failure.password','signin.failure.google','signin.failure.twitter','rate_limited.RL_AUTH','rate_limited.RL_GENERATION','rate_limited.RL_DEFAULT','rate_limited.RL_REVIEW','rate_limited.RL_REVIEW_STRICT','rate_limited.RL_REVIEW_ASSETS','rate_limited.RL_MCP') BEGIN
  SELECT RAISE(ABORT,'invalid_telemetry_kind');
END;
