/**
 * Entry point for fleet-service.test.ts: the real Worker, plus the trusted
 * fixture steps that have no HTTP route. Runs only in local emulation, on a
 * throwaway database and bucket.
 */
import app from '../../../worker/index';
import type { Env } from '../../../worker/env';
import { hashToken } from '../../../worker/auth/session';
import { admitRenderJob, openRenderOutput } from '../../../worker/services/fleet/transfer';

export { SceneGraph, GenerationJob } from '../../../worker/index';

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
        await admitRenderJob(env, args.tenant, { ...(args.job as Parameters<typeof admitRenderJob>[2]), files });
        return Response.json({});
      }
      case 'open': {
        const object = await openRenderOutput(env, args.tenant, args.jobId, args.name).catch(() => null);
        return object ? new Response(object.body) : new Response(null, { status: 404 });
      }
      case 'attempts':
        return Response.json((await env.DB.prepare(
          'SELECT a.number, a.outcome, a.node_id AS nodeId, a.slot_id AS slotId, j.status, j.request_id AS requestId FROM fleet_fixture_attempts a JOIN fleet_fixture_jobs j ON j.id=a.job_id WHERE j.id=? ORDER BY a.number').bind(args.jobId).all()).results);
    }
    return new Response(null, { status: 404 });
  },
};
