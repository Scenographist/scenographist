/** #445: models with meshopt compression. The packed bytes come from meshoptimizer's encoder and from Khronos, and three.js' decoder is the second opinion. */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import * as THREE from 'three';
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { glbJson } from '../../../shared/glb-parts';
import { decodeMeshopt, type MeshoptView } from '../meshopt';
import { readUpload } from '../upload-mesh';

interface Stream { name: string; view: MeshoptView; packed: string; raw: string }
const { streams } = JSON.parse(readFileSync(new URL('./meshopt-fixtures.json', import.meta.url), 'utf8')) as { streams: Stream[] };
const bytes = (b64: string) => new Uint8Array(Buffer.from(b64, 'base64')), named = (name: string) => streams.find(s => s.name === name)!;
const khronos = new Uint8Array(readFileSync(new URL('../../../tests/fixtures/gltf/meshopt.glb', import.meta.url)));

type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const pad = (b: Uint8Array, fill: number) => Buffer.concat([b, Buffer.alloc((4 - b.length % 4) % 4, fill)]), word = (...v: number[]) => Buffer.from(Uint32Array.from(v).buffer);
function glb(json: Json, bin: Uint8Array) {
  const text = pad(Buffer.from(JSON.stringify(json)), 32), data = pad(bin, 0);
  return new Uint8Array(Buffer.concat([word(0x46546c67, 2, 28 + text.length + data.length, text.length, 0x4e4f534a), text, word(data.length, 0x004e4942), data]));
}
const binOf = (file: Uint8Array) => { const at = 28 + new DataView(file.buffer, file.byteOffset).getUint32(12, true); return file.subarray(at); };

test('meshopt data unpacks to exactly what was packed, as three.js unpacks it', async () => {
  await MeshoptDecoder.ready;
  assert.equal(streams.length, 13);
  for (const { name, view, packed, raw } of streams) {
    const got = decodeMeshopt(bytes(packed), view), theirs = new Uint8Array(got.length);
    MeshoptDecoder.decodeGltfBuffer(theirs, view.count, view.byteStride, bytes(packed), view.mode, view.filter ?? 'NONE');
    assert.deepEqual(got, theirs, name);
    // The triangle form may turn a triangle, but keeps its corners in order.
    if (view.mode !== 'TRIANGLES') { assert.deepEqual(got, bytes(raw), name); continue; }
    const of = (b: Uint8Array) => { const list = Array.from(view.byteStride === 2 ? new Uint16Array(b.slice().buffer) : new Uint32Array(b.slice().buffer)); return Array.from({ length: list.length / 3 }, (_, t) => { const c = list.slice(t * 3, t * 3 + 3), low = c.indexOf(Math.min(...c)); return [c[low], c[(low + 1) % 3], c[(low + 2) % 3]]; }); };
    assert.deepEqual(of(got), of(bytes(raw)), name);
  }
});

test('meshopt data that is cut short, too long or outside the format is refused', () => {
  for (const { name, view, packed } of streams) {
    const whole = bytes(packed);
    for (let end = 0; end < whole.length; end++) assert.throws(() => decodeMeshopt(whole.subarray(0, end), view), /damaged/, `${name}, ${end} of ${whole.length}`);
    assert.throws(() => decodeMeshopt(new Uint8Array([...whole.subarray(0, 40), 0, ...whole.subarray(40)]), view), /damaged/, name);
    assert.throws(() => decodeMeshopt(Uint8Array.from(whole, (v, i) => (i ? v : v ^ 0x42)), view), /damaged/, name);
  }
  // One triangle that names an earlier side, when there is none.
  assert.throws(() => decodeMeshopt(new Uint8Array([0xe1, 0x10, ...new Array(16).fill(0)]), { byteStride: 2, count: 3, mode: 'TRIANGLES' }), /damaged/);
  const { view, packed } = named('float corners, format 0'), of = (change: object) => () => decodeMeshopt(bytes(packed), { ...view, ...change });
  for (const change of [{ byteStride: 10 }, { byteStride: 260 }, { count: 0 }, { count: 1.5 }, { mode: 'POINTS' }, { mode: 'TRIANGLES', byteStride: 2, count: 4 }]) assert.throws(of(change), /damaged/, JSON.stringify(change));
  for (const filter of ['OCTAHEDRAL', 'QUATERNION', 'COLOR', 'other']) assert.throws(of({ filter }), /not read/, filter);
  // An exponent of 127, outside the format.
  const loud = new Uint8Array(1 + 4 + 32); loud[0] = 0xa0; loud.set([1, 0, 0, 127], 33);
  const one = { byteStride: 4, count: 1, mode: 'ATTRIBUTES' };
  assert.deepEqual(Array.from(decodeMeshopt(loud, one)), [1, 0, 0, 127]);
  assert.throws(() => decodeMeshopt(loud, { ...one, filter: 'EXPONENTIAL' }), /damaged/);
});

