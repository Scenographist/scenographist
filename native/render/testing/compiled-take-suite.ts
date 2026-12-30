/** #445: the renderer reads a real compiled take. Expected positions and light levels are worked out here, not taken from the renderer. */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { Q1_FIXTURE } from '../../../shared/acceptance/q1-fixture';
import { buildFrozenNativeTake, compileFrozenNativeTake, nativeWorldPoint } from '../../../shared/native/frozen-take';
import { emptyScore48 } from '../../../shared/playback/score48';
import { directLight } from '../../compute/light';
import { encodeCompiledBundle } from '../compiled-take';
import { renderFrame } from '../frame';
import { inspectPng } from '../png';
import { resolveScene } from '../scene';
import { renderStill, verifyStill, type StillRequest } from '../still';
import { readTake, TakeError } from '../take-manifest';
import { planFor } from './shot-plan';

type V = [number, number, number];
const optics = { sensorFormat: 'Super 35 (4-perf)', sensorWidth: 24.89, sensorHeight: 18.66, focalLength: 25, focusDistance: 5, aperture: 2.8, aspect: '16:9' };
/** Half the framed height over the distance: the gate is the full width cut to 16:9. */
const HALF = 24.89 / (16 / 9) / 2 / 25;
const point = ([x, y, z]: V) => ({ x, y, z });
const camera = (position: V, rotation: V, over = {}) => ({ id: 'cam', name: 'Camera', position: point(position), rotation: point(rotation), visible: true, optics: { ...optics, ...over } });
const lamp = (over: { lumens?: number | null } & Record<string, unknown>, position: V = [0, 3, 0]) => ({ id: 'lamp', name: 'Lamp', position: point(position), rotation: point([0, 0, 0]), visible: true,
  lighting: { type: 'profile', mode: 'Basic', channel: 1, universe: 1, address: 1, colour: '#ffffff', purpose: '', positionId: null, offset: 0, focus: point([0, 0, 0]), beamAngle: 20, ...(over.lumens === null ? {} : { lumens: 1000 }), ...Object.fromEntries(Object.entries(over).filter(([, v]) => v !== null)) } });
const panel = (id: string, width: number, height: number, depth: number) => ({ version: 1, units: 'm', id, revision: 0, name: id, kind: 'panel', width, height, depth });
const placed = (id: string, definitionId: string | null, position: V, rotation: V = [0, 0, 0], parentId: string | null = null, materialOverrides = {}) =>
  ({ id, definitionId, parentId, position, rotation, locked: false, materialOverrides });
const paint = { id: 'paint', name: 'Paint', color: '#ffffff', roughness: 1, metalness: 0 };

async function compiled(world: { id?: string; revision?: number; definitions: object[]; instances: object[] }, o: { cameras?: object[]; fixtures?: object[]; score?: unknown; materials?: typeof paint[]; source?: object } = {}) {
  const sealed = await buildFrozenNativeTake({ projectId: 'p', sceneId: 's', takeId: 'take', sceneRevision: 7, ...o.source }, { version: 1, units: 'm', id: 's', revision: 7, ...world }, o.materials ?? [paint],
    { cameraLighting: o.cameras || o.fixtures ? { cameras: o.cameras ?? [], fixtures: o.fixtures ?? [], positions: [] } : undefined, score: o.score });
  const result = await compileFrozenNativeTake(sealed.manifest, sealed.digest, async hash => sealed.files.get(hash) ?? null);
  return { sealed, ...result, bundle: encodeCompiledBundle(result.bytes, sealed.files) };
}
type Take = Awaited<ReturnType<typeof compiled>>;
const still = (t: Take, over: Partial<StillRequest> = {}) => renderStill(t.bundle, { takeDigest: t.digest, cameraId: 'cam', profile: 'preview', seed: 7, ...over }, 'test-engine');
const refuses = (code: string, run: () => unknown) => assert.throws(run, (e: unknown) => e instanceof TakeError && e.code === code);

const corners = JSON.parse(readFileSync(new URL('../../../tests/fixtures/native-takes/q1-opening-corners.json', import.meta.url), 'utf8')) as { takes: Record<'A' | 'B', { takeDigest: string; compiledDigest: string; corners: V[] }> };
/** The Q1 opening as `native-q1-opening.test.ts` seals it. The middle of its pose in take B is 0.5 m along +Z. */
const q1 = (label: 'A' | 'B', o: { cameras?: object[] } = {}) => {
  const { opening, takes, base } = Q1_FIXTURE, revision = takes[label].sceneRevision;
  return compiled({
    id: base.sceneId, revision,
    definitions: [{ ...panel(opening.id, Number(opening.outer.w), Number(opening.outer.h), Number(opening.outer.d)), revision, name: 'Framed opening', kind: 'frame', openingWidth: Number(opening.aperture[label].w), openingHeight: Number(opening.aperture[label].h) }],
    instances: [placed(opening.id, opening.id, [-3.2, 0, label === 'A' ? -1 : -0.5], [0, 90, 0])],
  }, { ...o, materials: [], source: { projectId: 'fixture', sceneId: base.sceneId, ...takes[label] } });
};

