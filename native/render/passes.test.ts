/** Geometry passes and their file (#1164). CPU only. */
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import test from 'node:test';
import { readExrLayers, writeExrLayers, writePasses } from './exr-layers';
import { geometryPasses, UNLABELLED } from './passes';
import { cameraBasis, projectPoint, rasterize } from './raster';
import { resolveScene } from './scene';
import { cameraOf, renderStill } from './still';
import { manifestDigest, readTake, TakeError } from './take-manifest';
import { fixtureTake } from './testing/fixture';

const KIND: Record<string, string> = { 'exhibit-1': 'exhibit', 'exhibit-2': 'exhibit', stand: 'plinth' };
const size = { width: 160, height: 90 };
function scene(move = 0) {
  const t = fixtureTake({ instances: xs => xs.map(i => ({ ...i, ...(KIND[i.id] ? { kind: KIND[i.id] } : {}), ...(i.id === 'exhibit-2' ? { position_m: { ...i.position_m, x: i.position_m.x + move } } : {}) })) });
  const take = readTake(t.bundle, t.digest);
  return { t, take, scene: resolveScene(take), camera: cameraOf(take, 'cam-1') };
}
const { t: fixture, take, scene: resolved, camera } = scene();
const picture = rasterize(resolved, camera, { ...size, samples: 1, seed: 7 }), passes = geometryPasses(resolved, camera, size);

test('names the same object in each pixel as the renderer', () => {
  assert.ok(passes.object.every((o, p) => o === picture.ids[p] + 1));
  assert.ok(new Set(passes.object).size > 4);
});

test('depth and normal lead back to a point on the named object', () => {
  const { f, r, u } = cameraBasis(camera), t = Math.tan((camera.verticalFovDeg * Math.PI) / 360);
  let checked = 0;
  for (let p = 0; p < passes.depth.length; p += 7) {
    if (!passes.object[p]) { assert.equal(passes.depth[p], Infinity); continue; }
    const x = (((p % size.width) + 0.5) / size.width * 2 - 1) * t * (size.width / size.height), y = (1 - ((Math.floor(p / size.width) + 0.5) / size.height) * 2) * t, z = passes.depth[p];
    const P = [0, 1, 2].map(k => camera.position[k] + z * (f[k] + x * r[k] + y * u[k])), N = [0, 1, 2].map(k => passes.normal[p * 3 + k]);
    assert.ok(Math.abs(Math.hypot(...N) - 1) < 1e-6);
    assert.ok(N.reduce((s, n, k) => s + n * (camera.position[k] - P[k]), 0) >= 0, 'faces the camera');
    // The point lies in the plane of one of the object's own triangles that has this normal.
    assert.ok(resolved.triangles.some(tri => tri.instance === passes.object[p] - 1 && Math.abs(tri.normal.reduce((s, n, k) => s + n * N[k], 0)) > 0.9999 && Math.abs(N.reduce((s, n, k) => s + n * (P[k] - tri.p[0][k]), 0)) < 1e-3));
    checked++;
  }
  assert.ok(checked > 500);
});

test('base colour has no light in it', () => {
  const red = resolved.materials.findIndex(m => m.id === 'panel-red'), p = passes.object.findIndex(o => o > 0 && resolved.triangles.some(tri => tri.instance === o - 1 && tri.material === red));
  assert.deepEqual([...passes.albedo.slice(p * 3, p * 3 + 3)], [0.8, 0.04, 0.04].map(Math.fround));
});

test('labels follow the kind in the take, and say when a take has none', () => {
  assert.deepEqual(passes.kinds, ['exhibit', 'plinth', UNLABELLED]);
  passes.object.forEach((o, p) => assert.equal(o ? passes.kinds[passes.kind[p] - 1] : 0, o ? KIND[passes.objects[o - 1]] ?? UNLABELLED : 0));
  const old = fixtureTake(), read = readTake(old.bundle, old.digest);
  assert.deepEqual(geometryPasses(resolveScene(read), camera, size).kinds, [UNLABELLED]);
  // A kind is part of the frozen take. It does not change the picture.
  assert.notEqual(fixture.digest, old.digest);
  const still = (t: typeof old) => renderStill(t.bundle, { takeDigest: t.digest, cameraId: 'cam-1', profile: 'preview', seed: 7 }, 'x').raster.linear;
  assert.deepEqual(still(fixture), still(old));
  for (const kind of ['', 'a b', 'x'.repeat(101), 5 as never]) {
    const bad = fixtureTake({ instances: xs => xs.map(i => ({ ...i, kind })) });
    assert.throws(() => readTake(bad.bundle, manifestDigest(bad.manifest)), TakeError);
  }
});

