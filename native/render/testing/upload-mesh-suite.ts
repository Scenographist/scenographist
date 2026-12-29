/** #445: the renderer reads uploaded models from a compiled take. The GLBs are written here byte by byte, and expected pixels are worked out from them. */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { deflateSync } from 'node:zlib';
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { buildFrozenNativeTake, compileFrozenNativeTake } from '../../../shared/native/frozen-take';
import { encodeCompiledBundle } from '../compiled-take';
import { srgbDecode } from '../color';
import { crc32, decodeTexturePng } from '../png';
import { wrapped } from '../raster';
import { resolveScene } from '../scene';
import { renderStill, type StillRequest } from '../still';
import { readTake, TakeError } from '../take-manifest';
import { fitUpload, readUpload } from '../upload-mesh';

type V = [number, number, number];
const sha = (b: Uint8Array) => createHash('sha256').update(b).digest('hex'), point = ([x, y, z]: V) => ({ x, y, z });
const HALF = 24.89 / (16 / 9) / 2 / 25;
const optics = { sensorFormat: 'Super 35 (4-perf)', sensorWidth: 24.89, sensorHeight: 18.66, focalLength: 25, focusDistance: 5, aperture: 2.8, aspect: '16:9' };

const floats = (v: number[]) => Buffer.from(Float32Array.from(v).buffer), shorts = (v: number[]) => Buffer.from(Uint16Array.from(v).buffer);
/** A GLB from its JSON and the bytes of each buffer view. */
function glb(json: Record<string, unknown>, views: Buffer[]) {
  const pad = (b: Buffer, fill: number) => Buffer.concat([b, Buffer.alloc((4 - b.length % 4) % 4, fill)]), word = (...v: number[]) => Buffer.from(Uint32Array.from(v).buffer);
  let at = 0;
  const bufferViews = views.map(v => { const view = { buffer: 0, byteOffset: at, byteLength: v.length }; at += v.length + (4 - v.length % 4) % 4; return view; });
  const bin = Buffer.concat(views.map(v => pad(v, 0))), text = pad(Buffer.from(JSON.stringify({ asset: { version: '2.0' }, scene: 0, bufferViews, buffers: [{ byteLength: bin.length }], ...json })), 32);
  return Buffer.concat([word(0x46546c67, 2, 28 + text.length + bin.length, text.length, 0x4e4f534a), text, word(bin.length, 0x004e4942), bin]);
}
/** A box about the origin, with its UVs across the +Z face: u to the right, v downwards. */
const boxData = ([w, h, d]: V) => {
  const c = Array.from({ length: 8 }, (_, k) => [k & 1 ? w / 2 : -w / 2, k & 2 ? h / 2 : -h / 2, k & 4 ? d / 2 : -d / 2]);
  return { positions: c.flat(), uvs: c.flatMap(([x, y]) => [x / w + 0.5, 0.5 - y / h]), indices: [4, 5, 7, 4, 7, 6, 1, 0, 2, 1, 2, 3, 5, 1, 3, 5, 3, 7, 0, 4, 6, 0, 6, 2, 6, 7, 3, 6, 3, 2, 0, 1, 5, 0, 5, 4] };
};
const accessor = (bufferView: number, type: string, count: number, extra: object = {}) => ({ bufferView, componentType: type === 'SCALAR' ? 5123 : 5126, count, type, ...extra });
const matt = (over: object = {}) => ({ pbrMetallicRoughness: { metallicFactor: 0, ...over } });
interface Model { size?: V; positions?: number[]; material?: object; png?: Buffer; uvs?: number[]; json?: Record<string, unknown>; nodes?: object[]; roots?: number[]; primitive?: object }
function model({ size = [1, 1, 1], positions, material = matt(), png, uvs, json = {}, nodes = [{ mesh: 0 }], roots = [0], primitive = {} }: Model = {}) {
  const b = boxData(size), half = size.map(v => v / 2);
  return glb({
    scenes: [{ nodes: roots }], nodes, meshes: [{ primitives: [{ attributes: { POSITION: 0, TEXCOORD_0: 1 }, indices: 2, material: 0, ...primitive }] }], materials: [material],
    accessors: [accessor(0, 'VEC3', 8, { min: half.map(v => -v), max: half }), accessor(1, 'VEC2', 8), accessor(2, 'SCALAR', 36)],
    ...(png ? { textures: [{ source: 0 }], images: [{ bufferView: 3, mimeType: 'image/png' }] } : {}), ...json,
  }, [floats(positions ?? b.positions), floats(uvs ?? b.uvs), shorts(b.indices), ...(png ? [png] : [])]);
}
const textured = (over: object = {}) => matt({ baseColorTexture: { index: 0, ...over } });

