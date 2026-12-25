/**
 * Entry point for the native/agent tests that use testing/fleet-service.ts: the real Worker, plus the trusted
 * fixture steps that have no HTTP route. Runs only in local emulation, on a
 * throwaway database and bucket.
 */
import app from '../../index';
import type { Env } from '../../env';
import { hashToken } from '../../auth/session';
import { ApiError } from '../../lib/errors';
import { fillAttemptLogs, traceRequest } from '../../services/fleet/attempt-log';
import { deadLetters, runFleetOperation } from '../../services/fleet/operations';
import { admitRenderJob, attemptReceipt, openRenderOutput } from '../../services/fleet/transfer';

export { SceneGraph, GenerationJob } from '../../index';

const answer = (work: Promise<unknown>) => work.then(() => Response.json({}), e => {
  if (e instanceof ApiError) return Response.json({ error: e.message }, { status: e.status });
  throw e;
});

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
        await env.DB.prepare("INSERT INTO fleet_enrollment_grants VALUES (?, 'test', 'local', ?)").bind(await hashToken(args.code), Date.now() + 60_000).run();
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
        await fillAttemptLogs(env);
        return Response.json(await traceRequest(env, args.tenant, args.requestId));
      case 'dead':
        return Response.json(await deadLetters(env));
    }
    return new Response(null, { status: 404 });
  },
};
