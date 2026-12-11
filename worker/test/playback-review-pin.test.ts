import { beforeEach, describe, expect, it } from 'vitest';
import { env } from 'cloudflare:test';
import type { Scene } from '../../shared/scene';
import { experienceOf, experienceOp } from '../../shared/lens/experience/saved';
import { pinOperationKey, pinRequest, playbackRef, readPlaybackRef, reopenFromComment } from '../../shared/playback/review-pin';
import { framesToTicks, seconds } from '../../shared/playback/ticks';
import { writeScene } from '../services/scene';
import { json, registerUser, request, requestAs, resetDatabase, type TestUser } from './helpers';
import { threeRoomScene, threeRoomScore } from '../../tests/fixtures/playback/three-room';

type Thread = { id: string; stopId: string | null; body: string; takeId?: string };
let owner: TestUser, scene: Scene;
const score = () => { const s = threeRoomScore(); s.cues = s.cues.map((c) => (c.id === 'cue-b-hold' ? { ...c, stopId: 'stop-b' } : c)); return s; };
const pin = { takeId: '', cueId: 'cue-b-hold', tick: seconds(20) + framesToTicks(12, { num: 25, den: 1 }) };

async function revision() { return (await env.DB.prepare('SELECT revision FROM scenes WHERE id = ?').bind(scene.id).first<{ revision: number }>())!.revision; }
async function link(access: 'comment' | 'view', takeId: string) {
  const r = await requestAs(owner, `/api/scenes/${scene.id}/review-links`, json('POST', { access, takeId }));
  expect(r.status).toBe(201);
  return ((await r.json()) as { token: string }).token;
}
const post = (token: string, body: unknown, key?: string) =>
  request(`/api/review/${token}/comments`, { ...json('POST', body), headers: { 'Content-Type': 'application/json', ...(key ? { 'Idempotency-Key': key } : {}) } });
const threads = async (token: string) => ((await (await request(`/api/review/${token}/comments`)).json()) as { threads: Thread[] }).threads;

beforeEach(async () => {
  await resetDatabase();
  owner = await registerUser('pin-owner@example.test');
  const p = await requestAs(owner, '/api/projects', json('POST', { title: 'Synthetic', category: 'stage-design', chatType: 'concept' }));
  const projectId = ((await p.json()) as { id: string }).id;
  scene = (await (await requestAs(owner, `/api/projects/${projectId}/scenes`, json('POST', { title: 'Three rooms', bounds: { width: 24, depth: 8, height: 6 } }))).json()) as Scene;
  expect((await writeScene(env, owner.id, scene.id, { baseRevision: await revision(), ops: [experienceOp(experienceOf(threeRoomScene())!)] } as never, 'test', 'drawn')).status).toBe(200);
});
async function takeA() {
  const r = await requestAs(owner, `/api/scenes/${scene.id}/takes`, json('POST', { name: 'Take A' }));
  return ((await r.json()) as { id: string }).id;
}

