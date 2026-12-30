/** #444: the spike's comparison rejects wrong pixels, and spike code cannot reach the shipped renderer. No GPU, no candidate binary. */
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { test } from 'node:test';
import { cases, judge } from '../../scripts/backend-spike/compare';
import { GPU_RENDERERS, KERNELS, selectBackend } from './backend';
import { rasterize } from './raster';

const list = await cases();
const reference = (name: string) => {
  const c = list.find(x => x.name === name)!, r = rasterize(c.scene, c.camera, { width: c.width, height: c.height, samples: 1, seed: 7 });
  const linear = Array.from({ length: c.width * c.height }, (_, i) => [...Array.from(r.linear.subarray(i * 3, i * 3 + 3)), 1]).flat();
  return { c, seen: { linear, ids: Array.from(r.ids) } };
};

test('the reference passes against itself, and every kernel is one that backend.ts lists', () => {
  for (const { name, kernel } of list) {
    const { c, seen } = reference(name);
    assert.equal(judge(c, seen).pass, true, name);
    if (kernel !== 'scene') assert.ok(KERNELS.some(k => k.id === kernel), kernel);
  }
});

test('coverage: a hole or an extra pixel away from an edge fails; a side on pixel centres may go either way', () => {
  const plain = reference('square with a shared diagonal');
  plain.seen.ids[2 * 8 + 4] = -1; // covered, off the diagonal
  assert.equal(judge(plain.c, plain.seen).pass, false);
  const extra = reference('square with a shared diagonal');
  extra.seen.ids[0] = 0;
  assert.equal(judge(extra.c, extra.seen).pass, false);
  const side = reference('square with sides on pixel centres');
  for (let y = 2; y <= 5; y++) side.seen.ids[y * 8 + 5] = -1;
  assert.deepEqual(judge(side.c, side.seen).measured, { interiorMismatches: 0, edgeMismatches: 4, coveredPixels: 16 });
});

test('depth-test: the later of two equal depths fails, and so does an empty image', () => {
  const tie = reference('equal depth, first then second');
  assert.equal(judge(tie.c, { ...tie.seen, ids: tie.seen.ids.map(id => (id === 0 ? 1 : id)) }).pass, false);
  assert.equal(judge(tie.c, { ...tie.seen, ids: tie.seen.ids.map(() => -1) }).pass, false);
});

test('texture-nearest: a blended texel fails, and so does an empty image', () => {
  const texels = reference('four texels over a square');
  const blended = [...texels.seen.linear];
  blended[(2 * 8 + 2) * 4 + 1] += 1 / 1024;
  assert.equal(judge(texels.c, { ...texels.seen, linear: blended }).pass, false);
  assert.equal(judge(texels.c, { ...texels.seen, ids: texels.seen.ids.map(() => -1) }).pass, false);
});

test('scene: a change away from an instance boundary, a flipped image and a short buffer fail', () => {
  const { c, seen } = reference('reference still geometry'), { width: W, height: H } = c;
  const flat = seen.ids.findIndex((id, i) => {
    const x = i % W, y = Math.floor(i / W);
    return x > 1 && y > 1 && x < W - 2 && y < H - 2 && [-1, 0, 1].every(dy => [-1, 0, 1].every(dx => seen.ids[i + dy * W + dx] === id));
  });
  const ids = [...seen.ids];
  ids[flat] += 1;
  assert.deepEqual({ ...judge(c, { ...seen, ids }).measured, pass: judge(c, { ...seen, ids }).pass }, { idMismatches: 1, idMismatchFraction: 1 / (W * H), awayFromBoundary: 1, comparedPixels: W * H, pass: false });
  const flipped = Array.from({ length: H }, (_, y) => seen.ids.slice((H - 1 - y) * W, (H - y) * W)).flat();
  assert.equal(judge(c, { ...seen, ids: flipped }).pass, false);
  assert.throws(() => judge(c, { ...seen, ids: seen.ids.slice(1) }), /expected 57600 ids/);
});

test('the shipped build has no GPU renderer and nothing in it refers to the spike', async () => {
  assert.deepEqual([...GPU_RENDERERS], []);
  const probe = async () => ({ state: 'available' as const, value: { adapter: 'SwiftShader', device: 'SwiftShader Device (Subzero)', driver: null } });
  for (const allowCpuFallback of [true, false]) {
    const selected = await selectBackend('gpu', { probe, allowCpuFallback });
    assert.notEqual(selected.observed?.kind, 'gpu');
    assert.notEqual(selected.label, 'gpu');
  }
  const shipped = ['native', 'worker', 'shared', 'client/src'].flatMap(root => readdirSync(new URL(`../../${root}/`, import.meta.url), { recursive: true, encoding: 'utf8' })
    .filter(file => /\.[cm]?[jt]sx?$/.test(file) && !/\.test\.[jt]sx?$/.test(file)).map(file => `${root}/${file}`));
  assert.ok(shipped.includes('native/render/backend.ts'));
  assert.deepEqual(shipped.filter(file => readFileSync(new URL(`../../${file}`, import.meta.url), 'utf8').includes('backend-spike')), []);
});