/** An 8-bit PNG of any colour type, unfiltered. */
function png(width: number, colour: number, channels: number, pixels: number[], extra: [string, number[]][] = [], ihdr: number[] = [8, colour, 0, 0, 0]) {
  const chunk = (type: string, data: Buffer) => { const b = Buffer.alloc(12 + data.length); b.writeUInt32BE(data.length, 0); b.write(type, 4, 'latin1'); data.copy(b, 8); b.writeUInt32BE(crc32(b.subarray(4, 8 + data.length)), 8 + data.length); return b; };
  const height = pixels.length / channels / width, head = Buffer.alloc(13), row = width * channels;
  head.writeUInt32BE(width, 0); head.writeUInt32BE(height, 4); Buffer.from(ihdr).copy(head, 8);
  const raw = Buffer.concat(Array.from({ length: height }, (_, y) => Buffer.from([0, ...pixels.slice(y * row, (y + 1) * row)])));
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', head), ...extra.map(([t, d]) => chunk(t, Buffer.from(d))), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}
const RED: V = [255, 0, 0], GREEN: V = [0, 255, 0], BLUE: V = [0, 0, 255], GREY: V = [128, 128, 128];
const FOUR = png(2, 2, 3, [...RED, ...GREEN, ...BLUE, ...GREY]);

const object = (id: string, position: V, [width, height, depth]: V, file: Buffer | null, over: Record<string, unknown> = {}) => ({
  id, name: id, kind: 'prop', parentId: null, position: point(position), rotation: point([0, 0, 0]), size: { width, height, depth }, visible: true, provenance: 'exact', params: {}, materialId: null,
  fidelity: file ? 'file' : 'authored', files: file ? [{ role: 'asset', sha256: sha(file) }] : [], ...over });
async function take(objects: object[], models: { file: Buffer; textures?: Buffer[]; mediaType?: string }[], materials: object[] = []) {
  const files = models.map(({ file, textures = [], mediaType = 'model/gltf-binary' }) => ({ sha256: sha(file), byteLength: file.length, mediaType, textures: textures.map((t, image) => ({ image, sha256: sha(t), byteLength: t.length, mediaType: t[0] === 0xff ? 'image/jpeg' : 'image/png' })) }));
  const sealed = await buildFrozenNativeTake({ projectId: 'p', sceneId: 's', takeId: 'take', sceneRevision: 3 }, { version: 1, units: 'm', id: 's', revision: 3, definitions: [], instances: [] }, [], {
    cameraLighting: { cameras: [{ id: 'cam', name: 'Camera', position: point([0, 0, 0]), rotation: point([0, 0, 0]), visible: true, optics }], fixtures: [], positions: [] }, scene: { objects, files, materials, collision: [] } });
  const all = new Map([...Array.from(sealed.files), ...models.map(({ file }) => [sha(file), file] as const)]);
  const result = await compileFrozenNativeTake(sealed.manifest, sealed.digest, async hash => all.get(hash) ?? null);
  return { ...result, all, bundle: encodeCompiledBundle(result.bytes, all) };
}
type Take = Awaited<ReturnType<typeof take>>;
const still = (t: Take, over: Partial<StillRequest> = {}) => renderStill(t.bundle, { takeDigest: t.digest, cameraId: 'cam', profile: 'final', seed: 7, width: 640, height: 360, ...over }, 'test-engine');
/** What is seen on a plane `away` metres in front of the camera: the object, and its unlit colour as sRGB codes. */
const look = (t: Take) => {
  const s = still(t), ids = resolveScene(readTake(t.bundle, t.digest)).instances.map(i => i.id), { width: W, height: H } = s.raster;
  return (right: number, up: number, away: number) => {
    const i = Math.floor((1 - up / away / HALF) * H / 2) * W + Math.floor((1 + right / away / HALF / (16 / 9)) * W / 2);
    return s.raster.ids[i] < 0 ? null : ids[s.raster.ids[i]];
  };
};
const colours = (t: Take, id: string) => { const s = resolveScene(readTake(t.bundle, t.digest)); return s.triangles.filter(x => s.instances[x.instance].id === id).map(x => s.materials[x.material]); };
const extent = (t: Take, id: string) => {
  const s = resolveScene(readTake(t.bundle, t.digest)), p = s.triangles.filter(x => s.instances[x.instance].id === id).flatMap(x => x.p);
  return [0, 1, 2].map(k => [Math.min(...p.map(v => v[k])), Math.max(...p.map(v => v[k]))]);
};
const near = (a: number[][], b: number[][]) => a.forEach((r, i) => r.forEach((v, k) => assert.ok(Math.abs(v - b[i][k]) < 1e-6, `${JSON.stringify(a)} is not ${JSON.stringify(b)}`)));
const refuses = (code: string, run: () => unknown) => assert.throws(run, (e: unknown) => e instanceof TakeError ? e.code === code : (e as { code?: string }).code === code);

test('an uploaded model is drawn in a final still, fitted to its box and resting on its base', async () => {
  // The file is 1 × 4 × 1, the box 2 × 2 × 2 at y 0 … so the scale is 0.5: half a metre wide, two high.
  const file = model({ size: [1, 4, 1] }), t = await take([object('statue', [0, 0, -5], [2, 2, 2], file)], [{ file }]);
  near(extent(t, 'statue'), [[-0.25, 0.25], [-1, 1], [-5.25, -4.75]]);
  const at = look(t);
  assert.equal(at(0.23, 0.9, 4.75), 'statue'); assert.equal(at(0.27, 0.9, 4.75), null);
  const s = still(t);
  assert.deepEqual([s.metadata.proxies, s.metadata.notShown], [[], undefined]);
  // Wider than high: it stands on the base of its box, not in the middle.
  const flat = model({ size: [4, 1, 1] }), low = await take([object('bench', [0, 0, -5], [2, 2, 2], flat)], [{ file: flat }]);
  near(extent(low, 'bench'), [[-1, 1], [-1, -0.5], [-5.25, -4.75]]);
});

test('nodes that move, turn and scale are placed as Studio places them', async () => {
  const s = Math.sin(Math.PI / 12), c = Math.cos(Math.PI / 12);
  const nodes = [{ children: [1, 2], translation: [3, 1, -2], scale: [2, 1, 0.5] }, { mesh: 0, rotation: [0, 0, s, c] }, { mesh: 0, matrix: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 1.5, 0.25, 0, 1] }];
  // Points at the middles of the box's faces: turned, they reach less far than the turned box does.
  const positions = [-0.5, 0, 0, 0.5, 0, 0, 0, -1, 0, 0, 1, 0, 0, 0, -0.25, 0, 0, 0.25, 0, 0, 0, 0, 0, 0];
  const file = model({ size: [1, 2, 0.5], positions, nodes }), size = { width: 1.2, height: 0.9, depth: 1.7 };
  const got = fitUpload(readUpload(file), size, { without: [] }, String);
  // Studio's own steps (viewport.tsx), with the same loader.
  const { scene } = await new GLTFLoader().parseAsync(new Uint8Array(file).buffer, '');
  const box = new THREE.Box3().setFromObject(scene), full = box.getSize(new THREE.Vector3()), fit = new THREE.Group();
  scene.position.sub(box.getCenter(new THREE.Vector3())); fit.add(scene);
  const scale = Math.min(size.width / full.x, size.height / full.y, size.depth / full.z);
  fit.scale.setScalar(scale); fit.position.y = -size.height / 2 + full.y * scale / 2; fit.updateMatrixWorld(true);
  const want: number[] = [];
  fit.traverse(node => { const mesh = node as THREE.Mesh; if (mesh.isMesh) for (let i = 0; i < 8; i++) want.push(...new THREE.Vector3().fromBufferAttribute(mesh.geometry.getAttribute('position'), i).applyMatrix4(mesh.matrixWorld).toArray()); });
  assert.equal(got.positions.length, 48); assert.equal(want.length, 48);
  got.positions.forEach((v, i) => assert.ok(Math.abs(v - want[i]) < 1e-6, `${i}: ${v} is not ${want[i]}`));
});

