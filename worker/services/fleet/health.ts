const FAILING_JOBS = 3;
/**
 * The node's last three finished attempts all ended badly, on three different jobs: the node is the likely cause.
 * A job that also ended badly on another node says nothing about this one, so it is left out.
 */
export const failingNode = `(SELECT count(DISTINCT job_id) FROM (
  SELECT a.job_id,a.outcome FROM fleet_fixture_attempts a WHERE a.node_id=n.id AND a.finished_ms > n.health_reset_ms
   AND NOT EXISTS (SELECT 1 FROM fleet_fixture_attempts o WHERE o.job_id=a.job_id AND o.node_id<>a.node_id AND o.outcome IN ('failed','expired'))
   ORDER BY a.finished_ms DESC, a.id LIMIT ${FAILING_JOBS}) WHERE outcome IN ('failed','expired')) >= ${FAILING_JOBS}`;