for (const label of ['A', 'B'] as const) test(`the still of take ${label} shows the opening where its frozen corners are`, async () => {
  // The camera stands 5 m from the wall and looks along -X. Its right is then -Z.
  const eye: V = [1.8, 1.1, -0.8], take = await q1(label, { cameras: [camera(eye, [0, 90, 0])] });
  assert.deepEqual(take.compiled.instances[0].openingCorners, corners.takes[label].corners);
  const { raster, metadata, png } = still(take, { width: 640, height: 360, exposure: 4 }), { width: W, height: H } = raster;
  const ids = resolveScene(readTake(take.bundle, take.digest)).instances.map(i => i.id);
  const at = ([, y, z]: V, d = 5): [number, number] => [(1 - (z - eye[2]) / d / HALF / (16 / 9)) * W / 2, (1 - (y - eye[1]) / d / HALF) * H / 2];
  const seen = (x: number, y: number) => { const i = raster.ids[Math.floor(y) * W + Math.floor(x)]; return i < 0 ? null : ids[i]; };
  const box = corners.takes[label].corners.map(c => at(c)), middle = at([0, 1, corners.takes[label].corners.reduce((n, c) => n + c[2], 0) / 4]);
  assert.equal(seen(...middle), null, 'the opening is open');
  // The near face is 0.05 m closer than the corners' plane, so its edge falls up to a pixel inside them.
  for (const [i, [x, y]] of box.entries()) {
    const sx = Math.sign(middle[0] - x), sy = Math.sign(middle[1] - y);
    assert.equal(seen(x + 3 * sx, y + 3 * sy), null, `corner ${i}: open just inside`);
    assert.match(String(seen(x - 2 * sx, y + 8 * sy)), /^opening\/native:opening:(left|right)$/, `corner ${i}: a post beside it`);
    assert.match(String(seen(x + 8 * sx, y - 2 * sy)), /^opening\/native:opening:(top|bottom)$/, `corner ${i}: a rail beyond it`);
  }
  const wide = Math.abs(box[1][0] - box[0][0]);
  assert.ok(Math.abs(wide - (Number(Q1_FIXTURE.opening.aperture[label].w) / 5 / HALF / (16 / 9)) * W / 2) < 1e-9);
  assert.deepEqual(metadata.take, { takeId: take.compiled.source.takeId, takeDigest: take.digest, sceneRevision: take.compiled.source.sceneRevision, frozenTakeDigest: take.sealed.digest });
  assert.deepEqual(verifyStill(png, metadata), []);
  assert.deepEqual(still(take, { width: 640, height: 360, exposure: 4 }).png, png);
});

test('the Q1 takes rendered are the ones whose corners are recorded', async () => {
  for (const label of ['A', 'B'] as const) {
    const take = await q1(label), read = readTake(take.bundle, corners.takes[label].compiledDigest);
    assert.equal(read.frozenTakeDigest, corners.takes[label].takeDigest);
    assert.equal(read.manifest.instances.length, 5);
  }
});

