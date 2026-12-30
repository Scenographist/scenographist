const FAILING_JOBS = 3;
/** An attempt its node did not finish. A job its owner cancelled has no reason and does not count; one the node handed back has. */
const endedBadly = (attempt: string) => `(${attempt}.outcome IN ('failed','expired') OR (${attempt}.outcome='cancelled' AND ${attempt}.failure IS NOT NULL))`;
/**
 * The node's last three jobs all ended badly there: the node is the likely cause. Repeated attempts at one job count once.
 * A job that also ended badly on another node says nothing about this one, so it is left out.
 * A job no other node has tried does count, even if the job is at fault. A node serves one tenant, so only that
 * tenant's work waits, until another node fails the job too or an operator resumes this one.
 */
export const failingNode = `(SELECT count(*) FROM (
  SELECT a.job_id,${endedBadly("a")} AS bad,max(a.finished_ms) AS last FROM fleet_fixture_attempts a WHERE a.node_id=n.id AND a.finished_ms > n.health_reset_ms
   AND NOT EXISTS (SELECT 1 FROM fleet_fixture_attempts o WHERE o.job_id=a.job_id AND o.node_id<>a.node_id AND ${endedBadly("o")})
   GROUP BY a.job_id ORDER BY last DESC,a.job_id LIMIT ${FAILING_JOBS}) WHERE bad) >= ${FAILING_JOBS}`;