test('motion is what moved since the last frame, in pixels', () => {
  const before = scene(-0.2), moving = geometryPasses(resolved, camera, size, before), id = resolved.instances.findIndex(i => i.id === 'exhibit-2') + 1;
  const centre = take.manifest.instances.find(i => i.id === 'exhibit-2')!;
  assert.equal(centre.parentId, null);
  let seen = 0;
  passes.object.forEach((o, p) => {
    const [dx, dy] = [moving.motion![p * 2], moving.motion![p * 2 + 1]];
    if (o !== id) { assert.ok(Math.abs(dx) < 1e-4 && Math.abs(dy) < 1e-4); return; }
    // 0.2 m to the right at this pixel's depth, across the view.
    const want = 0.2 / (passes.depth[p] * Math.tan((camera.verticalFovDeg * Math.PI) / 360) * (size.width / size.height)) * size.width / 2;
    assert.ok(Math.abs(dx - want) < 0.01 && Math.abs(dy) < 0.01, `${dx} ${want}`);
    seen++;
  });
  assert.ok(seen > 20);
  // A camera that looked the other way did not have the surface in view: counted, not guessed.
  const turned = { ...camera, target: camera.position.map((c, k) => 2 * c - camera.target[k]) as typeof camera.target };
  const lost = geometryPasses(resolved, camera, size, { scene: resolved, camera: turned });
  assert.equal(lost.motionUnknown, passes.object.filter(Boolean).length);
  assert.ok(projectPoint(turned, 160, 90, camera.target) === null);
  assert.throws(() => geometryPasses(resolved, camera, size, { scene: { ...resolved, triangles: resolved.triangles.slice(1) }, camera }), /same objects/);
});

test('the file gives every pass back, with its labels', () => {
  const moving = geometryPasses(resolved, camera, size, scene(-0.2)), bytes = writePasses(picture.linear, moving, { 'scenographist:take': fixture.digest });
  // For a check with another reader: node … EXR_OUT=file.
  if (process.env.EXR_OUT) writeFileSync(process.env.EXR_OUT, bytes);
  const file = readExrLayers(bytes), data = (n: string) => file.channels.get(n)!.data;
  assert.deepEqual([...file.channels.keys()], ['B', 'G', 'R', 'Z', 'albedo.B', 'albedo.G', 'albedo.R', 'kind.id', 'motion.X', 'motion.Y', 'normal.X', 'normal.Y', 'normal.Z', 'object.id']);
  assert.deepEqual([data('Z'), data('object.id'), data('kind.id')], [moving.depth, moving.object, moving.kind]);
  assert.ok(data('motion.X').every((v, p) => v === moving.motion![p * 2]));
  assert.ok(data('normal.Y').every((v, p) => Math.abs(v - moving.normal[p * 3 + 1]) < 1e-3));
  assert.ok(data('R').every((v, p) => Math.abs(v - picture.linear[p * 3]) <= Math.abs(picture.linear[p * 3]) * 1e-3 + 1e-6));
  assert.deepEqual([JSON.parse(file.text['scenographist:kinds']), file.text['scenographist:take']], [moving.kinds, fixture.digest]);
  assert.ok(bytes.length < (size.width * size.height * (4 * 5 + 2 * 9)) / 2, 'compressed');
  assert.deepEqual(writePasses(picture.linear, moving, { 'scenographist:take': fixture.digest }), bytes);
});

test('blocks that do not compress, odd sizes and extreme values survive', () => {
  const [w, h] = [7, 35], noise = Uint32Array.from({ length: w * h }, (_, i) => Math.imul(i + 1, 2654435761) >>> 0), floats = Float32Array.from(noise, (v, i) => [v, -0, Infinity, 1e-40, -v / 3][i % 5]);
  const file = readExrLayers(writeExrLayers([{ name: 'a', type: 'uint', data: noise }, { name: 'b', type: 'float', data: floats }], w, h));
  assert.deepEqual([file.channels.get('a')!.data, file.channels.get('b')!.data], [noise, floats]);
  for (const names of [['a', 'a'], ['1'], ['x'.repeat(32)], []]) assert.throws(() => writeExrLayers(names.map(name => ({ name, type: 'uint', data: noise })), w, h), RangeError);
  assert.throws(() => writeExrLayers([{ name: 'a', type: 'uint', data: noise }], w, h + 1), RangeError);
});

test('a damaged file is refused at every cut and for every changed length', () => {
  const [w, h] = [5, 20], bytes = Buffer.from(writeExrLayers([{ name: 'a', type: 'float', data: new Float32Array(w * h).fill(2) }], w, h));
  for (let n = 0; n < bytes.length; n++) assert.throws(() => readExrLayers(bytes.subarray(0, n)));
  assert.throws(() => readExrLayers(Buffer.concat([bytes, Buffer.from([0])])), /extra data/);
  // A header that asks for far more than the file holds.
  const window = bytes.indexOf('dataWindow') + 'dataWindow\0box2i\0'.length + 4, display = bytes.indexOf('displayWindow') + 'displayWindow\0box2i\0'.length + 4, huge = Buffer.from(bytes);
  for (const at of [window, display]) { huge.writeInt32LE(4095, at + 8); huge.writeInt32LE(2303, at + 12); }
  assert.throws(() => readExrLayers(huge));
  for (const at of [window, display]) huge.writeInt32LE(2 ** 31 - 1, at + 8);
  assert.throws(() => readExrLayers(huge), /budget/);
});