test('a few bytes cannot ask for a very large shape', () => {
  assert.throws(() => decodeMeshopt(new Uint8Array(64), { byteStride: 256, count: 1_000_000, mode: 'ATTRIBUTES' }), /too large/);
  // Each view is allowed by itself. The file as a whole is not.
  const count = 5_000_000, blocks = Math.ceil(count / 256), empty = new Uint8Array(1 + blocks * 3 + 24);
  empty[0] = 0xa1;
  for (let i = 0; i < blocks; i++) empty.set([0xaa, 0xaa, 0xaa], 1 + i * 3);
  const extension = { buffer: 0, byteOffset: 0, byteLength: empty.length, byteStride: 12, count, mode: 'ATTRIBUTES' }, many = 5;
  const file = (unused: object[] = []) => glb({ asset: { version: '2.0' }, scene: 0, scenes: [{ nodes: Array.from({ length: many }, (_, i) => i) }], nodes: Array.from({ length: many }, (_, mesh) => ({ mesh })), buffers: [{ byteLength: empty.length }, { byteLength: 60_000_000 * many }],
    bufferViews: [...Array.from({ length: many }, () => ({ buffer: 1, byteLength: 60_000_000, extensions: { KHR_meshopt_compression: extension } })), ...unused], accessors: Array.from({ length: many }, (_, bufferView) => ({ bufferView, componentType: 5126, count: 3, type: 'VEC3', min: [0, 0, 0], max: [0, 0, 0] })),
    meshes: Array.from({ length: many }, (_, POSITION) => ({ primitives: [{ attributes: { POSITION } }] })) }, empty);
  assert.throws(() => readUpload(file()), /too large once unpacked/);
  // A view that nothing uses cannot take from the sum, whatever length it states and wherever it stands.
  for (const byteLength of [-1e12, 'x', null, undefined, 0, 0.5, 1e999]) {
    const unused = { buffer: 1, byteLength, extensions: { KHR_meshopt_compression: extension } };
    assert.throws(() => readUpload(file([unused])), /too large once unpacked|incomplete/, String(byteLength));
    const json = glbJson(file([unused])) as Json; json.bufferViews.unshift(json.bufferViews.pop()); json.accessors.forEach((a: Json) => { a.bufferView++; });
    assert.throws(() => readUpload(glb(json, empty)), /incomplete/, `${byteLength}, first`);
  }
});

/** The file without its pictures, which three.js cannot load outside a browser. */
function bare(file: Uint8Array) {
  const json = structuredClone(glbJson(file)) as Json;
  delete json.textures; delete json.images; delete json.samplers;
  json.materials = json.materials?.map(() => ({ pbrMetallicRoughness: { metallicFactor: 0 } }));
  return glb(json, binOf(file));
}