test('a colour texture is seen the right way up, times the base colour', async () => {
  const file = model({ material: { ...matt({ baseColorTexture: { index: 0 }, baseColorFactor: [1, 0.5, 1, 1] }), extensions: { KHR_materials_unlit: {} } }, png: FOUR });
  const t = await take([object('sign', [0, 0, -5], [2, 2, 2], file)], [{ file, textures: [FOUR] }]), s = still(t), { width: W, height: H } = s.raster;
  const seen = (right: number, up: number) => { const i = 3 * (Math.floor((1 - up / 4 / HALF) * H / 2) * W + Math.floor((1 + right / 4 / HALF / (16 / 9)) * W / 2)); return Array.from(s.raster.linear.subarray(i, i + 3)); };
  const want = (rgb: V) => rgb.map((v, k) => Math.fround(srgbDecode(v / 255) * (k === 1 ? 0.5 : 1)));
  for (const [right, up, rgb] of [[-0.5, 0.5, RED], [0.5, 0.5, GREEN], [-0.5, -0.5, BLUE], [0.5, -0.5, GREY]] as [number, number, V][])
    seen(right, up).forEach((v, k) => assert.ok(Math.abs(v - want(rgb)[k]) < 1e-6, `${right}, ${up}: ${seen(right, up)}`));
});