test('turned groups place every corner where the compiled matrix does', async () => {
  const take = await compiled({ definitions: [panel('board', 2, 1, 0.1), { ...panel('rows', 4, 1.4, 3), kind: 'seating', rows: 3, seatsPerRow: 4, rise: 0.3 }], instances: [
    placed('outer', null, [1, 2, 3], [20, 40, -15]), placed('inner', 'board', [0.5, -1, 0.25], [10, -70, 35], 'outer'), placed('seats', 'rows', [2, 0, 0], [0, 25, 0], 'inner'),
  ] });
  const scene = resolveScene(readTake(take.bundle, take.digest));
  for (const [id, local] of [['inner', [[-1, 0, -0.05], [1, 1, 0.05]]], ['seats', [[-2, 0, -1.5], [2, 0, 0.5]]]] as [string, V[]][]) {
    const matrix = take.compiled.instances.find(i => i.id === id)!.worldMatrix;
    const mine = scene.triangles.filter(t => scene.instances[t.instance].id.startsWith(`${id}/`)).flatMap(t => t.p);
    assert.ok(mine.length >= 36);
    for (const corner of local) {
      const want = nativeWorldPoint(matrix, corner), nearest = Math.min(...mine.map(p => Math.hypot(...p.map((v, k) => v - want[k]))));
      // Stored positions are 32-bit numbers.
      if (id === 'inner') assert.ok(nearest < 1e-6, `${id} ${nearest}`);
    }
    const inverse = (p: V) => { const d = p.map((v, k) => v - matrix[12 + k]); return [0, 1, 2].map(i => matrix[i * 4] * d[0] + matrix[i * 4 + 1] * d[1] + matrix[i * 4 + 2] * d[2]); };
    const { min, max } = take.compiled.definitions.find(d => d.id === (id === 'inner' ? 'board' : 'rows'))!.bounds;
    for (const p of mine) inverse(p).forEach((v, k) => assert.ok(v > min[k] - 1e-6 && v < max[k] + 1e-6, `${id} leaves its bounds`));
  }
});

test('a rolled camera turns the picture, and a picture of another shape is refused', async () => {
  // A small board 1 m up at 5 m. Rolled 90° about its own axis, the camera sees +Y to its right.
  const world = { definitions: [panel('board', 0.2, 0.2, 0.02)], instances: [placed('b', 'board', [0, 0.9, -5])] };
  const find = async (roll: number) => {
    const { raster: r } = still(await compiled(world, { cameras: [camera([0, 0, 0], [0, 0, roll])] }), { width: 320, height: 180 });
    const hit = Array.from(r.ids.keys()).filter(i => r.ids[i] >= 0);
    return [hit.reduce((n, i) => n + (i % r.width) + 0.5, 0) / hit.length, hit.reduce((n, i) => n + Math.floor(i / r.width) + 0.5, 0) / hit.length];
  };
  const off = (1 / 5 / HALF) * 90, near = (a: number[], b: number[]) => a.forEach((v, k) => assert.ok(Math.abs(v - b[k]) < 0.75, `${a} is not ${b}`));
  near(await find(0), [160, 90 - off]);
  near(await find(-90), [160 - off, 90]);
  near(await find(90), [160 + off, 90]);
  const take = await compiled(world, { cameras: [camera([0, 0, 0], [0, 0, 0], { aspect: '2.39:1' })] });
  refuses('camera', () => still(take));
  assert.equal(still(take, { width: 320, height: 134 }).metadata.height, 134);
});

test('a lamp gives the light its lumens and beam say', async () => {
  // Looking straight down on a white floor. 1000 lm in an even 20° cone, from 3 m.
  const world = { definitions: [panel('floor', 6, 0.1, 6)], instances: [placed('floor', 'floor', [0, -0.1, 0], [0, 0, 0], null, { 'native:floor:body': 'paint' })] };
  const centre = async (fixture: object, exposure?: number) => {
    const { raster: r } = still(await compiled(world, { cameras: [camera([0.001, 4, 0], [-90, 0, 0])], fixtures: [fixture] }), { width: 320, height: 180, samples: 1, exposure });
    return (x: number) => { const px = Math.floor(160 + (x / 4 / HALF) * 90); return Array.from(r.linear.subarray((90 * 320 + px) * 3, (90 * 320 + px) * 3 + 3)); };
  };
  const lux = 1000 / (2 * Math.PI * (1 - Math.cos(Math.PI / 18))) / 9, near = (a: number, b: number) => assert.ok(Math.abs(a / b - 1) < 0.01, `${a} is not ${b}`);
  const plain = await centre(lamp({}));
  near(plain(0)[0], 0.08 + lux / Math.PI);
  // The cone is 0.53 m in radius on the floor; past it there is only the fill light.
  near(plain(0.7)[0], 0.08);
  near((await centre(lamp({ level: 0.5 }), 0.01))(0)[0], (0.08 + lux / 2 / Math.PI) * 0.01);
  // Half the peak at 10° off the axis, a tenth at 20°. The floor there is further away and turned: cos³.
  const soft = await centre(lamp({ fieldAngle: 40 })), direct = soft(0)[0] - 0.08;
  for (const [degrees, share] of [[10, 0.5], [20, 0.1]]) {
    const a = (degrees * Math.PI) / 180;
    assert.ok(Math.abs((soft(3 * Math.tan(a))[0] - 0.08) / direct / (share * Math.cos(a) ** 3) - 1) < 0.06, `${degrees}°`);
  }
  // The light estimate has the same beam: a point facing up at each angle, 3 m below the lamp.
  const softTake = await compiled(world, { fixtures: [lamp({ fieldAngle: 40 })] }), reach = (degrees: number) => 3 * Math.tan((degrees * Math.PI) / 180);
  const { points } = directLight(softTake.bundle, { takeDigest: softTake.digest, points: [0, 10, 20].map(d => ({ id: `${d}`, position_m: [reach(d), 0, 0] as V, normal: [0, 1, 0] as V })) });
  for (const [i, degrees, share] of [[1, 10, 0.5], [2, 20, 0.1]]) assert.ok(Math.abs(points[i].lux / points[0].lux / (share * Math.cos((degrees * Math.PI) / 180) ** 3) - 1) < 1e-6, `estimate at ${degrees}°`);
  const red = (await centre(lamp({ colour: '#ff0000' })))(0);
  near(red[0], 0.08 + lux / Math.PI); near(red[1], 0.08);
});

