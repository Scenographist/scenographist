// The parts of #192 that main still lacked (#159). Its other cases became the reconciliation rules of a later change.
import { env, runDurableObjectAlarm } from 'cloudflare:test';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { cancelJob, insertJob, retryJob } from '../services/jobs';
import { registerAdapter, type PollResult } from '../services/adapters';
import { startJob, type GenerationMessage } from '../queue';
import { registerUser, resetDatabase } from './helpers';

let userId: string;
let messages: GenerationMessage[];
const restores: (() => void)[] = [];
const start = vi.fn(async () => ({ taskId: 'remote', stage: 'model', quality: null }));
const poll = vi.fn<() => Promise<PollResult>>();
const cancelRemote = vi.fn(async () => {});
const finish = vi.fn(async () => {});
const stub = (id: string) => env.GENERATION_JOB.get(env.GENERATION_JOB.idFromName(id));
const row = (id: string) => env.DB.prepare('SELECT status,provider_job_id,progress FROM generation_jobs WHERE id = ?').bind(id).first();
const insert = () => insertJob(env, { userId, request: { kind: 'prompt', provider: 'tripo', userId, prompt: 'Recorded test only' } });

beforeEach(async () => {
  await resetDatabase();
  userId = (await registerUser('stop-lifecycle@example.test')).id;
  messages = [];
  const previous = env.TRIPO_API_KEY;
  env.TRIPO_API_KEY = 'recorded-only';
  restores.push(() => { env.TRIPO_API_KEY = previous; });
  start.mockReset().mockResolvedValue({ taskId: 'remote', stage: 'model', quality: null });
  poll.mockReset().mockResolvedValue({ status: 'running', progress: 5 });
  cancelRemote.mockClear(); finish.mockClear();
  restores.push(registerAdapter({ kind: 'prompt', provider: 'tripo', secret: 'TRIPO_API_KEY', start, poll, cancel: cancelRemote, finish }));
  vi.spyOn(env.GENERATION_QUEUE, 'send').mockImplementation(async body => { messages.push(body as GenerationMessage); return undefined as never; });
});
afterEach(() => { restores.splice(0).reverse().forEach(restore => restore()); vi.restoreAllMocks(); });

it.each(["status = 'cancelled',status_reason = 'Owner stopped'", "status = 'failed',error = 'Cancelled'"])('retains and cancels a paid next-stage identity returned after a cancel stored as %s, without reviving progress', async (stored) => {
  const job = await insert(); await startJob(messages[0], env);
  poll.mockImplementation(async () => {
    await env.DB.prepare(`UPDATE generation_jobs SET ${stored},progress = 0 WHERE id = ?`).bind(job.id).run();
    return { status: 'running', progress: 60, next: { taskId: 'late-refine', stage: 'refine', quality: null } };
  });
  await runDurableObjectAlarm(stub(job.id));
  expect(await row(job.id)).toMatchObject({ status: stored.includes("'cancelled'") ? 'cancelled' : 'failed', provider_job_id: 'late-refine', progress: 0 });
  expect(cancelRemote).toHaveBeenCalledWith('recorded-only', expect.objectContaining({ taskId: 'late-refine' }), expect.anything());
  expect(finish).not.toHaveBeenCalled();
  expect(await runDurableObjectAlarm(stub(job.id))).toBe(false);
});

it('concurrent cancellation and duplicate delivery converge on one unchanged terminal state', async () => {
  const job = await insert();
  const cancelled = await Promise.all([cancelJob(env, userId, job.id, 'First reason'), cancelJob(env, userId, job.id, 'Other reason')]);
  expect(cancelled[0]).toEqual(cancelled[1]);
  expect(cancelled[0]).toMatchObject({ status: 'cancelled', costCredits: null });
  expect(await Promise.all([startJob(messages[0], env), startJob(messages[0], env)])).toEqual(['skipped', 'skipped']);
  expect(await cancelJob(env, userId, job.id)).toEqual(cancelled[0]);
  expect(start).not.toHaveBeenCalled();
});

it('refuses retrying a succeeded job even when it retains a complete valid request', async () => {
  const job = await insert();
  await env.DB.prepare("UPDATE generation_jobs SET status = 'succeeded' WHERE id = ?").bind(job.id).run();
  await expect(retryJob(env, userId, job.id)).rejects.toMatchObject({ status: 409 });
  expect((await env.DB.prepare('SELECT id FROM generation_jobs').all()).results).toHaveLength(1);
  expect(messages).toHaveLength(1);
});

it('does not make a historical failed/Cancelled row retryable', async () => {
  const job = await insert();
  await env.DB.prepare("UPDATE generation_jobs SET status = 'failed',error = 'Cancelled' WHERE id = ?").bind(job.id).run();
  await expect(retryJob(env, userId, job.id)).rejects.toMatchObject({ status: 409 });
  expect(messages).toHaveLength(1);
});
