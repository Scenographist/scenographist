/** #391: a take whose numbers cannot be rendered is refused before any work, instead of giving a blank or negative image. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { encodeBundle, fileEntry, manifestDigest, readTake, TakeError, type TakeBundle } from './take-manifest';
import { fixtureTake } from './testing/fixture';

const base = fixtureTake({ transition: true }).raw;
const read = (change: (b: TakeBundle) => void) => { const raw = structuredClone(base); change(raw); return readTake(encodeBundle(raw), manifestDigest(raw.manifest)); };
const mesh = (change: (m: { positions: unknown[]; uvs: unknown[]; indices: unknown[] }) => void) => (b: TakeBundle) => {
  const entry = b.manifest.files.find(f => f.path === 'meshes/box-unit.json')!, data = JSON.parse(Buffer.from(b.files[entry.path], 'base64').toString());
  change(data);
  const bytes = Buffer.from(JSON.stringify(data));
  b.files[entry.path] = bytes.toString('base64');
  Object.assign(entry, fileEntry(entry.path, entry.mediaType, bytes));
};
const any = (x: unknown) => x as never;

test('a take with ordinary numbers is read', () => { assert.equal(read(() => {}).manifest.cameras.length, 2); });

for (const [name, asset, change] of [
  ['a near plane of 0', 'cam-1', b => { b.manifest.cameras[0].near_m = 0; }],
  ['a negative near plane', 'cam-1', b => { b.manifest.cameras[0].near_m = -1; }],
  ['a near plane given as text', 'cam-1', b => { b.manifest.cameras[0].near_m = any('0.1'); }],
  ['a field of view of 0°', 'cam-1', b => { b.manifest.cameras[0].verticalFovDeg = 0; }],
  ['a field of view of 180°', 'cam-1', b => { b.manifest.cameras[0].verticalFovDeg = 180; }],
  ['a camera that looks at itself', 'cam-1', b => { b.manifest.cameras[0].target_m = b.manifest.cameras[0].position_m; }],
  ['a missing camera coordinate', 'cam-2', b => { b.manifest.cameras[1].position_m.y = any(null); }],
  ['a negative light', 'key-light', b => { b.manifest.lights[0].intensityCd = -60; }],
  ['a missing light intensity', 'key-light', b => { b.manifest.lights[0].intensityCd = any(null); }],
  ['a negative light colour', 'key-light', b => { b.manifest.lights[0].colorLinear[1] = -1; }],
  ['a missing object position', 'screen', b => { b.manifest.instances[1].position_m.x = any(null); }],
  ['a scale given as text', 'screen', b => { b.manifest.instances[1].scale.z = any('1'); }],
  ['a negative material colour', 'floor-grey', b => { b.manifest.materials[0].baseColorLinear[0] = -0.1; }],
  ['a light fading below 0', 'trk-key-fade', b => { b.manifest.tracks!.find(t => t.id === 'trk-key-fade')!.keys[1].value = -5; }],
  ['a missing vertex coordinate', 'box-unit', mesh(m => { m.positions[4] = null; })],
  ['a corner that does not exist', 'box-unit', mesh(m => { m.indices[2] = 9999; })],
  ['half a triangle', 'box-unit', mesh(m => { m.indices.pop(); })],
] as [string, string, (b: TakeBundle) => void][]) test(`refused: ${name}`, () => {
  assert.throws(() => read(change), (e: unknown) => e instanceof TakeError && e.code === 'number' && e.assetId === asset);
});
