/** #445: frames of a compiled take follow its score. Expected places and light levels are worked out here from the cue times. */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import { rotate, sub } from '../../../shared/lens/geometry';
import { buildFrozenNativeTake, compileFrozenNativeTake } from '../../../shared/native/frozen-take';
import { legacyToScore48 } from '../../../shared/playback/score48';
import { encodeCompiledBundle } from '../compiled-take';
import { renderFrame } from '../frame';
import { scoreAt } from '../score-state';
import { frameTimes, takeAt, validatePlan, type RecordedTrace, type ShotPlan } from '../shot';
import { renderStill } from '../still';
import { readTake, TakeError } from '../take-manifest';
import { TICKS_PER_SECOND as S } from '../timebase';
import { planFor } from './shot-plan';

type V = [number, number, number];
const point = ([x, y, z]: V) => ({ x, y, z });
const optics = { sensorFormat: 'Super 35 (4-perf)', sensorWidth: 24.89, sensorHeight: 18.66, focalLength: 25, focusDistance: 5, aperture: 2.8, aspect: '16:9' };
const pose = (id: string, position: V, rotation: V = [0, 0, 0]) => ({ id, name: id, position: point(position), rotation: point(rotation), visible: true });
const object = (id: string, position: V, over: Record<string, unknown> = {}) => ({ ...pose(id, position), kind: 'volume', parentId: null, size: { width: 1, height: 1, depth: 1 }, provenance: 'exact', params: {}, materialId: null, fidelity: 'authored', files: [], ...over });
const LAMP = { type: 'profile', mode: '1ch', channel: 1, universe: 1, address: 1, colour: '#ffffff', purpose: '', offset: 0, positionId: 'bar', focus: point([0, 0, -5]), beamAngle: 20, lumens: 1000, level: 0.5 };
const support = { type: 'bar', label: 'Bar', length: 4, height: 3 };

const track = (id: string, kind: string, target: string, param: string, base: number) => ({ id, target: { kind, id: target }, param, base });
const cue = (id: string, trigger: object, changes: [string, [number, number][], string?][], order = 0) => ({ id, order, trigger, changes: changes.map(([trackId, points, curve = 'linear']) => ({ trackId, curve, points: points.map(([at, value]) => ({ at: at * S, value })) })) });
const time = (at: number) => ({ type: 'time', at: at * S }), manual = (at: number) => ({ type: 'manual', at: at * S });
const score = (tracks: object[], cues: object[], over: object = {}) => ({ version: 1, frameRate: { num: 24, den: 1 }, durationTicks: 10 * S, loop: null, tracks, cues, ...over });

async function compiled(playing: object, objects: object[] = [object('block', [0, 0, -5])]) {
  const sealed = await buildFrozenNativeTake({ projectId: 'p', sceneId: 's', takeId: 'take', sceneRevision: 3 }, { version: 1, units: 'm', id: 's', revision: 3, definitions: [], instances: [] }, [], {
    cameraLighting: { cameras: [{ ...pose('cam', [0, 0, 0]), optics }], fixtures: [{ ...pose('lamp', [0, 3, -5]), lighting: LAMP }], positions: [{ ...pose('bar', [0, 3, -5]), support }] },
    score: playing, scene: { objects, files: [], materials: [], collision: [] } });
  const result = await compileFrozenNativeTake(sealed.manifest, sealed.digest, async hash => sealed.files.get(hash) ?? null);
  const bundle = encodeCompiledBundle(result.bytes, sealed.files);
  return { ...result, bundle, sealed, take: readTake(bundle, result.digest) };
}
type Compiled = Awaited<ReturnType<typeof compiled>>;
const planOf = (t: Compiled, inputs: RecordedTrace['inputs'] = [], over: Partial<ShotPlan> = {}): ShotPlan => ({ ...planFor(t.digest, 'engine'), take: { takeId: 'take', takeDigest: t.digest, sceneRevision: 3 }, camera: { id: 'cam', revision: 3 }, lighting: [{ id: 'lamp', revision: 3 }],
  frames: { first: 0, last: 239 }, shutter: { angleDeg: 0, samples: 1 }, trace: { takeDigest: t.digest, inputs }, ...over });
