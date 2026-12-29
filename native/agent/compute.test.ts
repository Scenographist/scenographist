/**
 * CPU reference recipes (#31, #372, #393), checked against values worked out by
 * hand from the authored fixture, then run through the agent. CPU evidence
 * only: no GPU, no simulated GPU, no model.
 */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readdirSync } from 'node:fs';
import { test } from 'node:test';
import { fleetAssignmentSchema } from '../../shared/fleet';
import { deviceNameKind } from '../../shared/device-class';
import { packGlb, unitCube } from '../../shared/export/box-glb';
import { renderMask, type Camera, type TargetBox } from '../../shared/reconstruction/fit';
import { packMasks } from '../../shared/reconstruction/integration';
import { readWavInfo, readWavSamples } from '../../shared/sound/wav';
import { synthesizeAmbience } from '../compute/ambience';
import { fitMasks } from '../compute/fit';
import { blocks, directLight } from '../compute/light';
import { measureTake } from '../compute/measure';
import { length, scale, sub, type Vec3 } from '../render/math';
import type { Triangle } from '../render/scene';
import { outputBackendRecord, selectBackend } from '../render/backend';
import { frozenFixture, KEY_LIGHT } from '../render/testing/frozen-fixture';
import { deviceClassOf } from './http-client';
import { probeIsolation } from './isolation';
import { RECIPES } from './recipes';
import { enrolledAgent, tempConfig } from './testing/harness';
import { MockControlPlane } from './testing/mock-control-plane';

const near = (actual: number | null, expected: number, tolerance = 1e-9) => assert.ok(actual !== null && Math.abs(actual - expected) <= tolerance, `${actual} is not ${expected}`);
const take = await frozenFixture();

test('geometry: size, area and volume match the authored dimensions, for scene objects and native parts', async () => {
  const { objects, ...result } = measureTake(take.bundle, take.digest), byId = Object.fromEntries(objects.map(o => [o.id, o]));
  near(byId.floor.volume_m3, 8 * 0.1 * 8);
  near(byId.floor.area_m2, 2 * (64 + 0.8 + 0.8));
  near(byId['exhibit-1'].volume_m3, 0.7 ** 3);
  // A 3 × 2 m frame less a 2 × 1.5 m opening, 0.1 m deep, turned to run along Z. The frame itself is a group and has no surface.
  const frame = objects.filter(o => o.id.startsWith('opening/')), edge = (k: 'min' | 'max', f: (...n: number[]) => number) => f(...frame.map(o => o.bounds_m[k][2]));
  assert.deepEqual([frame.length, byId.opening], [4, undefined]);
  near(frame.reduce((n, o) => n + o.volume_m3!, 0), (6 - 3) * 0.1, 1e-6);
  near(edge('max', Math.max) - edge('min', Math.min), 3, 1e-6);
  // Turned 30°, so its bounds grow and its volume does not.
  near(byId['exhibit-2'].volume_m3, 0.7 ** 3);
  near(byId['exhibit-2'].bounds_m.max[0] - byId['exhibit-2'].bounds_m.min[0], 0.7 * (Math.cos(Math.PI / 6) + 0.5));
  assert.ok(!('notShown' in result));
  const other = await frozenFixture({ take: 'B', objects: xs => xs.map(o => (o.id === 'speaker' ? { ...o, kind: 'prop' } : o)) });
  assert.deepEqual(measureTake(other.bundle, other.digest).notShown, [{ id: 'speaker', reason: 'it is drawn as a box of its size' }]);
  assert.throws(() => measureTake(take.bundle, other.digest), /does not match the pinned/);
});

