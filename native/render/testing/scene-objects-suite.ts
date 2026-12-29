/** #445: the renderer reads the ordinary objects of a compiled take v2. Expected pixels are worked out here from the saved sizes. */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import { compileFrozenNativeTake, buildFrozenNativeTake } from '../../../shared/native/frozen-take';
import { encodeCompiledBundle } from '../compiled-take';
import { srgbDecode } from '../color';
import { resolveScene } from '../scene';
import { renderStill, type StillRequest } from '../still';
import { readTake, TakeError } from '../take-manifest';

type V = [number, number, number];
const point = ([x, y, z]: V) => ({ x, y, z });
const optics = { sensorFormat: 'Super 35 (4-perf)', sensorWidth: 24.89, sensorHeight: 18.66, focalLength: 25, focusDistance: 5, aperture: 2.8, aspect: '16:9' };
/** Half the framed height over the distance. */
const HALF = 24.89 / (16 / 9) / 2 / 25;
const paint = { id: 'paint', name: 'Paint', color: '#336699', roughness: 1, metalness: 0 };
const board = { version: 1, units: 'm', id: 'board', revision: 0, name: 'board', kind: 'panel', width: 1, height: 1, depth: 0.1 };
const object = (id: string, kind: string, position: V, [width, height, depth]: V, over: Record<string, unknown> = {}) => ({
  id, name: id, kind, parentId: null, position: point(position), rotation: point([0, 0, 0]), size: { width, height, depth }, visible: true,
  provenance: 'exact', params: {}, materialId: null, fidelity: 'authored', files: [], ...over });
/** A stored model that is not a GLB, so it cannot be drawn. */
const UPLOAD = Buffer.from('an uploaded mesh'), HASH = createHash('sha256').update(UPLOAD).digest('hex'), glb = { sha256: HASH, byteLength: UPLOAD.length, mediaType: 'model/gltf-binary', textures: [] };

async function compiled(objects: object[], o: { eye?: V; turn?: number; materials?: object[]; files?: object[]; native?: string; nativeMaterials?: typeof paint[] } = {}) {
  const sealed = await buildFrozenNativeTake({ projectId: 'p', sceneId: 's', takeId: 'take', sceneRevision: 3 },
    { version: 1, units: 'm', id: 's', revision: 3, definitions: o.native ? [board] : [], instances: o.native ? [{ id: o.native, definitionId: 'board', parentId: null, position: [0, 0, -9], rotation: [0, 0, 0], locked: false, materialOverrides: o.nativeMaterials ? { 'native:board:body': o.nativeMaterials[0].id } : {} }] : [] },
    o.nativeMaterials ?? [], {
      cameraLighting: { cameras: [{ id: 'cam', name: 'Camera', position: point(o.eye ?? [0, 1.5, 0]), rotation: point([0, o.turn ?? 0, 0]), visible: true, optics }], fixtures: [], positions: [] },
      scene: { objects, files: o.files ?? [], materials: o.materials ?? [], collision: [] },
    });
  const result = await compileFrozenNativeTake(sealed.manifest, sealed.digest, async hash => hash === HASH ? UPLOAD : sealed.files.get(hash) ?? null);
  return { ...result, bundle: encodeCompiledBundle(result.bytes, new Map([...Array.from(sealed.files), [HASH, UPLOAD]])) };
}
type Take = Awaited<ReturnType<typeof compiled>>;
const still = (t: Take, over: Partial<StillRequest> = {}) => renderStill(t.bundle, { takeDigest: t.digest, cameraId: 'cam', profile: 'preview', seed: 7, width: 640, height: 360, ...over }, 'test-engine');
const refuses = (code: string, run: () => unknown) => assert.throws(run, (e: unknown) => e instanceof TakeError ? e.code === code : (e as { code?: string }).code === code);
/** What is seen at a point `right` and `up` metres from the camera's axis on a plane `away` metres in front of it. */
const look = (t: Take, s: ReturnType<typeof still>) => {
  const ids = resolveScene(readTake(t.bundle, t.digest), { allowProxies: s.metadata.proxies.map(id => `object:${id}`) }).instances.map(i => i.id), { width: W, height: H } = s.raster;
  return (right: number, up: number, away: number) => {
    const i = s.raster.ids[Math.floor((1 - up / away / HALF) * H / 2) * W + Math.floor((1 + right / away / HALF / (16 / 9)) * W / 2)];
    return i < 0 ? null : ids[i];
  };
};

