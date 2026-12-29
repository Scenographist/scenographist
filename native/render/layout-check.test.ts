/** The layout check on pictures of the authored fixture (#1167). No generated picture exists yet. */
import assert from 'node:assert/strict';
import test from 'node:test';
import { toDisplay } from './color';
import { checkLayout } from './layout-check';
import { mulberry32 } from './math';
import { geometryPasses } from './passes';
import { rasterize } from './raster';
import { resolveScene } from './scene';
import { cameraOf } from './still';
import { readTake } from './take-manifest';
import { frozenFixture } from './testing/frozen-fixture';

const W = 320, H = 180;
async function view(cam: string, moved?: string) {
  const t = await frozenFixture({ objects: xs => xs.map(o => (o.id === moved ? { ...o, position: { ...o.position, x: o.position.x + 0.15 } } : o)) }), take = readTake(t.bundle, t.digest);
  const scene = resolveScene(take), camera = cameraOf(take, cam);
  return { passes: geometryPasses(scene, camera, { width: W, height: H }), rgb: toDisplay(rasterize(scene, camera, { width: W, height: H, samples: 4, seed: 7 }).linear, W, H) };
}
const pixels = (rgb: Uint8Array, from: (x: number, y: number) => [number, number]) => Uint8Array.from(rgb, (_, i) => {
  const p = Math.floor(i / 3), [x, y] = from(p % W, Math.floor(p / W));
  return rgb[(Math.min(H - 1, Math.max(0, y)) * W + Math.min(W - 1, Math.max(0, x))) * 3 + (i % 3)];
});

// How many outlines are long enough to judge.
for (const [cam, seen] of [['cam-1', 10], ['cam-2', 11]] as const) {
  const { passes, rgb } = await view(cam), check = (picture: Uint8Array) => checkLayout(passes, { width: W, height: H, rgb: picture });
  test(`${cam}: another look with the same layout is kept`, () => {
    const random = mulberry32(3);
    const looks = { same: rgb, inverted: rgb.map(v => 255 - v), brighter: rgb.map(v => 255 * (v / 255) ** 0.5), grain: Uint8Array.from(rgb, v => Math.min(255, Math.max(0, v + (random() - 0.5) * 30))), sepia: Uint8Array.from(rgb, (_, i) => { const p = i - (i % 3); return ((rgb[p] + rgb[p + 1] + rgb[p + 2]) / 3) * [1, 0.8, 0.6][i % 3]; }) };
    for (const [name, picture] of Object.entries(looks)) { const r = check(picture); assert.equal(r.status, 'kept', `${name}: ${r.reasons}`); assert.equal(r.objects.length, seen); }
    assert.equal(check(pixels(rgb, (x, y) => [x - 1, y])).status, 'kept', 'one pixel is within the tolerance');
    assert.deepEqual(check(rgb), check(rgb));
  });
  test(`${cam}: a moved, turned or empty picture is not`, () => {
    for (const [dx, dy] of [[4, 0], [-8, 0], [0, 6], [5, -5]]) {
      const r = check(pixels(rgb, (x, y) => [x - dx, y - dy]));
      assert.equal(r.status, 'changed');
      assert.deepEqual(r.whole.offset, [dx, dy]);
    }
    const random = mulberry32(5);
    for (const picture of [pixels(rgb, (x, y) => [W - 1 - x, y]), pixels(rgb, (x, y) => [x, H - 1 - y]), new Uint8Array(rgb.length).fill(90), Uint8Array.from(rgb, () => random() * 255)]) assert.equal(check(picture).status, 'changed');
  });
  test(`${cam}: names the object that moved`, async () => {
    const r = check((await view(cam, 'exhibit-2')).rgb);
    assert.equal(r.status, 'changed');
    assert.equal(r.whole.state, 'kept');
    assert.ok(r.objects.some(o => o.object === 'exhibit-2' && o.state === 'moved'));
    assert.match(r.reasons.join(), /exhibit-2 moved by/);
  });
}
test('known limit: a small move can go unseen', async () => {
  // 15 cm, and most of the outline still lies on its own old edges. If this is found one day, that is better: update docs too.
  assert.equal(checkLayout((await view('cam-1')).passes, { width: W, height: H, rgb: (await view('cam-1', 'speaker')).rgb }).status, 'kept');
});
test('without an outline there is no answer, and sizes must agree', () => {
  const empty = { width: 32, height: 32, object: new Uint32Array(1024), objects: [] };
  assert.equal(checkLayout(empty, { width: 32, height: 32, rgb: new Uint8Array(3072) }).status, 'undecided');
  assert.throws(() => checkLayout(empty, { width: 32, height: 31, rgb: new Uint8Array(2976) }), RangeError);
});