test('what the picture leaves out is listed with it', async () => {
  const take = await compiled({ definitions: [panel('board', 2, 1, 0.1)], instances: [placed('b', 'board', [0, 0, -4], [0, 0, 0], null, { 'native:board:body': 'steel' })] }, {
    cameras: [camera([0, 0.5, 0], [0, 0, 0])], materials: [{ ...paint, id: 'steel', metalness: 1 }], score: emptyScore48(),
    fixtures: [{ ...lamp({ lumens: null }), id: 'unknown' }, { ...lamp({ gobo: 'bars' }), id: 'shaped' }, { ...lamp({}, [0, 0, 0]), id: 'self' }, { ...lamp({ lumens: null }), id: 'hidden', visible: false }],
  });
  const { metadata, png } = still(take);
  assert.deepEqual(metadata.notShown!.map(n => n.id), ['steel', 'self', 'shaped', 'unknown', 'score']);
  assert.deepEqual(metadata.lights.map(l => l.id), ['shaped']);
  assert.equal(inspectPng(png).width, 320);
  const plan = planFor(take.digest, 'test-engine'), read = readTake(take.bundle, take.digest);
  const mine: typeof plan = { ...plan, take: { takeId: 'take', takeDigest: take.digest, sceneRevision: 7 }, camera: { id: 'cam', revision: 7 }, lighting: [{ id: 'shaped', revision: 7 }], trace: null };
  const { meta } = renderFrame(read, mine, 0, 'test-engine');
  assert.equal(meta.take.takeDigest, take.digest);
  assert.deepEqual(meta.notShown!.map(n => n.id), ['steel', 'self', 'shaped', 'unknown']);
  // The estimate leaves out the same things. Under the lamp, 3 m down, it gives the lumens spread over the cone.
  const estimate = directLight(take.bundle, { takeDigest: take.digest, points: [{ id: 'p', position_m: [0, 0, 0], normal: [0, 1, 0] }] });
  assert.ok(Math.abs(estimate.points[0].lux / (1000 / (2 * Math.PI * (1 - Math.cos(Math.PI / 18))) / 9) - 1) < 1e-9);
  assert.deepEqual([estimate.points[0].lights.map(l => l.id), estimate.notShown], [['shaped'], metadata.notShown]);
});

test('changed or missing bytes, and settings that cannot be used, are refused', async () => {
  const take = await compiled({ definitions: [panel('board', 2, 1, 0.1)], instances: [placed('b', 'board', [0, 0, -4])] }, { cameras: [camera([0, 0.5, 0], [0, 0, 0])] });
  const edit = (change: (b: { compiled: string; files: Record<string, string> }) => void) => { const b = JSON.parse(Buffer.from(take.bundle).toString()); change(b); return Buffer.from(JSON.stringify(b)); };
  const mesh = take.compiled.definitions[0].mesh.sha256, flip = (text: string) => { const b = Buffer.from(text, 'base64'); b[b.length - 1] ^= 1; return b.toString('base64'); };
  refuses('digest', () => readTake(take.bundle, take.sealed.digest));
  refuses('digest', () => readTake(edit(b => { b.compiled = flip(b.compiled); }), take.digest));
  refuses('file', () => readTake(edit(b => { b.files[mesh] = flip(b.files[mesh]); }), take.digest));
  refuses('missing', () => readTake(edit(b => { delete b.files[mesh]; }), take.digest));
  refuses('missing', () => encodeCompiledBundle(take.bytes, new Map()));
  refuses('camera', () => still(take, { cameraId: 'other' }));
  for (const exposure of [0, -1, NaN, Infinity]) refuses('number', () => still(take, { exposure }));
});