// The wall is 6 m long, 3 m high and 0.2 m thick, 6 m in front of the camera. In the second case it is the depth that is long, and it is turned.
for (const [name, size, hole, rotation] of [
  ['along its width', [6, 3, 0.2], (w: number, h: number): V => [w, h, 0.2], [0, 0, 0]],
  ['along its depth and turned', [0.2, 3, 6], (w: number, h: number): V => [0.2, h, w], [0, 90, 0]],
] as [string, V, (w: number, h: number) => V, V][]) test(`a wall ${name} is open at its door and window`, async () => {
  const turned = { rotation: point(rotation) };
  const take = await compiled([
    object('wall', 'wall', [0, 1.5, -5], size, turned),
    object('door', 'opening', [-1.5, 1.05, -5], hole(1, 2.1), { ...turned, parentId: 'wall', params: { type: 'door' } }),
    object('window', 'opening', [1.5, 1.5, -5], hole(1.2, 0.8), { ...turned, parentId: 'wall', params: { type: 'window' } }),
  ], { eye: [0, 1.5, 1] });
  const s = still(take), at = look(take, s), e = 0.04;
  assert.equal(at(0, 0, 6), 'wall');
  for (const [x0, x1, y0, y1] of [[-2, -1, -1.5, 0.6], [0.9, 2.1, -0.4, 0.4]]) {
    // A ray passes when it is inside the hole at both faces. These are the limits on the wall's middle plane.
    const from = (v: number) => Math.max(...[5.9, 6.1].map(d => v * 6 / d)), to = (v: number) => Math.min(...[5.9, 6.1].map(d => v * 6 / d));
    const x = (x0 + x1) / 2, y = (y0 + y1) / 2;
    for (const [px, py] of [[from(x0) + e, y], [to(x1) - e, y], [x, from(y0) + e], [x, to(y1) - e]]) assert.equal(at(px, py, 6), null, `open at ${px}, ${py}`);
    for (const [px, py] of [[from(x0) - e, y], [to(x1) + e, y], [x, to(y1) + e]]) assert.equal(at(px, py, 6), 'wall', `wall at ${px}, ${py}`);
  }
  assert.equal(at(-1.5, 0.9, 6), 'wall', 'over the door');
  assert.equal(at(1.5, -0.6, 6), 'wall', 'under the window');
  assert.equal(s.metadata.notShown, undefined);
  assert.deepEqual(still(take).png, s.png);
});

test('a ramp rises along its own +Z', async () => {
  // Seen from +X, 5 m from its near side: its +Z is on the left. 2 m high over 4 m.
  const take = await compiled([object('ramp', 'ramp', [0, 1, 0], [1, 2, 4])], { eye: [5.5, 1, 0], turn: 90 }), at = look(take, still(take));
  for (const z of [-1.5, -0.5, 0.5, 1.5]) {
    const top = z / 2;
    assert.equal(at(-z, top - 0.05, 5), 'ramp', `under the slope at ${z}`);
    assert.equal(at(-z, top + 0.05, 5), null, `over the slope at ${z}`);
  }
});

test('a wedge and a cut wall are closed and face outwards', async () => {
  const take = await compiled([object('ramp', 'ramp', [0, 1, 0], [1, 2, 4], { rotation: point([10, 20, 30]) }), object('floor', 'platform', [9, 0, 0], [3, 0.5, 2])]);
  const scene = resolveScene(readTake(take.bundle, take.digest));
  // The signed volume is the solid's only when every face looks out.
  const volume = (id: string) => scene.triangles.filter(t => scene.instances[t.instance].id === id).reduce((sum, { p: [a, b, c] }) => sum + (a[0] * (b[1] * c[2] - b[2] * c[1]) + a[1] * (b[2] * c[0] - b[0] * c[2]) + a[2] * (b[0] * c[1] - b[1] * c[0])) / 6, 0);
  assert.ok(Math.abs(volume('ramp') - 4) < 1e-9); assert.ok(Math.abs(volume('floor') - 3) < 1e-9);
});

