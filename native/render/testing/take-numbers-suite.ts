/** #391: a take whose numbers cannot be rendered is refused before any work, instead of giving a blank or negative image. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { checkNumbers, readTake, TakeError, type MeshFile, type TakeManifest } from '../take-manifest';
import { frozenFixture, tampered } from './fixture';

const { bundle, digest } = await frozenFixture(), base = readTake(bundle, digest);
type Change = (m: TakeManifest, meshes: Map<string, MeshFile>) => void;
const check = (change: Change) => { const m = structuredClone(base.manifest), meshes = structuredClone(base.meshes); change(m, meshes); checkNumbers(m, meshes); };
const mesh = (change: (m: { positions: unknown[]; uvs: unknown[]; indices: unknown[] }) => void): Change => (_, meshes) => change(meshes.get('object:floor')!);
const any = (x: unknown) => x as never;

test('a take with ordinary numbers is read', () => { check(() => {}); assert.equal(base.manifest.cameras.length, 2); });

for (const [name, asset, change] of [
  ['a near plane of 0', 'cam-1', m => { m.cameras[0].near_m = 0; }],
  ['a negative near plane', 'cam-1', m => { m.cameras[0].near_m = -1; }],
  ['a near plane given as text', 'cam-1', m => { m.cameras[0].near_m = any('0.1'); }],
  ['a field of view of 0°', 'cam-1', m => { m.cameras[0].verticalFovDeg = 0; }],
  ['a field of view of 180°', 'cam-1', m => { m.cameras[0].verticalFovDeg = 180; }],
  ['a camera that looks at itself', 'cam-1', m => { m.cameras[0].target_m = m.cameras[0].position_m; }],
  ['a missing camera coordinate', 'cam-2', m => { m.cameras[1].position_m.y = any(null); }],
  ['a negative light', 'key-light', m => { m.lights[0].intensityCd = -60; }],
  ['a missing light intensity', 'key-light', m => { m.lights[0].intensityCd = any(null); }],
  ['a negative light colour', 'key-light', m => { m.lights[0].colorLinear[1] = -1; }],
  ['a missing object position', 'screen', m => { m.instances.find(i => i.id === 'screen')!.position_m.x = any(null); }],
  ['a scale given as text', 'screen', m => { m.instances.find(i => i.id === 'screen')!.scale.z = any('1'); }],
  ['a negative material colour', 'grey', m => { m.materials.find(x => x.id === 'grey')!.baseColorLinear[0] = -0.1; }],
  ['a missing vertex coordinate', 'object:floor', mesh(m => { m.positions[4] = null; })],
  ['a corner that does not exist', 'object:floor', mesh(m => { m.indices[2] = 9999; })],
  ['half a triangle', 'object:floor', mesh(m => { m.indices.pop(); })],
] as [string, string, Change][]) test(`refused: ${name}`, () => {
  assert.throws(() => check(change), (e: unknown) => e instanceof TakeError && e.code === 'number' && e.assetId === asset);
});

test('a compiled take is checked for them when it is read', () => {
  const bad = tampered(bundle, b => { b.compiled.cameraLighting.cameras[0].position.x = null; });
  assert.throws(() => readTake(bad.bundle, bad.resealed), (e: unknown) => e instanceof TakeError && e.code === 'number' && e.assetId === 'cam-1');
});