describe('#386 review pins through the accepted comment contract', () => {
  it('attaches a cue and tick to a comment on the frozen take, anchored to the cue stop', async () => {
    const take = await takeA();
    const token = await link('comment', take);
    const req = pinRequest({ ...pin, takeId: take }, score(), take, { authorName: 'Ada', body: 'Fade starts late' });
    if (!req.ok) throw new Error(req.error);
    expect(req.body.stopId).toBe('stop-b');
    expect((await post(token, req.body, pinOperationKey())).status).toBe(201);
    const [t] = await threads(token);
    expect(t.stopId).toBe('stop-b');
    expect(readPlaybackRef(t.body)).toEqual({ takeId: take, cueId: 'cue-b-hold', tick: pin.tick });
    expect(t.body).toContain(`(00:00:20:12)`);
  });

  it('keeps the pin when the live cue label changes, and resolves a missing historical cue as unavailable', () => {
    const s = score();
    const text = playbackRef({ ...pin, takeId: 'take-a' }, s);
    const renamed = { ...s, cues: s.cues.map((c) => (c.id === 'cue-b-hold' ? { ...c, label: 'Renamed fade' } : c)) };
    expect(reopenFromComment(text, { id: 'take-a', score: renamed })).toEqual({ ok: true, takeId: 'take-a', tick: pin.tick, cueId: 'cue-b-hold', notice: null });
    const without = { ...s, cues: s.cues.filter((c) => c.id !== 'cue-b-hold') };
    expect(reopenFromComment(text, { id: 'take-a', score: without })).toEqual({ ok: true, takeId: 'take-a', tick: pin.tick, cueId: null, notice: 'Cue cue-b-hold is not in this take; showing the pinned time instead' });
    expect(reopenFromComment(text, { id: 'take-b', score: s })).toEqual({ ok: false, error: "Take take-a is not available, so this comment's position cannot be shown" });
    expect(reopenFromComment('Plain comment', { id: 'take-a', score: s })).toEqual({ ok: false, error: 'This comment has no playback position' });
  });

  it('navigates back from a stored comment to the pinned playback position', async () => {
    const take = await takeA();
    const token = await link('comment', take);
    const req = pinRequest({ ...pin, takeId: take }, score(), take, { authorName: 'Ada', body: 'Here' });
    if (!req.ok) throw new Error(req.error);
    await post(token, req.body);
    const [t] = await threads(token);
    expect(reopenFromComment(t.body, { id: take, score: score() })).toMatchObject({ ok: true, tick: pin.tick, cueId: 'cue-b-hold' });
  });

  it('a lost response retried with the same operation key stores one comment', async () => {
    const take = await takeA();
    const token = await link('comment', take);
    const req = pinRequest({ ...pin, takeId: take }, score(), take, { authorName: 'Ada', body: 'Once' });
    if (!req.ok) throw new Error(req.error);
    const key = pinOperationKey();
    expect((await post(token, req.body, key)).status).toBe(201); // response "lost"
    const again = await post(token, req.body, key);
    expect([again.status, ((await again.json()) as { replayed?: boolean }).replayed]).toEqual([200, true]);
    expect(await threads(token)).toHaveLength(1);
    expect(key).toMatch(/^[A-Za-z0-9_-]{8,100}$/);
  });

  it('refuses pins on another take, cues without a stop, view-only links and other accounts', async () => {
    const take = await takeA();
    const s = score();
    expect(pinRequest({ ...pin, takeId: 'take-other' }, s, take, { authorName: 'Ada', body: 'x' })).toEqual({ ok: false, error: `This review link shows take ${take}; a pin on take take-other needs that take's link` });
    expect(pinRequest({ takeId: take, cueId: 'cue-open', tick: 0 }, s, take, { authorName: 'Ada', body: 'x' })).toEqual({ ok: false, error: 'Only a cue placed at a journey stop can be pinned in review for now' });
    const view = await link('view', take);
    const req = pinRequest({ ...pin, takeId: take }, s, take, { authorName: 'Ada', body: 'x' });
    if (!req.ok) throw new Error(req.error);
    expect((await post(view, req.body)).status).toBe(403);
    const stranger = await registerUser('pin-stranger@example.test');
    expect((await requestAs(stranger, `/api/takes/${take}`)).status).toBe(404);
    expect((await requestAs(stranger, `/api/scenes/${scene.id}/review`)).status).toBe(404);
  });

  it('reopens a saved pin on its take after the live scene is revised', async () => {
    const take = await takeA();
    const token = await link('comment', take);
    const req = pinRequest({ ...pin, takeId: take }, score(), take, { authorName: 'Ada', body: 'Before revision' });
    if (!req.ok) throw new Error(req.error);
    await post(token, req.body);
    const plan = experienceOf(threeRoomScene())!; plan.zones = plan.zones.map((z) => ({ ...z, name: `${z.name} (revised)` }));
    expect((await writeScene(env, owner.id, scene.id, { baseRevision: await revision(), ops: [experienceOp(plan)] } as never, 'test', 'drawn')).status).toBe(200);
    const [t] = await threads(token);
    expect(t.stopId).toBe('stop-b');
    expect(reopenFromComment(t.body, { id: take, score: score() })).toMatchObject({ ok: true, takeId: take, tick: pin.tick });
  });
});