test('a palette material colours an object, and one that is gone is named', async () => {
  const take = await compiled([
    object('left', 'volume', [-1, 1.5, -5], [1, 1, 1], { materialId: 'paint' }), object('right', 'volume', [1, 1.5, -5], [1, 1, 1], { materialId: 'lost' }),
  ], { materials: [paint] });
  const scene = resolveScene(readTake(take.bundle, take.digest)), colour = (id: string) => scene.materials[scene.triangles.find(t => scene.instances[t.instance].id === id)!.material].base;
  assert.deepEqual(colour('left'), [0x33, 0x66, 0x99].map(v => srgbDecode(v / 255)));
  assert.deepEqual(colour('right'), [0.6, 0.6, 0.6]);
  assert.deepEqual(still(take).metadata.notShown, [{ id: 'right', reason: 'its material is not in the palette, so it is drawn grey' }]);
  const clash = await compiled([object('left', 'volume', [0, 0, -5], [1, 1, 1], { materialId: 'paint' })], { materials: [paint], native: 'panel', nativeMaterials: [{ ...paint, color: '#ffffff' }] });
  refuses('reference', () => readTake(clash.bundle, clash.digest));
});

test('what is simplified or left out is listed, and a hidden object is not', async () => {
  const take = await compiled([
    object('chair', 'figure', [0, 1.5, -5], [0.5, 1.7, 0.5]), object('scan', 'world', [0, 0, 0], [9, 3, 9]), object('lead', 'cable', [0, 0, 0], [1, 0.1, 0.1]),
    object('gap', 'opening', [3, 1, -5], [1, 2, 0.2]), object('piece', 'part', [2, 1, -5], [1, 1, 1]), object('hidden', 'figure', [0, 1.5, -3], [1, 1, 1], { visible: false }),
  ]);
  const s = still(take);
  assert.deepEqual(s.metadata.notShown!.map(n => n.id), ['chair', 'gap', 'lead', 'piece', 'scan']);
  assert.equal(look(take, s)(0, 0, 4.75), 'chair');
});

test('a model that cannot be read is a stand-in: refused, unless a preview approves its box', async () => {
  const take = await compiled([object('statue', 'prop', [0, 1.5, -5], [1, 1, 1], { fidelity: 'file', files: [{ role: 'asset', sha256: HASH }] }), object('box', 'prop', [2, 1.5, -5], [1, 1, 1], { fidelity: 'proxy' })], { files: [glb] });
  refuses('proxy', () => still(take));
  refuses('proxy', () => still(take, { approvedProxies: ['object:statue'] }));
  const both = { approvedProxies: ['object:statue', 'object:box'] };
  assert.deepEqual(still(take, both).metadata.proxies, ['box', 'statue']);
  refuses('proxy', () => still(take, { ...both, profile: 'final' }));
});

test('native parts and other objects share one picture, and one name cannot mean two things', async () => {
  const wall = object('wall', 'wall', [0, 1.5, -5], [2, 3, 0.2]), both = await compiled([wall], { native: 'panel' });
  assert.deepEqual(readTake(both.bundle, both.digest).manifest.instances.map(i => i.id), ['panel', 'panel/native:board:body', 'wall']);
  const same = await compiled([wall], { native: 'wall' });
  refuses('reference', () => readTake(same.bundle, same.digest));
  const relabelled = JSON.parse(Buffer.from(both.bytes).toString()) as { contract: string };
  relabelled.contract = 'scenographist.compiled-native-world-take/v1';
  const bytes = Buffer.from(JSON.stringify(relabelled)), bundle = JSON.parse(Buffer.from(both.bundle).toString()) as { compiled: string };
  bundle.compiled = bytes.toString('base64');
  refuses('digest', () => readTake(Buffer.from(JSON.stringify(bundle)), createHash('sha256').update(bytes).digest('hex')));
});
