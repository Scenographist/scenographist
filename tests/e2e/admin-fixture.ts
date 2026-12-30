import type { BrowserContext } from "@playwright/test";

// #129/#130: a granted operator. The operator is seeded straight into the
// disposable LOCAL D1 the e2e Worker runs on (scripts/e2e-server.mjs), the way
// studio.spec.ts stages local R2 objects: a user with a Google identity, a
// grant bound to that subject and a Google session row whose id is the
// SHA-256 of the cookie token, exactly as worker/auth/session.ts stores it.
// No route, flag or code path in the Worker can do this.
export async function localD1(sql: string) {
  const { readFile } = await import('node:fs/promises');
  const { execFile } = await import('node:child_process');
  const { promisify } = await import('node:util');
  const { configPath, statePath } = JSON.parse(await readFile(new URL('../../.wrangler/e2e-runtime.json', import.meta.url), 'utf8'));
  await promisify(execFile)(process.execPath, ['node_modules/wrangler/bin/wrangler.js', 'd1', 'execute', 'scenographist', '--local', '--config', configPath, '--persist-to', statePath, '--command', sql], { env: { ...process.env, CI: '1', WRANGLER_SEND_METRICS: 'false' } });
}

export async function seedOperator(context: BrowserContext, baseURL: string) {
  const { createHash, randomBytes, randomUUID } = await import('node:crypto');
  const run = randomUUID().slice(0, 8);
  const operator = { id: `e2e-operator-${run}`, sub: `e2e-google-operator-${run}` };
  const target = { id: `e2e-target-${run}`, sub: `e2e-google-target-${run}` };
  const token = randomBytes(32).toString('base64url');
  const sessionId = createHash('sha256').update(token).digest('hex');
  const expires = Math.floor(Date.now() / 1000) + 3600;
  const q = (value: string) => `'${value.replace(/'/g, "''")}'`;
  await localD1([
    `INSERT INTO users (id, email, google_id, auth_provider) VALUES (${q(operator.id)}, ${q(`${operator.id}@example.test`)}, ${q(operator.sub)}, 'google')`,
    `INSERT INTO users (id, email, google_id, auth_provider) VALUES (${q(target.id)}, ${q(`${target.id}@example.test`)}, ${q(target.sub)}, 'google')`,
    // The first seed stands in for the bootstrap; a later one in the same
    // database (a retry) is issued by an existing usable grant, because the
    // migration's triggers allow one bootstrap only.
    `INSERT INTO admin_grants (id, user_id, google_sub, granted_by, granted_at, reason) VALUES (${q(`e2e-grant-${run}`)}, ${q(operator.id)}, ${q(operator.sub)}, (SELECT g.user_id FROM admin_grants g JOIN users u ON u.id = g.user_id WHERE g.revoked_at IS NULL AND u.google_id = g.google_sub LIMIT 1), ${q(new Date().toISOString())}, 'e2e seeded operator')`,
    `INSERT INTO sessions (id, user_id, expires_at, auth_method, auth_subject) VALUES (${q(sessionId)}, ${q(operator.id)}, ${expires}, 'google', ${q(operator.sub)})`,
  ].join('; '));
  const { hostname } = new URL(baseURL);
  await context.addCookies([{ name: 'scenographist_session', value: token, domain: hostname, path: '/', httpOnly: true, sameSite: 'Lax', expires }]);
  return { operator, target };
}

/** An hour-old synthetic reservation of 3 credits that nobody settled (#547). */
export const holdCredits = (userId: string, jobId: string) => localD1([
  `INSERT INTO credit_ledger (user_id, kind, microcredits, source_id, created_at) VALUES ('${userId}', 'signup_grant', 10000000, 'e2e:${userId}', unixepoch())`,
  `INSERT INTO workspace_credit_reservations (user_id, job_id, quote_id, quote_version, cap_microcredits, created_at) VALUES ('${userId}', '${jobId}', 'generation.image', '3:e2e', 3000000, unixepoch() - 3600)`,
].join('; '));
const JUST_NOW = "strftime('%Y-%m-%dT%H:%M:%fZ')";
/** The same for a job that ended a moment ago, which the hourly sweep still settles. */
export const holdEndedJob = (userId: string, jobId: string) => localD1([
  `INSERT INTO generation_jobs (id, user_id, kind, status, prompt, provider, provider_job_id, error, started_at, finished_at, created_at, updated_at) VALUES ('${jobId}', '${userId}', 'object', 'failed', 'e2e', 'tripo', 'e2e-provider-task', 'Synthetic', ${JUST_NOW}, ${JUST_NOW}, ${JUST_NOW}, ${JUST_NOW})`,
  `INSERT INTO workspace_credit_reservations (user_id, job_id, quote_id, quote_version, cap_microcredits, created_at) VALUES ('${userId}', '${jobId}', 'generation.object.tripo', '5:e2e', 5000000, unixepoch() - 1800)`,
].join('; '));