const go = (cueId: string, at: number, seconds: number, seq = 1) => ({ seq, kind: 'go' as const, cueId, tick: at * S, wallMs: seconds * 1000 });
/** The project time and the take at a time in seconds. Whole frames at 24 fps only. */
const at = (t: Compiled, seconds: number, inputs?: RecordedTrace['inputs']) => {
  const plan = planOf(t, inputs); validatePlan(plan, t.take);
  const { samples: [s] } = frameTimes(plan, t.take)[seconds * 24], now = takeAt(t.take, plan.trace, s).manifest;
  return { project: s.projectTick / S, place: (id: string) => now.instances.find(i => i.id === id)?.position_m, lamp: now.lights.find(l => l.id === 'lamp'), cam: now.cameras[0] };
};
const close = (a: number | undefined, b: number, why = '') => assert.ok(a !== undefined && Math.abs(a - b) < 1e-9, `${why}: ${a} is not ${b}`);

test('an object moves with its cue, frame by frame', async () => {
  const t = await compiled(score([track('x', 'object', 'block', 'move-x', 0)], [cue('slide', time(1), [['x', [[2, 4]]]])]));
  for (const [s, x] of [[0, 0], [1, 0], [1.5, 1], [2, 2], [3, 4], [9, 4]]) close(at(t, s).place('block')!.x, x, `${s} s`);
  // Seen in the picture: 1 m to the right on its front face, 4.5 m away.
  const { meta } = renderFrame(t.take, planOf(t), 36, 'engine'), W = meta.width;
  const half = 24.89 / 2 / 25, x = (m: number, away: number) => (1 + m / away / half) * W / 2;
  close(Math.round(meta.landmarks.block.centroidX / W * 20), Math.round((x(0.5, 4.5) + x(1.5, 4.5)) / 2 / W * 20));
  assert.deepEqual(meta.projectTicks, [1.5 * S]);
});

test('a step at a cue shows in the frame at that very time, not one later', async () => {
  const t = await compiled(score([track('seen', 'object', 'block', 'visible', 0)], [cue('show', time(1), [['seen', [[0, 1]], 'step']])]));
  assert.equal(at(t, 1 - 1 / 24).place('block'), undefined);
  assert.ok(at(t, 1).place('block'));
  assert.ok(t.take.manifest.instances.some(i => i.id === 'block'), 'the saved scene keeps it');
});

test('a manual cue holds until its recorded Go, and a Go that does not fit is refused', async () => {
  const t = await compiled(score([track('x', 'object', 'block', 'move-x', 0)], [cue('wait', manual(1), [['x', [[1, 2]]]]), cue('later', time(1.5), [['x', [[0, 9]], 'step']])]));
  for (const [s, project, x] of [[0.5, 0.5, 0], [1, 1, 0], [2.5, 1, 0], [3, 1, 0], [3.25, 1.25, 0.5], [3.5, 1.5, 9]]) {
    const now = at(t, s, [go('wait', 1, 3)]);
    close(now.project, project, `${s} s`); close(now.place('block')!.x, x, `${s} s`);
  }
  close(at(t, 9).project, 1, 'without a Go it holds to the end');
  assert.throws(() => at(t, 0, [go('wait', 1, 0.5)]), /does not release that cue/);
  assert.throws(() => at(t, 0, [go('wait', 1, 3), go('wait', 1, 4, 2)]), /does not release that cue/);
  assert.throws(() => at(t, 0, [go('later', 1.5, 3)]), /unknown hold/);
  assert.throws(() => validatePlan(planOf(t, [go('wait', 1, 0.5)]), t.take), /does not release that cue/, 'before any frame is made');
  const two = await compiled(score([], [cue('first', manual(1), []), cue('second', manual(2), [])]));
  assert.throws(() => at(two, 0, [go('second', 2, 3)]), /does not release that cue/, 'the first one is still held');
  close(at(two, 9, [go('first', 1, 3), go('second', 2, 8, 2)]).project, 3);
});