test('a JPEG colour texture is seen on the model, the right way up', async () => {
  const { files } = JSON.parse(readFileSync(new URL('./jpeg-fixtures.json', import.meta.url), 'utf8')) as { files: Record<string, { width: number; height: number; jpeg: string; rgb: string }> };
  const { width, height, jpeg, rgb } = files['progressive 4:2:0'], picture = Buffer.from(jpeg, 'base64'), texels = Buffer.from(rgb, 'base64');
  const file = model({ material: { ...textured(), extensions: { KHR_materials_unlit: {} } }, png: picture, json: { images: [{ bufferView: 3, mimeType: 'image/jpeg' }] } });
  const t = await take([object('sign', [0, 0, -5], [2, 2, 2], file)], [{ file, textures: [picture] }]), s = still(t), { width: W, height: H } = s.raster;
  assert.deepEqual([s.metadata.proxies, s.metadata.notShown], [[], undefined]);
  for (const [x, y] of [[0, 0], [18, 0], [0, 12], [18, 12], [9, 6], [5, 9]]) {
    const right = (x + 0.5) / width * 2 - 1, up = 1 - (y + 0.5) / height * 2, i = 3 * (Math.floor((1 - up / 4 / HALF) * H / 2) * W + Math.floor((1 + right / 4 / HALF / (16 / 9)) * W / 2));
    for (let k = 0; k < 3; k++) { const want = texels[(y * width + x) * 3 + k]; assert.ok(s.raster.linear[i + k] >= srgbDecode(Math.max(0, want - 3) / 255) - 1e-6 && s.raster.linear[i + k] <= srgbDecode(Math.min(255, want + 3) / 255) + 1e-6, `${x}, ${y}, ${k}`); }
  }
});

test('a texture repeats, mirrors or stops at its edge as the file says', async () => {
  for (const [x, repeat, mirror] of [[0.25, 0.25, 0.25], [1.25, 0.25, 0.75], [-0.25, 0.75, 0.25], [2.25, 0.25, 0.25], [-1.75, 0.25, 0.25]]) {
    assert.equal(wrapped(x, 'repeat'), repeat); assert.equal(wrapped(x, 'mirror'), mirror); assert.equal(wrapped(x), x);
  }
  const wraps = (sampler?: object) => Array.from(readUpload(model({ material: textured(), png: FOUR, json: { textures: [{ source: 0, ...(sampler ? { sampler: 0 } : {}) }], images: [{ bufferView: 3, mimeType: 'image/png' }], ...(sampler ? { samplers: [sampler] } : {}) } })).materials.values())[0].texture!.wrap;
  assert.deepEqual(wraps(), ['repeat', 'repeat']);
  assert.deepEqual(wraps({ wrapS: 33071, wrapT: 33648 }), ['clamp', 'mirror']);
  const moved = readUpload(model({ material: textured({ extensions: { KHR_texture_transform: { offset: [0.5, 0], scale: [2, 3] } } }), png: FOUR })).surfaces[0].uvs;
  assert.deepEqual(moved.slice(0, 4), [0.5, 3, 2.5, 3]);
});

