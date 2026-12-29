/** CPU-side decision vectors for #444, with no software or hardware GPU claims. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { rasterize, type CameraParams } from './raster';
import type { Vec3 } from './math';
import type { ResolvedScene, Triangle } from './scene';
// Suites of this file: CI names each render test file, so they run from here.
import './kernels/conformance-suite';
import './kernels/qualify-suite';
import './testing/take-numbers-suite';
import './testing/compiled-take-suite';
import './testing/scene-objects-suite';
import './testing/upload-mesh-suite';
import './testing/jpeg-suite';
import './testing/meshopt-suite';
import './testing/score-frames-suite';

const camera: CameraParams = { id: 'kernel-camera', revision: 1, position: [0, 0, 0], target: [0, 0, -1], verticalFovDeg: 90, near: 0.1 };
const options = { width: 8, height: 8, samples: 1, seed: 7 };
const triangle = (indices: [number, number, number], instance: number, z: number, material = 0): Triangle => {
  const span = -z / 2;
  const corners: Vec3[] = [[-span, span, z], [span, span, z], [span, -span, z], [-span, -span, z]];
  const uv: [number, number][] = [[0, 0], [1, 0], [1, 1], [0, 1]];
  return { p: [corners[indices[0]], corners[indices[1]], corners[indices[2]]],
    uv: [uv[indices[0]], uv[indices[1]], uv[indices[2]]], normal: [0, 0, 1], instance, material };
};
const mat: ResolvedScene['materials'][number] = { id: 'white', version: 1, base: [1, 1, 1], texture: null, unlit: true };
const scene = (triangles: Triangle[], materials = [mat]): ResolvedScene => ({
  takeId: 'cpu-corpus', takeDigest: 'cpu-only', lights: [], materials, triangles,
  instances: [{ id: 'first', name: 'First', proxy: false }, { id: 'second', name: 'Second', proxy: false }],
});

test('coverage: the two triangles cover the complete 4×4 square without a diagonal crack', () => {
  const result = rasterize(scene([triangle([0, 1, 2], 0, -2), triangle([0, 2, 3], 1, -2)]), camera, options);
  const expected = Array.from({ length: 64 }, (_, i) => {
    const x = i % 8, y = Math.floor(i / 8);
    return x >= 2 && x <= 5 && y >= 2 && y <= 5;
  });
  // Coverage occupancy is exact outside and inside the geometric edge.
  // The diagonal's winning primitive is intentionally unspecified here.
  assert.deepEqual(Array.from(result.ids, id => id !== -1), expected);
});

test('depth-test: equal stored depth retains the earlier fragment when 1/25 rounds down; closer depth wins', () => {
  const first = triangle([0, 1, 2], 0, -25);
  const sameDepth = triangle([0, 1, 2], 1, -25);
  const closer = triangle([0, 1, 2], 1, -2);
  const sample = 3 * 8 + 4;
  assert.equal(rasterize(scene([first, sameDepth]), camera, options).ids[sample], 0);
  assert.equal(rasterize(scene([sameDepth, first]), camera, options).ids[sample], 1);
  assert.equal(rasterize(scene([first, closer]), camera, options).ids[sample], 1);
});

test('texture-nearest: selects exact linear texels on both axes without blending', () => {
  const material = { ...mat, texture: { width: 2, height: 2, linear: new Float32Array([
    1, 0, 0, 0, 1, 0, 0, 0, 1, 0.25, 0.5, 0.75,
  ]) } };
  const { linear } = rasterize(scene([triangle([0, 1, 2], 0, -2), triangle([0, 2, 3], 0, -2)], [material]), camera, options);
  const pixel = (x: number, y: number) => Array.from(linear.subarray(3 * (y * 8 + x), 3 * (y * 8 + x) + 3));
  assert.deepEqual([pixel(2, 2), pixel(5, 2), pixel(2, 5), pixel(5, 5)],
    [[1,0,0], [0,1,0], [0,0,1], [0.25,0.5,0.75]]);
});