test('geometry: an open surface has an area and no volume', async () => {
  // A 1 m cube without one of its 12 triangles, as an uploaded model.
  const { positions, indices } = unitCube(), corners = Buffer.from(Float32Array.from(positions).buffer), order = Buffer.from(Uint32Array.from(indices.slice(3)).buffer);
  const bytes = packGlb({ asset: { version: '2.0' }, scene: 0, scenes: [{ nodes: [0] }], nodes: [{ mesh: 0 }], meshes: [{ primitives: [{ attributes: { POSITION: 0 }, indices: 1 }] }],
    accessors: [{ bufferView: 0, componentType: 5126, count: positions.length / 3, type: 'VEC3', min: [-0.5, -0.5, -0.5], max: [0.5, 0.5, 0.5] }, { bufferView: 1, componentType: 5125, count: order.length / 4, type: 'SCALAR' }],
    bufferViews: [{ buffer: 0, byteOffset: 0, byteLength: corners.length }, { buffer: 0, byteOffset: corners.length, byteLength: order.length }], buffers: [{ byteLength: corners.length + order.length }] }, Buffer.concat([corners, order]));
  const model = { bytes, sha256: createHash('sha256').update(bytes).digest('hex') };
  const uploaded = await frozenFixture({ model, objects: xs => xs.map(o => (o.id === 'exhibit-1' ? { ...o, fidelity: 'file', files: [{ role: 'asset', sha256: model.sha256 }] } : o)) });
  const open = measureTake(uploaded.bundle, uploaded.digest).objects.find(o => o.id === 'exhibit-1')!;
  assert.deepEqual([open.volume_m3, open.triangles], [null, 11]);
  near(open.area_m2, 5.5 * 0.49);
});

test('simulation: direct light follows the inverse square and cosine laws and the beam, and stops at an object', async () => {
  const point = (id: string, position_m: Vec3, normal: Vec3 = [0, 1, 0]) => ({ id, position_m, normal });
  const { position, focus } = KEY_LIGHT, axis = sub(focus, position), off = (p: Vec3) => { const d = sub(p, position); return Math.acos(d.reduce((n, v, k) => n + v * axis[k], 0) / length(d) / length(axis)) * 180 / Math.PI; };
  // 60 cd at (1.5, 4, 2), in an even cone of 60° each side.
  const lit: Vec3 = [1.5, 0, 2], aside: Vec3 = [3, 0, 2], outside: Vec3 = [3.9, 3.5, 3.9];
  assert.ok(off(lit) < 60 && off(aside) < 60 && off(outside) > 60);
  const { points, ...result } = directLight(take.bundle, { takeDigest: take.digest, points: [
    point('below', lit), point('aside', aside), point('away', lit, [0, -1, 0]), point('behind-exhibit', [-0.45, 0.425, -2.16]), point('outside', outside),
  ] });
  near(points[0].lux, 60 / 16);
  near(points[1].lux, (60 * 4) / 18.25 ** 1.5);
  assert.deepEqual([points[2].lux, points[2].lights[0].blocked], [0, false]);
  assert.deepEqual([points[3].lux, points[3].lights[0].blocked], [0, true]);
  assert.deepEqual([points[4].lux, points[4].lights[0].blocked], [0, false]);
  assert.ok(!('notShown' in result));
  assert.throws(() => directLight(take.bundle, { takeDigest: take.digest, points: [] }), /1 to 1024/);
  assert.throws(() => directLight(take.bundle, { takeDigest: take.digest, points: [point('a', [0, 0, 0], [0, 0, 0])] }), /direction/);
});

test('simulation: no light passes between the two triangles of a wall', () => {
  // Every ray crosses the wall on its diagonal, well inside its border.
  const y = 2.0999999999999996, low = [0.12, 1.2799999999999998], high = [1.12, 2.28];
  const corner = (x: number, z: number): Vec3 => [x, y, z], [a, b, c, d] = [corner(low[0], low[1]), corner(high[0], low[1]), corner(high[0], high[1]), corner(low[0], high[1])];
  const wall: Pick<Triangle, 'p'>[] = [{ p: [a, b, c] }, { p: [a, c, d] }];
  let through = 0;
  for (let lamp = 0; lamp < 200; lamp++) for (let i = 1; i < 200; i++) {
    const at: Vec3 = [-2 + 0.031 * lamp, 3 + 0.017 * (lamp % 7), 0.5 + 0.011 * lamp], k = y / (at[1] - y), q = low.map((v, j) => v + (i / 200) * (high[j] - v));
    const from: Vec3 = [q[0] - (at[0] - q[0]) * k, 0, q[1] - (at[2] - q[1]) * k], to = sub(at, from), reach = length(to), dir = scale(to, 1 / reach);
    if (!wall.some(t => blocks(t, from, dir, reach))) through++;
  }
  assert.equal(through, 0);
});