test('a looping score starts again, and its cue fires in every pass', async () => {
  const t = await compiled(score([track('x', 'object', 'block', 'move-x', 0)], [cue('slide', time(1), [['x', [[1, 1]]]])], { loop: { start: 0, end: 2 * S } }));
  for (const [s, project, x] of [[1.5, 1.5, 0.5], [2, 0, 0], [3.5, 1.5, 0.5], [4 - 1 / 24, 2 - 1 / 24, 23 / 24]]) { const now = at(t, s); close(now.project, project); close(now.place('block')!.x, x, `${s} s`); }
  // The last tick before the loop goes back still shows the end of the pass.
  assert.deepEqual(scoreAt(t.take.playback!.score, [], 2 * S - 1, m => new Error(m)).values.map(v => v.value), [(S - 1) / S]);
});

test('a light fades, and goes with its bar, taking its aim along', async () => {
  const t = await compiled(score([track('fade', 'light', 'lamp', 'intensity', 1), track('dip', 'light', 'bar', 'intensity', 1), track('up', 'light', 'bar', 'move-y', 0), track('swing', 'light', 'bar', 'turn', 0)],
    [cue('go', time(1), [['fade', [[2, 0]]], ['dip', [[1, 0.5]]], ['up', [[2, 1]]], ['swing', [[2, 90]]]])]));
  const full = at(t, 0).lamp!.intensityCd;
  close(t.take.manifest.lights[0].intensityCd, full);
  close(at(t, 1.5).lamp!.intensityCd / full, 0.75 * 0.75, 'half way down, times the bar');
  const now = at(t, 2).lamp!;
  close(now.intensityCd / full, 0.5 * 0.5);
  close(now.position_m.y, 3.5);
  // It hangs over (0, 0, −5) and looks straight down; turned about the vertical it still does.
  for (const [k, v] of [['x', 0], ['y', -1], ['z', 0]] as const) close(now.beam!.direction[k], v, k);
  assert.equal(at(t, 3).lamp!.intensityCd, 0);
});

test('a lamp turned by a cue keeps its aim in its own frame', async () => {
  const t = await compiled(score([track('swing', 'object', 'lamp', 'turn', 0), track('away', 'object', 'lamp', 'move-x', 0)], [cue('go', time(0), [['swing', [[0, 90]], 'step'], ['away', [[0, 2]], 'step']])]));
  const now = at(t, 1).lamp!, own = sub(LAMP.focus, point([0, 3, -5])), want = rotate(own, point([0, 90, 0]));
  close(now.position_m.x, 2);
  close(now.beam!.direction.y, want.y / 3); close(now.beam!.direction.x, want.x / 3);
});

test('a camera moves with its cue', async () => {
  const t = await compiled(score([track('push', 'camera', 'cam', 'move-z', 0), track('pan', 'camera', 'cam', 'turn', 0)], [cue('go', time(1), [['push', [[1, -2]]], ['pan', [[1, 90]]]])]));
  const { cam } = at(t, 2);
  close(cam.position_m.z, -2); close(cam.target_m.x, -1); close(cam.target_m.z, -2);
  const [before, after] = [0, 36].map(i => renderFrame(t.take, planOf(t), i, 'engine').meta.landmarks.block?.pixels ?? 0);
  assert.ok(before > 0 && after !== before);
});

test('what stands on a moved object goes with it, and a door that is hidden closes its wall', async () => {
  const wall = object('wall', [0, 0, -5], { kind: 'wall', size: { width: 6, height: 3, depth: 0.2 } }), door = object('door', [0, -0.4, -5], { kind: 'opening', parentId: 'wall', params: { type: 'door' }, size: { width: 1, height: 2.2, depth: 0.2 } });
  const t = await compiled(score([track('x', 'object', 'table', 'move-x', 0), track('shut', 'object', 'door', 'visible', 1)], [cue('go', time(1), [['x', [[0, 3]], 'step'], ['shut', [[0, 0]], 'step']])]), [wall, door, object('table', [0, 0, -9]), object('cup', [0, 1, -9], { parentId: 'table' })]);
  close(at(t, 2).place('cup')!.x, 3); close(at(t, 0).place('cup')!.x, 0);
  const middle = (i: number) => renderFrame(t.take, planOf(t), i, 'engine').meta.landmarks;
  assert.ok(middle(0).table && !middle(48).table, 'the table is seen through the open door only');
});

