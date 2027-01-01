/**
 * Entry point for the native/agent tests that use testing/fleet-service.ts: the real Worker, plus the trusted
 * fixture steps that have no HTTP route. Runs only in local emulation, on a
 * throwaway database and bucket.
 */
import app from '../../index';
import type { Env } from '../../env';
import { hashToken } from '../../auth/session';
import { ApiError } from '../../lib/errors';
import { countAttemptLogs, fillAttemptLogs, traceRequest, type AttemptPlace } from '../../services/fleet/attempt-log';
import { deadLetters, runFleetOperation } from '../../services/fleet/operations';
import { admitRenderJob, attemptReceipt, openRenderOutput } from '../../services/fleet/transfer';

export { SceneGraph, GenerationJob } from '../../index';

const answer = (work: Promise<unknown>) => work.then(() => Response.json({}), e => {
  if (e instanceof ApiError) return Response.json({ error: e.message }, { status: e.status });
  throw e;
});

async function fillAll(env: Env) {
  let after: AttemptPlace | null = null;
  do after = (await fillAttemptLogs(env, { after })).next; while (after);
}

/** Every storage and database call since the first `measure`. Counts what the code asks for, not what Cloudflare would bill. */
const used: Record<string, number> = {};
let measuring = false;
function measure(env: Env) {
  if (measuring) return;
  measuring = true;
  const add = (name: string, n = 1) => { used[name] = (used[name] ?? 0) + n; };
  type Call = (this: object, ...args: unknown[]) => Promise<unknown>;
  const wrap = (target: object, name: string, after: (result: unknown) => void) => {
    const proto = Object.getPrototypeOf(target) as Record<string, Call>, original = proto[name];
    proto[name] = async function (...args) { const result = await original.apply(this, args); after(result); return result; };
  };
  const rows = (result: unknown) => {
    const { meta } = result as D1Result;
    add('statements'); add('rowsRead', meta.rows_read); add('rowsWritten', meta.rows_written);
  };
  for (const name of ['put', 'get', 'head', 'list', 'delete']) wrap(env.BUCKET, name, () => add(`r2.${name}`));
  wrap(env.DB, 'batch', results => (results as unknown[]).forEach(rows));
  const statement = env.DB.prepare('SELECT 1'), proto = Object.getPrototypeOf(statement) as { all(): Promise<D1Result<Record<string, unknown>>>; first(column?: string): Promise<unknown> };
  for (const name of ['run', 'all']) wrap(statement, name, rows);
  // `first` hides its row counts, so it goes through `all`.
  proto.first = async function (this: typeof proto, column?: string) { const row = (await this.all()).results[0]; return row ? column ? row[column] : row : null; };
}

export default {
  async fetch(request: Request, env: Env & { MIGRATIONS: string[] }, context: ExecutionContext): Promise<Response> {
    const url = new URL(request.url);
    if (!url.pathname.startsWith('/fixture/')) return app.fetch(request, env, context);
    const args = await request.json() as Record<string, never>;
    switch (url.pathname.slice('/fixture/'.length)) {
      case 'setup':
        for (const statement of args.statements as string[]) await env.DB.prepare(statement).run();
        return Response.json({});
      case 'grant':
        await env.DB.prepare("INSERT INTO fleet_enrollment_grants VALUES (?, 'test', 'local', ?, ?)").bind(await hashToken(args.code), Date.now() + 60_000, args.deviceClass ?? 'cpu').run();
        return Response.json({});
      case 'admit': {
        const files = Object.fromEntries(Object.entries(args.files as Record<string, string>).map(([name, b64]) => [name, Uint8Array.from(atob(b64), c => c.charCodeAt(0))]));
        return answer(admitRenderJob(env, args.tenant, { ...(args.job as Parameters<typeof admitRenderJob>[2]), files }));
      }
      case 'open': {
        const object = await openRenderOutput(env, args.tenant, args.jobId, args.name).catch(() => null);
        return object ? new Response(object.body) : new Response(null, { status: 404 });
      }
      case 'attempts':
        return Response.json((await env.DB.prepare(
          'SELECT a.id, a.number, a.outcome, a.failure, a.node_id AS nodeId, a.slot_id AS slotId, a.finished_ms - a.started_ms AS ms, j.status, j.request_id AS requestId FROM fleet_fixture_attempts a JOIN fleet_fixture_jobs j ON j.id=a.job_id WHERE j.id=? ORDER BY a.number').bind(args.jobId).all()).results);
      case 'operate':
        return answer(runFleetOperation(env, 'fixture-operator', args as unknown as Parameters<typeof runFleetOperation>[2]));
      case 'receipt':
        return Response.json(await attemptReceipt(env, args.attemptId));
      case 'trace':
        await fillAll(env);
        return Response.json(await traceRequest(env, args.tenant, args.requestId));
      case 'logs':
        await fillAll(env);
        return Response.json(await countAttemptLogs(env, args.tenant));
      case 'jobs':
        return Response.json((await env.DB.prepare(`SELECT j.id, j.tenant_id AS tenant, j.status, count(a.id) AS attempts, coalesce(sum(a.outcome='succeeded'),0) AS succeeded, coalesce(sum(a.outcome='expired'),0) AS expired
          FROM fleet_fixture_jobs j LEFT JOIN fleet_fixture_attempts a ON a.job_id=j.id GROUP BY j.id`).all()).results);
      case 'measure':
        measure(env);
        return Response.json(used);
      case 'dead':
        return Response.json(await deadLetters(env));
    }
    return new Response(null, { status: 404 });
  },
};