test('PNG textures of every 8-bit colour type decode to the same colours', () => {
  const rgb = [...RED, ...GREEN, ...BLUE, ...GREY];
  assert.deepEqual(Array.from(decodeTexturePng(FOUR).rgb), rgb);
  assert.deepEqual(Array.from(decodeTexturePng(png(2, 6, 4, [...RED, 0, ...GREEN, 9, ...BLUE, 255, ...GREY, 1], [['gAMA', [0, 0, 0, 1]]])).rgb), rgb);
  assert.deepEqual(Array.from(decodeTexturePng(png(2, 3, 1, [2, 0, 1, 3], [['PLTE', [...GREEN, ...BLUE, ...RED, ...GREY]]])).rgb), rgb);
  assert.deepEqual(Array.from(decodeTexturePng(png(1, 0, 1, [7, 200])).rgb), [7, 7, 7, 200, 200, 200]);
  assert.deepEqual(Array.from(decodeTexturePng(png(1, 4, 2, [7, 0, 200, 9])).rgb), [7, 7, 7, 200, 200, 200]);
  assert.throws(() => decodeTexturePng(png(2, 3, 1, [2, 0, 1, 3], [['PLTE', [...GREEN]]])), /palette/);
  assert.throws(() => decodeTexturePng(png(1, 2, 3, [...RED], [], [8, 2, 0, 0, 1])), /non-interlaced/);
});

test('parts split from a model are drawn once, each in its own box and material', async () => {
  const nodes = [{ children: [1, 2, 3] }, { mesh: 0, translation: [-2, 0, 0] }, { mesh: 0 }, { mesh: 0, translation: [2, 0, 0] }], file = model({ nodes });
  const part = (id: string, meshRef: unknown, position: V, over: Record<string, unknown> = {}) => object(id, position, [1, 1, 1], null, { kind: 'part', parentId: 'set', params: { meshRef, materialId: null }, ...over });
  const paint = { id: 'paint', name: 'Paint', color: '#336699', roughness: 1, metalness: 0 };
  const t = await take([object('set', [0, 0, -8], [5, 1, 1], file), part('left', 'node:1', [-2, 1.2, -8], { materialId: 'paint' }), part('right', 'node:3', [2, 0, -8], { visible: false }), part('hidden', 'node:3', [2, 0, -8], { params: { meshRef: 'node:3', materialId: null, hidden: true } }), part('loose', null, [0, 0, -8])], [{ file }], [paint]);
  near(extent(t, 'set'), [[-0.5, 0.5], [-0.5, 0.5], [-8.5, -7.5]]);
  near(extent(t, 'left'), [[-2.5, -1.5], [0.7, 1.7], [-8.5, -7.5]]);
  assert.deepEqual(colours(t, 'left')[0].base, [0x33, 0x66, 0x99].map(v => srgbDecode(v / 255)));
  assert.deepEqual(colours(t, 'set')[0].base, [1, 1, 1]);
  assert.deepEqual(readTake(t.bundle, t.digest).manifest.instances.map(i => i.id).sort(), ['left', 'set']);
  assert.deepEqual(still(t).metadata.notShown!.map(n => n.id), ['loose']);
  const gone = await take([object('set', [0, 0, -8], [5, 1, 1], file), part('lost', 'node:9', [0, 0, -8])], [{ file }]);
  assert.match(still(gone).metadata.notShown!.find(n => n.id === 'lost')!.reason, /no longer in the file/);
});

test('what a model has and the picture lacks is listed', async () => {
  const file = model({ material: { pbrMetallicRoughness: {}, emissiveFactor: [1, 0, 0], normalTexture: { index: 0 }, alphaMode: 'BLEND', extensions: { KHR_materials_clearcoat: {} } }, primitive: { attributes: { POSITION: 0, TEXCOORD_0: 1, COLOR_0: 0 } } });
  const reasons = still(await take([object('lamp', [0, 0, -5], [1, 1, 1], file)], [{ file }])).metadata.notShown!.map(n => n.reason).join('; ');
  for (const word of [/metal/, /glow/, /relief/, /see-through/, /clearcoat/, /corner colours/]) assert.match(reasons, word);
});

