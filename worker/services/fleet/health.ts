const FAILING_JOBS = 3;
/** The node's last three finished attempts all ended badly, on three different jobs: the node is the likely cause. */
export const failingNode = `(SELECT count(DISTINCT job_id) FROM (
  SELECT a.job_id,a.outcome FROM fleet_fixture_attempts a WHERE a.node_id=n.id AND a.finished_ms > n.health_reset_ms
   ORDER BY a.finished_ms DESC, a.id LIMIT ${FAILING_JOBS}) WHERE outcome IN ('failed','expired')) >= ${FAILING_JOBS}`;
