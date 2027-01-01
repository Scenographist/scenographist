import { env } from 'cloudflare:test';
import { beforeEach, expect, it } from 'vitest';
import { expireDeleted, json, registerUser, request, requestAs, resetDatabase, type TestUser } from './helpers';
import { assumedSizes } from '../../shared/assumed-sizes';
import { sceneSchema, type Scene } from '../../shared/scene';
import { NO_BRIEF_TEXT, sampleContent, sceneCreationSchema, SHOWN_ACCOUNT_HEADER } from '../../shared/scene-creation';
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
it('writes nothing when the page still shows another account than the browser is signed in to', async () => {
  const other = await registerUser('shown-elsewhere@example.test');
  const body = {...input(), brief: 'A private hall for one account only.'};
  const from = (shown: string, path = '/api/scenes/create', data: unknown = body) => {
    const init = json('POST', data);
    return requestAs(user, path, {...init, headers: {...init.headers, [SHOWN_ACCOUNT_HEADER]: shown}});
  };
  expect((await from(other.id)).status).toBe(401);
  expect((await from(other.id, '/api/projects', {title: 'Private hall', category: 'stage-design', chatType: 'concept'})).status).toBe(401);
  expect(await count('scene_creations')).toBe(0); expect(await count('projects')).toBe(0); expect(await count('scenes')).toBe(0);
  // The same flow's other writes, into a project this session does own.
  const own = await (await create(input())).json() as Scene;
  const brief = {projectId: own.projectId, brief: body.brief, discipline: 'stage'};
  for (const path of ['/api/breakdowns', '/api/breakdowns/manual', '/api/breakdowns/deterministic'])
    expect((await from(other.id, path, brief)).status, path).toBe(401);
  expect(await count('breakdowns')).toBe(0);
  const image = await requestAs(user, '/api/assets', {method: 'POST', headers: {'Content-Type': 'image/png', [SHOWN_ACCOUNT_HEADER]: other.id}, body: new Uint8Array([0x89, 0x50, 0x4e, 0x47])});
  expect(image.status).toBe(401);
  expect((await env.BUCKET.list({prefix: `users/${user.id}/`})).objects).toEqual([]);
  expect((await from(user.id)).status).toBe(201);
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
  await expireDeleted();
  expect((await create(body)).status).toBe(409);
  expect(await count('scenes')).toBe(0);
});
it('the sample before Harbour light still completes a request that names it: its measured rooms in the same single operation, replays to the same scene and refuses a sample that does not fit', async () => {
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

const BRIEF = `INT. SYNTHETIC HALL, NIGHT.\n${'A ring truss over three stepped platforms. '.repeat(12)}Last words of the brief.`;
const readBrief = (id: string, owner = user) => requestAs(owner, `/api/scenes/${id}/brief`);
it('keeps the whole brief with a free scene for its owner only, outside the scene and its takes', async () => {
  const body = { ...input(), brief: BRIEF };
  const created = await create(body);
  expect(created.status).toBe(201);
  const text = await created.text();
  const scene = JSON.parse(text) as Scene;
  expect(text).not.toContain('Last words');
  const read = await readBrief(scene.id);
  expect(read.headers.get('cache-control')).toContain('no-store');
  expect(await read.json()).toEqual({ brief: BRIEF });
  // A take, and so a review link or an export made from it, never carries it.
  const row = await env.DB.prepare('SELECT t.snapshot, s.graph FROM takes t JOIN scenes s ON s.id=t.scene_id WHERE s.id=?').bind(scene.id).first<{ snapshot: string; graph: string }>();
  expect(row!.snapshot + row!.graph).not.toContain('Last words');
  // The same request again is the same scene; another brief is another request.
  expect((await (await create(body)).json() as Scene).id).toBe(scene.id);
  expect((await create({ ...body, brief: 'Another brief' })).status).toBe(409);
  // Its owner's own read of the scene says there is one, outside the document (#362).
  const named = await requestAs(user, `/api/scenes/${scene.id}`);
  expect(named.headers.get('x-scene-has-brief')).toBe('1');
  const document = await named.text();
  expect(document).not.toMatch(/brief/i);
  expect(() => sceneSchema.parse(JSON.parse(document))).not.toThrow();
  const takes = await requestAs(user, `/api/scenes/${scene.id}/takes`), { takes: [take] } = await takes.clone().json() as { takes: { id: string }[] };
  for (const copy of [takes, await requestAs(user, `/api/takes/${take.id}`), await requestAs(user, `/api/projects/${scene.projectId}/scenes`)]) {
    expect(copy.status).toBe(200);
    expect(copy.headers.has('x-scene-has-brief')).toBe(false);
    expect(await copy.text()).not.toMatch(/brief/i);
  }
  const other = await registerUser('other-brief@example.test');
  const unnamed = await requestAs(other, `/api/scenes/${scene.id}`);
  expect([unnamed.status, unnamed.headers.has('x-scene-has-brief')]).toEqual([404, false]);
  const refused = await readBrief(scene.id, other);
  expect(refused.status).toBe(404);
  expect(await refused.text()).not.toContain('Last words');
  expect((await request(`/api/scenes/${scene.id}/brief`)).status).toBe(401);
});
it('answers no brief for a scene without one, and refuses an empty or an oversized brief without writing', async () => {
  const scene = await (await create(input())).json() as Scene;
  expect(await (await readBrief(scene.id)).json()).toEqual({ brief: null });
  expect((await requestAs(user, `/api/scenes/${scene.id}`)).headers.has('x-scene-has-brief')).toBe(false);
  expect((await readBrief('missing')).status).toBe(404);
  const before = await count('scene_creations');
  expect((await create({ ...input(), brief: '  ' })).status).toBe(400);
  expect((await create({ ...input(), brief: 'x'.repeat(20_001) })).status).toBe(400);
  expect(await count('scene_creations')).toBe(before);
  expect((await create({ ...input(), brief: 'x'.repeat(20_000) })).status).toBe(201);
});
it('reads the brief of a scene confirmed from a breakdown, but not the filler of one started without a brief', async () => {
  const { projectId } = await (await create(input())).json() as Scene;
  const row = { element: 'Plinth', type: 'set', quantity: 1, size: { width: 1, depth: 1, height: 1 }, material: '', sourcePhrase: null };
  const confirmed = async (brief: string) => {
    const draft = await requestAs(user, '/api/breakdowns/manual', json('POST', { projectId, requestId: crypto.randomUUID(), brief, discipline: 'stage', rows: [row] }));
    expect(draft.status).toBeLessThan(300);
    const { id } = await draft.json() as { id: string };
    const scene = await requestAs(user, `/api/breakdowns/${id}/confirm`, json('POST', {}));
    expect(scene.status).toBeLessThan(300);
    return (await scene.json() as Scene).id;
  };
  expect(await (await readBrief(await confirmed('One plinth for a synthetic sculpture.'))).json()).toEqual({ brief: 'One plinth for a synthetic sculpture.' });
  expect(await (await readBrief(await confirmed(NO_BRIEF_TEXT))).json()).toEqual({ brief: null });
});
it('hides the kept brief with its deleted scene, deletes it for good with it, and a replay still never brings the scene back', async () => {
  const body = { ...input(), brief: BRIEF };
  const scene = await (await create(body)).json() as Scene;
  expect((await requestAs(user, `/api/scenes/${scene.id}`, { method: 'DELETE' })).status).toBe(204);
  expect((await readBrief(scene.id)).status).toBe(404);
  expect(await (await lookUp(body.requestId)).json()).toEqual({ state: 'deleted' });
  // While the scene can be restored, so can its brief (#353).
  expect((await requestAs(user, `/api/deleted/scenes/${scene.id}/restore`, { method: 'POST' })).status).toBe(204);
  expect(await (await readBrief(scene.id)).json()).toEqual({ brief: BRIEF });
  expect((await requestAs(user, `/api/scenes/${scene.id}`, { method: 'DELETE' })).status).toBe(204);
  await expireDeleted();
  const receipt = await env.DB.prepare('SELECT request FROM scene_creations WHERE request_id=?').bind(body.requestId).first<{ request: string }>();
  expect(receipt!.request).not.toContain('Last words');
  // The brief is gone from the receipt, which is not a changed request.
  const replay = await create(body);
  expect(replay.status).toBe(409);
  expect(await replay.text()).toContain('its scene was deleted');
  const altered = await create({ ...body, title: 'Another title' });
  expect([altered.status, await altered.text()]).toEqual([409, expect.stringContaining('Creation request changed')]);
  expect(await (await lookUp(body.requestId)).json()).toEqual({ state: 'deleted' });
  expect(await count('scenes')).toBe(0);
});
it('keeps no brief of a creation that never completed, and keeps the one of the retry that did', async () => {
  const body = { ...input(), brief: BRIEF };
  const stored = async () => (await env.DB.prepare('SELECT request FROM scene_creations').first<{ request: string }>())!.request;
  await env.DB.prepare("CREATE TRIGGER fail_first_scene BEFORE INSERT ON scenes BEGIN SELECT RAISE(ABORT, 'simulated scene write interruption'); END").run();
  try { expect((await create(body)).status).toBe(500); }
  finally { await env.DB.prepare('DROP TRIGGER fail_first_scene').run(); }
  expect(await stored()).not.toMatch(/brief|Last words/);
  const scene = await (await create(body)).json() as Scene;
  expect(await (await readBrief(scene.id)).json()).toEqual({ brief: BRIEF });
  expect(await stored()).toBe(JSON.stringify(sceneCreationSchema.parse(body)));
});
it('lets one brief win when the first two requests of one id carry different ones', async () => {
  const body = { ...input(), brief: 'One brief' }, other = { ...body, brief: 'Another brief' };
  const replies = await Promise.all([create(body), create(other)]);
  expect(replies.map(r => r.status).sort()).toEqual([201, 409]);
  const won = replies[0].status === 201 ? body : other;
  const scene = await (await create(won)).json() as Scene;
  expect(await (await readBrief(scene.id)).json()).toEqual({ brief: won.brief });
  expect(await count('scenes')).toBe(1);
});
it('keeps the earlier sample as it was, with room for every room to grow', async () => {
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
it('still lays the earlier sample out where the rooms only just fit', () => {
  expect(sampleContent('three-room', { width: 14, depth: 4, height: 3 }).objects.map(o => o.position.x)).toEqual([-5, 0, 5]);
  expect(sampleContent('three-room', { width: 10, depth: 7, height: 3 }).objects).toHaveLength(3);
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
it('opens the scene when only the brief lookup fails', async () => {
  const scene = await (await create({ ...input(), brief: BRIEF })).json() as Scene;
  await env.DB.prepare('ALTER TABLE scene_creations RENAME TO scene_creations_away').run();
  try {
    const opened = await requestAs(user, `/api/scenes/${scene.id}`);
    expect([opened.status, opened.headers.has('x-scene-has-brief')]).toEqual([200, false]);
    expect(((await opened.json()) as Scene).id).toBe(scene.id);
  } finally {
    await env.DB.prepare('ALTER TABLE scene_creations_away RENAME TO scene_creations').run();
  }
});
it('keeps the scene when its brief cannot be removed, so that deleting again removes both', async () => {
  const scene = await (await create({ ...input(), brief: BRIEF })).json() as Scene;
  expect((await requestAs(user, `/api/scenes/${scene.id}`, { method: 'DELETE' })).status).toBe(204);
  await env.DB.prepare("CREATE TRIGGER fail_brief_removal BEFORE UPDATE ON scene_creations BEGIN SELECT RAISE(ABORT, 'simulated interruption'); END").run();
  try {
    await expect(expireDeleted()).rejects.toThrow('1 final deletions failed');
    expect(await count('scenes')).toBe(1);
  } finally { await env.DB.prepare('DROP TRIGGER fail_brief_removal').run(); }
  await expireDeleted();
  expect(await count('scenes')).toBe(0);
  expect((await env.DB.prepare('SELECT request FROM scene_creations').first<{ request: string }>())!.request).not.toContain('Last words');
});
const DEFAULTS = {width: 24, depth: 18, height: 12};
it('marks only the sizes the request names that are the default, the same after a lost answer and in Take 1', async () => {
  const body = {...input(), bounds: {...DEFAULTS, width: 9}, assumedBounds: ['width', 'height']};
  const scene = await (await create(body)).json() as Scene;
  const marks = {version: 1, room: {assumed: {height: 12}}, parts: []};
  // 9 m is nobody's default, and the 18 m depth was not named: a person may have typed it.
  expect(assumedSizes(scene)).toEqual(marks);
  const again = await (await create(body)).json() as Scene;
  expect(again).toEqual(scene);
  expect(await count('scenes')).toBe(1);
  const take = await env.DB.prepare('SELECT snapshot FROM takes WHERE scene_id=?').bind(scene.id).first<{snapshot: string}>();
  expect(assumedSizes(JSON.parse(take!.snapshot) as Scene)).toEqual(marks);
  // The list belongs to the request: another list is another request.
  expect((await create({...body, assumedBounds: ['height']})).status).toBe(409);
});
it('marks nothing on a request that names no size, on a size of the project, or on a sample', async () => {
  const unnamed = await (await create({...input(), bounds: DEFAULTS})).json() as Scene;
  expect(assumedSizes(unnamed)).toBeNull();
  const venue = await requestAs(user, `/api/projects/${unnamed.projectId}`, json('PATCH', {spatialConstraints: {width: 24}}));
  expect(venue.status).toBe(200);
  const named = {project: {kind: 'existing', id: unnamed.projectId}, bounds: DEFAULTS, assumedBounds: ['width', 'depth', 'height']};
  const hall = await (await create({...input(), ...named})).json() as Scene;
  expect(assumedSizes(hall)!.room).toEqual({assumed: {depth: 18, height: 12}});
  const sample = await (await create({...input(), ...named, sample: 'harbour-light'})).json() as Scene;
  expect(assumedSizes(sample)).toBeNull();
});