test('a file the renderer cannot draw faithfully is refused by a final still, with the reason', async () => {
  const two = [{ mesh: 0, children: [0] }], bounds = { min: [-0.5, -0.5, -0.5], max: [0.5, 0.5, 0.5] };
  const cases: [string, Buffer, RegExp][] = [
    ['PNG that is called a JPEG', model({ material: textured(), png: FOUR, json: { images: [{ bufferView: 3, mimeType: 'image/jpeg' }] } }), /Not a JPEG/],
    ['WebP texture', model({ material: textured(), png: FOUR, json: { textures: [{ source: 0, extensions: { EXT_texture_webp: { source: 0 } } }] } }), /not a PNG or JPEG/],
    ['broken texture', model({ material: textured(), png: FOUR.subarray(0, 60) as Buffer }), /cannot be read/],
    ['turned texture', model({ material: textured({ extensions: { KHR_texture_transform: { rotation: 1 } } }), png: FOUR }), /placed/],
    ['compressed', model({ json: { extensionsRequired: ['KHR_draco_mesh_compression'] } }), /KHR_draco/],
    ['compressed surface', model({ primitive: { extensions: { KHR_draco_mesh_compression: {} } } }), /compressed/],
    ['skeleton', model({ nodes: [{ mesh: 0, skin: 0 }] }), /skeleton/],
    ['shape keys', model({ primitive: { targets: [{ POSITION: 0 }] } }), /can change/],
    ['lines', model({ primitive: { mode: 1 } }), /separate triangles/],
    ['loop', model({ nodes: two }), /repeated/],
    ['sheared', model({ nodes: [{ mesh: 0, matrix: [1, 0, 0, 0, 0.5, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1] }] }), /decomposable/],
    ['too large to measure', model({ size: [3e38, 1, 1], nodes: [{ mesh: 0, scale: [1e300, 1, 1] }] }), /non-finite/],
    ['no shape', model({ nodes: [{}] }), /no shape/],
    ['no thickness', model({ size: [1, 1, 0] }), /no thickness/],
    ['corner that is not there', model({ json: { accessors: [accessor(0, 'VEC3', 4, bounds), accessor(1, 'VEC2', 4), accessor(2, 'SCALAR', 36)] } }), /no such corner/],
    ['data past the end', model({ json: { accessors: [accessor(0, 'VEC3', 9, bounds), accessor(1, 'VEC2', 8), accessor(2, 'SCALAR', 36)] } }), /incomplete/],
  ];
  for (const [name, file, reason] of cases) {
    const t = await take([object('thing', [0, 0, -5], [1, 1, 1], file)], [{ file, textures: [FOUR] }]);
    refuses('proxy', () => still(t));
    const s = still(t, { profile: 'preview', approvedProxies: ['object:thing'] });
    assert.deepEqual(s.metadata.proxies, ['thing'], name);
    assert.match(s.metadata.notShown!.map(n => n.reason).join('; '), reason, name);
  }
});

test('a model file is checked against the take', async () => {
  const file = model({ material: textured(), png: FOUR }), hash = sha(file), t = await take([object('sign', [0, 0, -5], [1, 1, 1], file)], [{ file, textures: [FOUR] }]);
  const edit = (change: (files: Record<string, string>) => void) => { const b = JSON.parse(Buffer.from(t.bundle).toString()) as { files: Record<string, string> }; change(b.files); return Buffer.from(JSON.stringify(b)); };
  refuses('missing', () => readTake(edit(f => { delete f[hash]; }), t.digest));
  refuses('file', () => readTake(edit(f => { f[hash] = model().toString('base64'); }), t.digest));
  refuses('missing', () => encodeCompiledBundle(t.bytes, new Map()));
  const other = await take([object('sign', [0, 0, -5], [1, 1, 1], file)], [{ file, textures: [png(1, 2, 3, RED)] }]);
  refuses('file', () => readTake(other.bundle, other.digest));
  assert.deepEqual(still(t).png, still(t).png);
  assert.ok(readTake(t.bundle, t.digest).manifest.files.some(f => f.sha256 === hash));
});
