import { env } from 'cloudflare:test';
import { beforeEach, expect, it } from 'vitest';
import { json, registerUser, request, requestAs, resetDatabase, type TestUser } from './helpers';
import type { Scene } from '../../shared/scene';
import { sampleObjects } from '../../shared/scene-creation';
let user: TestUser;
beforeEach(async () => { await resetDatabase(); user = await registerUser('free-creation@example.test'); });
const input = () => ({ requestId: crypto.randomUUID(), project: { kind: 'new', title: 'First production', category: 'stage-design' },
  title: 'My scene', discipline: 'game', bounds: {width: 12, depth: 8, height: 4} });
const create = (body: unknown, owner = user) => requestAs(owner, '/api/scenes/create', json('POST', body));
const count = async (table: string) => (await env.DB.prepare(`SELECT COUNT(*) AS n FROM ${table}`).first<{n:number}>())!.n;
it('concurrent and lost-ack retries return one project, one scene and one first take, without credit activity', async () => {
  const body = input();
  const responses = await Promise.all([create(body), create(body), create(body)]);
  expect(responses.map(r=>r.status)).toEqual([201,201,201]);
  const scenes = await Promise.all(responses.map(r=>r.json() as Promise<Scene>));
  expect(new Set(scenes.map(s=>s.id)).size).toBe(1);
  expect(scenes[0]).toMatchObject({discipline:'game',bounds:body.bounds});
  expect(await count('projects')).toBe(1); expect(await count('scenes')).toBe(1); expect(await count('takes')).toBe(1);
  expect(await count('generation_jobs')).toBe(0);
  const replay = await (await create(body)).json() as Scene;
  expect(replay.id).toBe(scenes[0].id);
  const takes = await (await requestAs(user, `/api/scenes/${replay.id}/takes`)).json() as {takes:{id:string;current:boolean}[]};
  expect(takes.takes).toHaveLength(1); expect(takes.takes[0].current).toBe(true);
});
it('keeps existing project ownership and explicit discipline; rejects altered retries and malformed bodies', async () => {
  const body = input(); const original = await (await create(body)).json() as Scene;
  const other = await registerUser('other-free@example.test');
  const existing = {...input(),project:{kind:'existing',id:original.projectId}};
  expect((await create(existing, other)).status).toBe(404);
  expect((await create(existing)).status).toBe(201);
  expect(await count('projects')).toBe(1);
  expect((await create({...body,discipline:'film'})).status).toBe(409);
  expect((await create({...body,requestId:'bad'})).status).toBe(400);
  expect((await create({...body,bounds:{width:-1,depth:8,height:4}})).status).toBe(400);
  expect((await request('/api/scenes/create',json('POST',body))).status).toBe(401);
});
it('rolls back project, scene and take together and resumes the same receipt after an interrupted write', async () => {
  const body = input();
  await env.DB.prepare("CREATE TRIGGER fail_first_scene BEFORE INSERT ON scenes BEGIN SELECT RAISE(ABORT, 'simulated scene write interruption'); END").run();
  try { expect((await create(body)).status).toBe(500); }
  finally { await env.DB.prepare('DROP TRIGGER fail_first_scene').run(); }
  expect(await count('projects')).toBe(0); expect(await count('scenes')).toBe(0); expect(await count('takes')).toBe(0);
  const receipt = await env.DB.prepare('SELECT scene_id FROM scene_creations WHERE request_id=?').bind(body.requestId).first<{scene_id:string}>();
  expect((await create(body)).status).toBe(201);
  expect((await (await create(body)).json() as Scene).id).toBe(receipt!.scene_id);
  expect(await count('projects')).toBe(1); expect(await count('takes')).toBe(1);
});
it('a completed replay returns current edits and never resurrects a deleted scene', async () => {
  const body = input(); const scene = await (await create(body)).json() as Scene;
  const changed = await requestAs(user,`/api/scenes/${scene.id}`,json('PUT',{baseRevision:scene.revision,objects:[],title:'Edited scene'}));
  expect(changed.status).toBe(200);
  expect((await (await create(body)).json() as Scene).title).toBe('Edited scene');
  expect((await requestAs(user,`/api/scenes/${scene.id}`,{method:'DELETE'})).status).toBe(204);
  expect((await create(body)).status).toBe(409);
  expect(await count('scenes')).toBe(0);
});
it('a free sample creates its measured rooms in the same single operation, replays to the same scene and refuses a sample that does not fit', async () => {
  const body = {...input(), title: 'Three-room exhibition', bounds: {width: 24, depth: 18, height: 12}, sample: 'three-room'};
  const [first, second] = await Promise.all([create(body), create(body)]);
  expect([first.status, second.status]).toEqual([201, 201]);
  const scene = await first.json() as Scene;
  expect((await second.json() as Scene).id).toBe(scene.id);
  const stored = await (await requestAs(user, `/api/scenes/${scene.id}`)).json() as Scene;
  expect(stored.objects.map(o => o.name)).toEqual(['Entrance', 'Projection', 'Quiet exit']);
  expect(stored.objects.every(o => o.status === 'blockout')).toBe(true);
  expect(await count('projects')).toBe(1); expect(await count('scenes')).toBe(1); expect(await count('takes')).toBe(1);
  expect(await count('generation_jobs')).toBe(0);
  const tooSmall = {...input(), sample: 'three-room', bounds: {width: 2, depth: 2, height: 2}};
  expect((await create(tooSmall)).status).toBe(422);
  expect(await count('projects')).toBe(1); expect(await count('scenes')).toBe(1);
  expect((await create({...input(), sample: 'unknown'})).status).toBe(400);
});
const lookUp = (requestId: string, owner = user) => requestAs(owner, `/api/scene-creations/${requestId}`);
it('says whether a request committed: its scene, deleted since, or nothing, and writes nothing', async () => {
  const body = input();
  expect((await lookUp(body.requestId)).status).toBe(404);
  const scene = await (await create(body)).json() as Scene;
  const stored = async () => [await count('scene_creations'), await count('projects'), await count('scenes'), await count('takes')];
  const before = await stored();
  const found = await lookUp(body.requestId);
  expect(found.headers.get('cache-control')).toContain('no-store');
  expect(await found.json()).toEqual({ state: 'saved', scene: { id: scene.id, projectId: scene.projectId, title: 'My scene' } });
  // A scene with the same title from another request is never taken for this one.
  const twin = input();
  expect((await lookUp(twin.requestId)).status).toBe(404);
  expect(await stored()).toEqual(before);
  expect((await requestAs(user, `/api/scenes/${scene.id}`, { method: 'DELETE' })).status).toBe(204);
  expect(await (await lookUp(body.requestId)).json()).toEqual({ state: 'deleted' });
});
it('gives another account and a signed-out caller nothing about a request', async () => {
  const body = input(); const scene = await (await create(body)).json() as Scene;
  const other = await registerUser('other-lookup@example.test');
  const refused = await lookUp(body.requestId, other);
  expect(refused.status).toBe(404);
  const text = await refused.text();
  expect(text).not.toContain(scene.id); expect(text).not.toContain('My scene');
  // It names only the caller's own account, for a page still showing another one.
  expect(JSON.parse(text)).toMatchObject({ details: { account: other.id } });
  expect(text).not.toContain(user.id);
  // The same answer as for a request that never existed.
  expect((JSON.parse(text) as { error: string }).error).toBe((await (await lookUp(crypto.randomUUID(), other)).json() as { error: string }).error);
  expect((await request(`/api/scene-creations/${body.requestId}`)).status).toBe(401);
});
it('does not call an interrupted, uncommitted creation saved', async () => {
  const body = input();
  await env.DB.prepare("CREATE TRIGGER fail_lookup_scene BEFORE INSERT ON scenes BEGIN SELECT RAISE(ABORT, 'simulated scene write interruption'); END").run();
  try { expect((await create(body)).status).toBe(500); }
  finally { await env.DB.prepare('DROP TRIGGER fail_lookup_scene').run(); }
  expect(await count('scene_creations')).toBe(1);
  expect((await lookUp(body.requestId)).status).toBe(404);
  const scene = await (await create(body)).json() as Scene;
  expect(await (await lookUp(body.requestId)).json()).toMatchObject({ state: 'saved', scene: { id: scene.id } });
});
it('leaves every sample room room to grow, so the suggested first edit saves', async () => {
  const scene = await (await create({ ...input(), sample: 'three-room', bounds: { width: 24, depth: 18, height: 12 } })).json() as Scene;
  expect(scene.objects.map(o => [o.size.width, o.size.depth, o.size.height])).toEqual([[4, 3, 3], [6, 4, 3], [4, 3, 3]]);
  for (const room of scene.objects) for (const axis of ['width', 'depth'] as const) {
    const current = await (await requestAs(user, `/api/scenes/${scene.id}`)).json() as Scene;
    const edit = (size: number) => requestAs(user, `/api/scenes/${scene.id}/ops`, json('POST', { baseRevision: revision, ops: [{ type: 'resize', id: room.id, size: { ...room.size, [axis]: size } }] }));
    let revision = current.revision;
    const grown = await edit(room.size[axis] * 1.25);
    expect(grown.status).toBe(200);
    revision = (await (await requestAs(user, `/api/scenes/${scene.id}`)).json() as Scene).revision;
    expect((await edit(room.size[axis])).status).toBe(200);
  }
});
it('still lays the sample out where the rooms only just fit', () => {
  expect(sampleObjects('three-room', { width: 14, depth: 4, height: 3 }).map(o => o.position.x)).toEqual([-5, 0, 5]);
  expect(sampleObjects('three-room', { width: 10, depth: 7, height: 3 })).toHaveLength(3);
});
it('says one broken rule once, however many objects it is broken against', async () => {
  const scene = await (await create({ ...input(), sample: 'three-room', bounds: { width: 24, depth: 18, height: 12 } })).json() as Scene;
  const projection = scene.objects.find(o => o.name === 'Projection')!;
  const refused = await requestAs(user, `/api/scenes/${scene.id}/ops`, json('POST', { baseRevision: scene.revision, ops: [{ type: 'resize', id: projection.id, size: { ...projection.size, width: 10 } }] }));
  expect(refused.status).toBe(422);
  const answer = await refused.json() as { error: string; details: unknown[] };
  expect(answer.error).toBe('Sibling objects in the same group overlap');
  expect(answer.details).toHaveLength(2);
});