test('audio: two seconds of mono 48 kHz sound at the asked level, with no jump at the seam and nothing below the band', () => {
  const params = { seed: 7, frames: 96_000, peak: 0.25, lowHz: 200, highHz: 2000 }, { wav, meta } = synthesizeAmbience(params);
  const info = readWavInfo(wav);
  assert.ok(!('problem' in info));
  assert.deepEqual([info.frames, info.dataBytes, info.channels, info.sampleRate], [96_000, 192_000, 1, 48_000]);
  const samples = readWavSamples(wav, info)[0];
  near(samples.reduce((n, x) => Math.max(n, Math.abs(x)), 0), 0.25, 1 / 32768);
  assert.ok(meta.seamStep <= meta.largestStep);
  const level = (hz: number) => { let re = 0, im = 0; samples.forEach((x, i) => { const a = (2 * Math.PI * hz * i) / 48_000; re += x * Math.cos(a); im += x * Math.sin(a); }); return Math.hypot(re, im) / samples.length; };
  assert.ok(level(100) < 1e-5 && level(5000) < 1e-5);
  assert.deepEqual(synthesizeAmbience(params).wav, wav);
  assert.notDeepEqual(synthesizeAmbience({ ...params, seed: 8 }).wav, wav);
  assert.equal(meta.model, null);
  assert.throws(() => synthesizeAmbience({ ...params, peak: 1.5 }), /Peak/);
});

const camera: Camera = { intrinsics: { width: 400, height: 300, fx: 300, fy: 300, cx: 200, cy: 150 }, extrinsics: { position: { x: 0, y: 1.2, z: 2 }, pitchDeg: 0 } };
const boxes: TargetBox[] = [{ id: 'cabinet', label: 'cabinet', centre: { x: -1.5, z: -4 }, size: { width: 1, depth: 0.6, height: 2 }, yawDeg: 0 }, { id: 'crate', label: 'crate', centre: { x: 1.3, z: -3 }, size: { width: 0.8, depth: 0.8, height: 0.8 }, yawDeg: 0 }];
const packed = packMasks(boxes.map(b => renderMask(camera, b)));
const fitParams = { camera, masks: packed.meta, takeId: 'take-a', takeDigest: take.digest };

test('reconstruction: boxes come back within 6 cm, and a mask table that does not match its bytes is refused', () => {
  const { objects, evidence } = fitMasks(packed.bytes, fitParams, []);
  assert.equal(evidence, 'cpu-reference');
  for (const [i, box] of boxes.entries()) { near(objects[i].width.value, box.size.width, 0.06); near(objects[i].centre.x, box.centre.x, 0.06); }
  assert.throws(() => fitMasks(packed.bytes.slice(1), fitParams, []), /Masks describe/);
  assert.throws(() => fitMasks(packed.bytes, { ...fitParams, masks: [packed.meta[1], packed.meta[0]] }, []), /not packed/);
});

