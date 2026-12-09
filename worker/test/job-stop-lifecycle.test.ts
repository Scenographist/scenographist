import { env, runDurableObjectAlarm, runInDurableObject } from 'cloudflare:test';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { cancelJob, insertJob, retryJob } from '../services/jobs';
import { registerAdapter, type PollResult } from '../services/adapters';
import { overrideProvider } from '../services/providers';
import { handleGenerationBatch, startJob, MAX_START_ATTEMPTS, type GenerationMessage } from '../queue';
import { SubmissionBusy } from '../lib/providerHttp';
import { registerUser, resetDatabase } from './helpers';

let userId: string;
let messages: GenerationMessage[];
const restores: (() => void)[] = [];
const start = vi.fn(async () => ({ taskId: 'remote', stage: 'model', quality: null }));
const poll = vi.fn<() => Promise<PollResult>>();
const cancelRemote = vi.fn(async () => {});
const finish = vi.fn(async () => {});
const stub = (id: string) => env.GENERATION_JOB.get(env.GENERATION_JOB.idFromName(id));
const row = (id: string) => env.DB.prepare('SELECT status,status_reason,cost_credits,provider_job_id,progress FROM generation_jobs WHERE id = ?').bind(id).first();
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

it('marks a revoked dispatch blocked with a reason, no provider work and no retained quote', async () => {
  const job = await insert();
  restores.push(overrideProvider('tripo', { termsStatus: 'blocked', checkedOn: '2026-12-09', doc: 'Recorded revoked permission' }));
  await expect(startJob(messages[0], env)).rejects.toThrow(/blocked/);
  expect(await row(job.id)).toMatchObject({ status: 'blocked', status_reason: expect.stringMatching(/blocked/), cost_credits: null });
  expect(start).not.toHaveBeenCalled();
  await expect(retryJob(env, userId, job.id)).rejects.toMatchObject({ status: 409 });
});

it('records unknown paid submission outcomes as interrupted, never automatically resubmits, and creates one manual continuation', async () => {
  const job = await insert();
  start.mockRejectedValue(new Error('Recorded lost response'));
  const ack = vi.fn(), retry = vi.fn();
  await handleGenerationBatch({ messages: [{ body: messages[0], attempts: 1, ack, retry }] } as unknown as MessageBatch<GenerationMessage>, env);
  expect(await row(job.id)).toMatchObject({ status: 'interrupted', status_reason: expect.stringMatching(/unknown/) });
  expect(ack).toHaveBeenCalledOnce(); expect(retry).not.toHaveBeenCalled();
  expect(await startJob(messages[0], env)).toBe('skipped');
  await runDurableObjectAlarm(stub(job.id));
  expect(start).toHaveBeenCalledOnce();
  const next = await Promise.allSettled([retryJob(env, userId, job.id), retryJob(env, userId, job.id)]);
  expect(new Set(next.flatMap(result => result.status === 'fulfilled' ? [result.value.id] : [])).size).toBe(1);
  expect((await env.DB.prepare('SELECT id FROM generation_jobs WHERE retry_of = ?').bind(job.id).all()).results).toHaveLength(1);
});

it('ends a persisted in-flight poll as interrupted without replaying the provider stage', async () => {
  const job = await insert(); await startJob(messages[0], env);
  await runInDurableObject(stub(job.id), async (_instance, state) => {
    const saved = await state.storage.get<Record<string, unknown>>('job');
    await state.storage.put('job', { ...saved, pollInFlight: true });
  });
  await runDurableObjectAlarm(stub(job.id));
  expect(await row(job.id)).toMatchObject({ status: 'interrupted', status_reason: expect.stringMatching(/Processing interrupted/) });
  expect(poll).not.toHaveBeenCalled();
  expect(await runDurableObjectAlarm(stub(job.id))).toBe(false);
});

it('retains and cancels a paid next-stage identity returned after cancellation, without reviving progress', async () => {
  const job = await insert(); await startJob(messages[0], env);
  poll.mockImplementation(async () => {
    await env.DB.prepare("UPDATE generation_jobs SET status = 'cancelled',status_reason = 'Owner stopped',progress = 0 WHERE id = ?").bind(job.id).run();
    return { status: 'running', progress: 60, next: { taskId: 'late-refine', stage: 'refine', quality: null } };
  });
  await runDurableObjectAlarm(stub(job.id));
  expect(await row(job.id)).toMatchObject({ status: 'cancelled', status_reason: 'Owner stopped', provider_job_id: 'late-refine', progress: 0 });
  expect(cancelRemote).toHaveBeenCalledWith('recorded-only', expect.objectContaining({ taskId: 'late-refine' }), expect.anything());
  expect(finish).not.toHaveBeenCalled();
  expect(await runDurableObjectAlarm(stub(job.id))).toBe(false);
});

it('preserves cancellation while successful output storage is in flight and never invokes the application hook', async () => {
  const job = await insert(); await startJob(messages[0], env);
  poll.mockResolvedValue({ status: 'succeeded', outputs: [{ url: '', format: 'json', body: '{}' }] });
  const put = env.BUCKET.put.bind(env.BUCKET);
  vi.spyOn(env.BUCKET, 'put').mockImplementation(async (...args) => {
    await env.DB.prepare("UPDATE generation_jobs SET status = 'cancelled',status_reason = 'Owner stopped' WHERE id = ?").bind(job.id).run();
    return put(...args);
  });
  await runDurableObjectAlarm(stub(job.id));
  expect(await row(job.id)).toMatchObject({ status: 'cancelled', status_reason: 'Owner stopped' });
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

it('releases a claimed quote when cancellation wins before any provider call', async () => {
  const job = await insert(), referenceKey = `users/${userId}/reference.png`;
  await env.BUCKET.put(referenceKey, new Uint8Array([1]));
  const get = env.BUCKET.get.bind(env.BUCKET);
  vi.spyOn(env.BUCKET, 'get').mockImplementation(async (...args) => {
    // Recorded accounting fixture, not a production price. Cancellation occurs
    // after the claim during local input preparation, before adapter.start.
    await env.DB.prepare("UPDATE generation_jobs SET cost_credits = 20,status = 'cancelled',status_reason = 'Owner stopped' WHERE id = ?").bind(job.id).run();
    return get(...args);
  });
  // The runtime supports legacy stored prompt references as in #87's fixture;
  // assigning the extended value first preserves that compatibility test.
  const message = { ...messages[0], referenceKey };
  expect(await startJob(message, env)).toBe('skipped');
  expect(await row(job.id)).toMatchObject({ status: 'cancelled', cost_credits: null });
  expect(start).not.toHaveBeenCalled();
});

it('ends exhausted explicit pre-acceptance rejections as interrupted without retaining a quote', async () => {
  const job = await insert();
  start.mockImplementation(async () => {
    await env.DB.prepare('UPDATE generation_jobs SET cost_credits = 20 WHERE id = ?').bind(job.id).run();
    throw new SubmissionBusy();
  });
  const ack = vi.fn(), retry = vi.fn();
  await handleGenerationBatch({ messages: [{ body: messages[0], attempts: MAX_START_ATTEMPTS, ack, retry }] } as unknown as MessageBatch<GenerationMessage>, env);
  expect(await row(job.id)).toMatchObject({ status: 'interrupted', status_reason: expect.stringMatching(/busy/), cost_credits: null });
  expect(ack).toHaveBeenCalledOnce(); expect(retry).not.toHaveBeenCalled();
});