test('Khronos’ meshopt test file has the shape that Studio shows', async () => {
  assert.equal(readUpload(khronos).surfaces.length, 35);
  assert.equal(readUpload(khronos).textures.size, 10);
  const file = bare(khronos), mine = readUpload(file).surfaces;
  const { scene } = await new GLTFLoader().setMeshoptDecoder(MeshoptDecoder).parseAsync(file.slice().buffer, '');
  scene.updateMatrixWorld(true);
  const corners = (list: number[][]) => list.map(p => p.map(v => v.toFixed(4).replace(/^-(0\.0+)$/, '$1')).join(' ')), theirs: string[] = [];
  scene.traverse(node => {
    const mesh = node as THREE.Mesh;
    if (!mesh.isMesh) return;
    const position = mesh.geometry.getAttribute('position'), index = mesh.geometry.index!;
    theirs.push(corners(Array.from(index.array, i => new THREE.Vector3().fromBufferAttribute(position, i).applyMatrix4(mesh.matrixWorld).toArray())).join('|'));
  });
  assert.deepEqual(mine.map(s => corners(s.indices.map(i => s.positions.slice(i * 3, i * 3 + 3))).join('|')).sort(), theirs.sort());
});

test('a packed model is read as the same model unpacked, under both names', () => {
  const list = ['float corners, format 0', 'whole-number corners over two blocks, format 0', 'triangles of a grid'].map(named), raws = list.map(s => decodeMeshopt(bytes(s.packed), s.view));
  const views = (parts: Uint8Array[]) => { let at = 0; return parts.map(p => { const v = { buffer: 0, byteOffset: at, byteLength: p.length }; at += pad(p, 0).length; return v; }); }, bin = (parts: Uint8Array[]) => Buffer.concat(parts.map(p => pad(p, 0)));
  const json = { asset: { version: '2.0' }, scene: 0, scenes: [{ nodes: [0] }], nodes: [{ mesh: 0 }], meshes: [{ primitives: [{ attributes: { POSITION: 0, TEXCOORD_0: 1 }, indices: 2 }] }],
    accessors: [{ bufferView: 0, componentType: 5126, count: 180, type: 'VEC3', min: [-5, -5, -5], max: [5, 5, 5] }, { bufferView: 1, componentType: 5123, normalized: true, count: 180, type: 'VEC2' }, { bufferView: 2, componentType: 5123, count: 378, type: 'SCALAR' }] };
  const plain = readUpload(glb({ ...json, buffers: [{ byteLength: bin(raws).length }], bufferViews: views(raws).map((v, i) => (i < 2 ? { ...v, byteStride: list[i].view.byteStride } : v)) }, bin(raws)));
  const packed = list.map(s => bytes(s.packed)), places = views(packed);
  for (const name of ['EXT_meshopt_compression', 'KHR_meshopt_compression']) {
    const file = (change: object = {}, more: object = {}, view: object = {}) => glb({ ...json, extensionsRequired: [name], extensionsUsed: [name], buffers: [{ byteLength: bin(packed).length }, { byteLength: 9000, extensions: { [name]: { fallback: true } } }],
      bufferViews: list.map((s, i) => ({ buffer: 1, byteLength: raws[i].length, ...(i < 2 ? { byteStride: s.view.byteStride } : {}), extensions: { [name]: { ...places[i], ...s.view, ...(i ? {} : change) }, ...more }, ...(i ? {} : view) })) }, bin(packed));
    assert.deepEqual(readUpload(file()), plain, name);
    assert.throws(() => readUpload(file({ byteLength: 1e6 })), /incomplete/);
    assert.throws(() => readUpload(file({ byteOffset: -4 })), /incomplete/);
    assert.throws(() => readUpload(file({ buffer: 1 })), /incomplete/);
    assert.throws(() => readUpload(file({ count: 179 })), /incomplete/);
    // One corner more than the view says, which every other check would let pass.
    assert.throws(() => readUpload(file({}, {}, { byteLength: raws[0].length - 12 })), /incomplete/);
    assert.throws(() => readUpload(file({}, { EXT_other: {} })), /compressed/);
  }
});