test('each recipe runs through the agent, isolated where this machine allows it, and every result says CPU reference', async () => {
  const isolated = (await probeIsolation(await tempConfig({ recipeIsolation: 'required' }))).isolated;
  const config = await tempConfig({ slots: 1, ...(isolated ? { recipeIsolation: 'required' as const } : {}) }), mock = new MockControlPlane();
  const captured = new Map<string, Uint8Array>(), upload = mock.upload.bind(mock);
  mock.upload = async (identity, a, name, bytes) => { await upload(identity, a, name, bytes); captured.set(`${a.jobId}/${name}`, Uint8Array.from(bytes)); };
  const { agent } = await enrolledAgent({ config, mock });
  const limits = { wallClockMs: 20_000, scratchBytes: 48 * 1024 * 1024, inputBytes: 4 * 1024 * 1024 }, json = (name: string) => ({ name, maxBytes: 1024 * 1024, mediaType: 'application/json' });
  const jobs = [
    { jobId: 'measure', recipe: 'geometry.measure', inputs: [mock.addBlob('take', take.bundle)], outputs: [json('measure')], params: { takeDigest: take.digest } },
    { jobId: 'light', recipe: 'light.direct', inputs: [mock.addBlob('take', take.bundle)], outputs: [json('light')], params: { takeDigest: take.digest, points: [{ id: 'below', position_m: [1.5, 0, 2], normal: [0, 1, 0] }] } },
    { jobId: 'sound', recipe: 'audio.ambience', inputs: [], outputs: [{ name: 'stem', maxBytes: 1024 * 1024, mediaType: 'audio/wav' }, json('stem-meta')], params: { seed: 7, frames: 96_000, peak: 0.25, lowHz: 200, highHz: 2000 } },
    { jobId: 'fit', recipe: 'native-calibrated-box-fit', inputs: [mock.addBlob('masks', packed.bytes)], outputs: [json('fit')], params: fitParams },
    { jobId: 'bad', recipe: 'geometry.measure', inputs: [mock.addBlob('take', take.bundle)], outputs: [json('measure')], params: { takeDigest: '0'.repeat(64) } },
  ];
  for (const { recipe, ...job } of jobs) mock.enqueue({ ...job, recipe: { id: recipe, version: '1' }, limits });
  await agent.run(jobs.length);
  const results = Object.fromEntries(agent.results.map(r => [r.jobId, r]));
  for (const { jobId, outputs } of jobs.slice(0, 4)) {
    assert.equal(results[jobId].status, 'succeeded', JSON.stringify(results));
    const meta = JSON.parse(Buffer.from(captured.get(`${jobId}/${outputs.at(-1)!.name}`)!).toString()) as { evidence: string };
    assert.equal(meta.evidence, 'cpu-reference');
  }
  assert.deepEqual([results.bad.status, /does not match the pinned/.test(results.bad.reason!)], ['failed', true]);
  // The service accepts the same contracts, including one with no input.
  for (const { recipe, jobId: _, ...job } of jobs) fleetAssignmentSchema.parse({ schema: 'scenographist.fleet-assignment/v1', device: 'cpu', ...job, limits, recipe: { id: recipe, version: '1' },
    inputs: job.inputs.map(({ name, bytes, sha256 }) => ({ name, kind: 'scene-package', bytes, sha256 })) });
});

test('every shipped recipe is a CPU reference, and a software or virtual device is never counted as a GPU', async () => {
  assert.ok(RECIPES.every(r => r.device === 'cpu'));
  const gpus = (model: string) => ({ gpus: { state: 'available' as const, value: [{ model, driver: '550.1', memoryBytes: 1 }] } });
  assert.deepEqual(['NVIDIA L4', 'llvmpipe (LLVM 17)', 'Swift Shader', 'Synthetic GPU', 'virgl'].map(m => deviceClassOf(0, gpus(m))), ['gpu', 'gpu-simulated', 'gpu-simulated', 'gpu-simulated', 'cpu']);
  for (const [device, counts] of [['llvmpipe (LLVM 17.0.6)', false], ['virgl', false], ['NVIDIA L4', true]] as const) {
    const chosen = await selectBackend('gpu', { probe: async () => ({ state: 'available', value: { adapter: 'Vulkan', device, driver: '1.0' } }), allowCpuFallback: false, gpuRenderers: ['future'] });
    assert.equal(outputBackendRecord({ evidence: 'cpu-fixture', backend: { kind: 'future' } } as never, chosen).deviceExecution, counts, device);
  }
});

test('the short device list agrees with the classifier used for visual receipts', async () => {
  const file = '../../scripts/intelligence/domain/gpu/classify.mjs';
  const { classifyDevice } = await import(file) as { classifyDevice(d: Record<string, string>): { deviceClass: string } };
  for (const device of ['llvmpipe (LLVM 17.0.6, 256 bits)', 'lavapipe', 'softpipe', 'SwiftShader Device (Subzero)', 'Microsoft Basic Render Driver', 'WARP', 'osmesa', 'CPU reference', 'cpu', 'virgl', 'VMware SVGA3D', 'NVIDIA L4', 'NVIDIA GeForce RTX 4090', 'AMD Radeon PRO W7900', 'Intel Arc A770']) {
    const fine = classifyDevice({ executed: 'gpu', adapter: device, device, driver: '1.2' }).deviceClass, kind = deviceNameKind(device);
    assert.equal(kind, { 'cpu-reference': 'software', software: 'software', virtual: 'virtual', physical: 'not-software' }[fine], device);
  }
});

test('the installed digest covers the shared code the recipes import', async () => {
  const { installedDigest } = await import('./capabilities');
  const whole = await installedDigest(), native = await installedDigest(new URL('..', import.meta.url).pathname);
  assert.ok(readdirSync(new URL('../../shared/', import.meta.url)).includes('fleet.ts'));
  assert.notDeepEqual(whole, native);
});