test('several shutter samples each show their own moment', async () => {
  const t = await compiled(score([track('x', 'object', 'block', 'move-x', 0)], [cue('slide', time(0), [['x', [[1, 24]]]])]));
  const plan = planOf(t, [], { shutter: { angleDeg: 180, samples: 2 }, frames: { first: 0, last: 3 } }), [frame] = frameTimes(plan, t.take);
  // One metre a frame; the shutter is open for half of it and sampled at an eighth and three eighths.
  assert.deepEqual(frame.samples.map(s => takeAt(t.take, plan.trace, s).manifest.instances[0].position_m.x), [0.125, 0.375]);
  assert.notDeepEqual(renderFrame(t.take, plan, 1, 'engine').linear, renderFrame(t.take, { ...plan, shutter: { angleDeg: 0, samples: 1 } }, 1, 'engine').linear);
});

test('a 48 kHz score gives the same frames as the same score in fine ticks', async () => {
  const fine = score([track('x', 'object', 'block', 'move-x', 0)], [cue('slide', manual(1), [['x', [[2, 4]]]])]);
  const [a, b] = [await compiled(fine), await compiled(legacyToScore48(fine))];
  assert.notEqual(a.digest, b.digest);
  const seen = (t: Compiled, s: number) => { const now = at(t, s, [go('slide', 1, 2)]); return [now.project, now.place('block')]; };
  for (const s of [0.5, 2, 3]) assert.deepEqual(seen(a, s), seen(b, s));
  close(at(b, 3, [go('slide', 1, 2)]).place('block')!.x, 2);
});

test('a cue that waits for a visitor does not fire, and the frame says so', async () => {
  const t = await compiled(score([track('x', 'object', 'block', 'move-x', 0)], [cue('enter', { type: 'zone-entry', zoneId: 'hall', after: 0, rearm: 'once' }, [['x', [[0, 9]], 'step']])]));
  close(at(t, 5).place('block')!.x, 0);
  assert.deepEqual(renderFrame(t.take, planOf(t), 0, 'engine').meta.notShown!.map(n => n.id), ['enter']);
  const still = renderStill(t.bundle, { takeDigest: t.digest, cameraId: 'cam', profile: 'preview', seed: 7, width: 320, height: 180 }, 'engine');
  assert.deepEqual(still.metadata.notShown!.map(n => n.id), ['score']);
});

test('a cue whose target the take does not hold is named by the frame', async () => {
  const t = await compiled(score([track('x', 'object', 'block', 'move-x', 0), track('gone', 'object', 'chair', 'move-x', 0), track('dark', 'light', 'spot', 'intensity', 1), track('hum', 'media', 'speaker', 'gain', 0)],
    [cue('near', time(1), [['x', [[0, 1]], 'step']]), cue('both', time(2), [['gone', [[0, 1]], 'step'], ['dark', [[0, 0]], 'step'], ['x', [[0, 2]], 'step']]), cue('sound', time(3), [['hum', [[0, 1]], 'step']])]));
  assert.deepEqual(renderFrame(t.take, planOf(t), 0, 'engine').meta.notShown, [{ id: 'both', reason: 'it changes chair, spot, which this take does not hold' }]);
  close(at(t, 3).place('block')!.x, 2, 'the rest of the cue is shown');
});

test('the score file is checked against the take', async () => {
  const t = await compiled(score([], [])), hash = t.sealed.manifest.score!.sha256;
  const edit = (change: (files: Record<string, string>) => void) => { const b = JSON.parse(Buffer.from(t.bundle).toString()) as { files: Record<string, string> }; change(b.files); return Buffer.from(JSON.stringify(b)); };
  const refuses = (code: string, run: () => unknown) => assert.throws(run, (e: unknown) => e instanceof TakeError && e.code === code);
  refuses('missing', () => readTake(edit(f => { delete f[hash]; }), t.digest));
  refuses('file', () => readTake(edit(f => { f[hash] = Buffer.from(JSON.stringify(score([], [], { durationTicks: 5 }))).toString('base64'); }), t.digest));
  refuses('missing', () => encodeCompiledBundle(t.bytes, new Map()));
  assert.equal(createHash('sha256').update(Buffer.from((JSON.parse(Buffer.from(t.bundle).toString()) as { files: Record<string, string> }).files[hash], 'base64')).digest('hex'), hash);
});
