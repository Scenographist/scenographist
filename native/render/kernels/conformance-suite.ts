/** #444/#446: the twelve kernels as specified, against hand-worked values, the whole renderer, and wrong candidates. CPU only. */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { KERNELS } from '../backend';
import { cameraBasis, rasterize, RENDER_DEFAULTS, sampleOffsets } from '../raster';
import { resolveScene } from '../scene';
import { cameraOf } from '../still';
import { readTake } from '../take-manifest';
import { fixtureTake } from '../testing/fixture';
import { cases, checkCase, judge, KERNEL, SPEC, type Case, type KernelId } from './conformance';
import * as ref from './reference';

const all = cases();
const rounded = (c: Case) => c.records.map(r => KERNEL[c.kernel].reference(r, c.params).map((x, i) => (KERNEL[c.kernel].out[i] === 'f' ? Math.fround(x) : x)));

test('the specification covers exactly the kernels the renderer lists, and the page shows every one', () => {
  assert.deepEqual(Object.keys(SPEC.kernels), KERNELS.map(k => k.id));
  assert.deepEqual(Object.keys(KERNEL), KERNELS.map(k => k.id));
  const page = readFileSync(new URL('../../../docs/render-kernels.md', import.meta.url), 'utf8');
  for (const [id, k] of Object.entries(SPEC.kernels)) for (const text of [`### ${id}`, k.in, k.out, k.range, k.tolerance, k.failure]) assert.ok(page.includes(text), `${id}: the page does not say "${text}"`);
});

test('the reference, rounded to float32, passes every case with at least 95% of random records scored', () => {
  for (const c of all) {
    checkCase(c);
    const v = judge(c, rounded(c));
    assert.ok(v.pass, `${c.kernel}, ${c.name}: ${v.first}`);
    if (c.name !== 'shared side') assert.ok(v.scored >= 0.95 * v.records, `${c.kernel}, ${c.name}: only ${v.scored} of ${v.records} scored`);
  }
});

test('values worked out by hand', () => {
  // Camera at (1, 2, 3) looking along −z.
  assert.deepEqual(ref.worldToView([2, 4, -1], [1, 2, 3, 1, 0, 0, 0, 1, 0, 0, 0, -1]), [1, 2, 4]);
  // Depths 1, 3 and 3 with near 2: the two crossing sides are cut half way.
  const clipped = ref.nearClip([[0, 0, 1], [4, 0, 3], [0, 4, 3]].flatMap(p => [...p, ...p, p[0] / 4, p[1] / 4]), [2]);
  assert.equal(clipped[0], 4);
  assert.deepEqual([0, 1, 2, 3].map(i => clipped.slice(1 + i * 8, 4 + i * 8)), [[2, 0, 2], [4, 0, 3], [0, 4, 3], [0, 2, 2]]);
  assert.deepEqual(ref.perspectiveProject([1, 1, 2], [1, 2, 200, 100]), [125, 25, 0.5]);
  assert.deepEqual(ref.coverage([0, 0, 4, 0, 0, 4, 1, 1]), [1, 0.5, 0.25, 0.25]);
  assert.deepEqual(ref.depthTest([0.5, 7, 0.5, 8, 0.75, 9, 0.6, 10]), [0.75, 9]);
  // Half way on screen between depths 1 and 3 is a quarter of the way along the surface.
  assert.deepEqual(ref.interpolate([0.5, 0.5, 0, 1, 1 / 3, 1, 0, 0, 1, 0, 0, 0, 0, 0, 0, 8, 0, 0, 0, 0, 0]).map(x => Math.round(x * 1e12) / 1e12), [0.25, 0, 2, 0, 0]);
  assert.deepEqual(ref.textureNearest([0.5, 1], [2, 1, 1, 2, 3, 4, 5, 6]), [4, 5, 6]);
  // 100π cd, 5 m away, straight on: 4 × albedo, plus 0.1 × albedo ambient, twice the exposure.
  assert.deepEqual(ref.lambert([0.5, 1, 0, 0, 0, 0, 0, 0, 1, 0], [0, 0, 9, 0.1, 2, 0, 0, 5, 1, 1, 1, 100 * Math.PI]).map(x => Math.round(x * 1e12) / 1e12), [4.1, 8.2, 0]);
  assert.deepEqual([ref.proxyHatch([0, 1, 0, 0.5, 5.5, 1]), ref.proxyHatch([0, 1, 0, 0.5, 4.5, 1])], [[0, 1, 0], [0.5, 0.5, 0.5]]);
  assert.deepEqual(ref.accumulate([1, 0, 4, 3, 0, 0, 0, 2, 0, 0, 2, 0], [4]), [1, 1, 1]);
  assert.deepEqual(ref.displayEncode([0, 1, 0.5]), [0, 255, 188]);
});

test('the kernels in order make the same image as the renderer, bit for bit', () => {
  const take = fixtureTake({ proxySpeaker: true }), read = readTake(take.bundle, take.digest);
  const scene = resolveScene(read, { allowProxies: ['speaker-scan'] }), cam = cameraOf(read, 'cam-2', 1);
  // The camera moves in until the floor crosses the near plane, so clipping is used too.
  cam.near = 4;
  const [W, H, samples, seed] = [80, 45, 4, 11], { f, r, u } = cameraBasis(cam), t = Math.tan((cam.verticalFovDeg * Math.PI) / 360), { ambient, exposure, background } = RENDER_DEFAULTS;
  const view = [...cam.position, ...r, ...u, ...f], lights = [...cam.position, ambient, exposure, ...scene.lights.flatMap(l => [...l.position, ...l.color, l.intensityCd])];
  let cut = 0;
  const tris = scene.triangles.flatMap((tri, index) => {
    const [n, ...v] = ref.nearClip(tri.p.flatMap((p, k) => [...ref.worldToView(p, view), ...p, ...tri.uv[k]]), [cam.near]);
    if (n && n !== 3) cut++;
    return Array.from({ length: Math.max(0, n - 2) }, (_, k) => ({ index, corners: [0, k + 1, k + 2].map(i => ({ screen: ref.perspectiveProject(v.slice(i * 8), [t, W / H, W, H]), world: v.slice(i * 8 + 3, i * 8 + 6), uv: v.slice(i * 8 + 6, i * 8 + 8) })) }));
  });
  assert.ok(cut > 0 && new Set(tris.map(x => x.index)).size < scene.triangles.length, 'the near plane must cut some triangles and remove others');
  const at = (x: number, y: number) => {
    const hits = tris.map(s => ({ s, hit: ref.coverage([...s.corners.flatMap(c => c.screen.slice(0, 2)), x, y]) })).filter(h => h.hit[0]);
    const fragments = hits.map(({ s, hit }) => hit[1] * s.corners[0].screen[2] + hit[2] * s.corners[1].screen[2] + hit[3] * s.corners[2].screen[2]);
    return hits[ref.depthTest(fragments.flatMap((w, i) => [w, i]))[1]];
  };
  const linear = new Float32Array(W * H * 3), ids = new Int32Array(W * H), offsets = sampleOffsets(samples, seed);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const colours = offsets.flatMap(([ox, oy]) => {
      const seen = at(x + ox, y + oy);
      if (!seen) return background.map(Math.fround);
      const tri = scene.triangles[seen.s.index], m = scene.materials[tri.material], c = seen.s.corners;
      const [tu, tv, ...P] = ref.interpolate([...seen.hit.slice(1), ...c.map(q => q.screen[2]), ...c.flatMap(q => q.uv), ...c.flatMap(q => q.world)]);
      const texel = m.texture ? ref.textureNearest([tu, tv], [m.texture.width, m.texture.height, ...Array.from(m.texture.linear)]) : null;
      const albedo = m.base.map((b, k) => (texel ? b * texel[k] : b));
      return ref.proxyHatch([...ref.lambert([...albedo, ...P, ...tri.normal, m.unlit ? 1 : 0], lights), x + ox, y + oy, scene.instances[tri.instance].proxy ? 1 : 0]).map(Math.fround);
    });
    linear.set(ref.accumulate(colours, [samples]), (y * W + x) * 3);
    const centre = at(x + 0.5, y + 0.5);
    ids[y * W + x] = centre ? scene.triangles[centre.s.index].instance : -1;
  }
  const whole = rasterize(scene, cam, { width: W, height: H, samples, seed });
  assert.deepEqual(ids, whole.ids);
  assert.deepEqual(linear, whole.linear);
  assert.ok(new Set(ids).size > 4);
});

test('each kernel rejects the mistake its specification names', () => {
  const f = Math.fround, mistakes: Record<KernelId, (v: number[], p: number[]) => number[]> = {
    // Dot products first, camera subtracted last, at float32.
    'world-to-view': (v, p) => [3, 6, 9].map(o => { const d = (q: number[]) => f(f(f(q[0] * p[o]) + f(q[1] * p[o + 1])) + f(q[2] * p[o + 2])); return f(d(v) - d(p)); }),
    'near-clip': (v, p) => { const r = ref.nearClip(v, p); return r[0] ? r : [0, ...v, ...new Array(8).fill(0)]; },
    'perspective-project': (v, p) => { const [x, y, w] = ref.perspectiveProject(v, p); return [x, p[3] - y, w]; },
    coverage: v => { const r = ref.coverage(v); return r[0] && Math.min(r[1], r[2], r[3]) === 0 ? [0, 0, 0, 0] : r; },
    'depth-test': v => { let best = [0, -1]; for (let i = 0; i < 8; i += 2) if (v[i] && v[i] >= best[0]) best = [v[i], v[i + 1]]; return best; },
    'perspective-correct-interpolation': v => { const flat = [...v]; flat.splice(3, 3, 1, 1, 1); return ref.interpolate(flat); },
    'texture-nearest': (v, p) => ref.textureNearest(v.map(x => x - Math.floor(x)), p),
    'lambert-point-lights': (v, p) => ref.lambert([...v.slice(0, 9), 0], p),
    // What a division one step low gives on a stripe edge.
    'proxy-hatch': v => { const s = v[3] + v[4]; return v[5] && s % 6 === 0 ? ref.proxyHatch([v[0], v[1], v[2], s - 1, 0, 1]) : ref.proxyHatch(v); },
    'sample-accumulate': (v, p) => ref.accumulate(v, p).map(x => Math.sqrt(x) ** 2.001),
    'id-pass': v => ref.idPass(v).map(f),
    'display-encode': v => ref.displayEncode(v).map(x => ref.displayEncode([x / 255, 0, 0])[0]),
  };
  for (const id of Object.keys(KERNEL) as KernelId[]) {
    const results = all.filter(c => c.kernel === id).map(c => judge(c, c.records.map(r => mistakes[id](r, c.params))));
    assert.ok(results.some(v => !v.pass), `${id}: the mistake was not noticed`);
  }
});

test('NaN, infinity, a wrong word type or a wrong shape never reach a device', () => {
  const c = all.find(x => x.kernel === 'depth-test')!, one = [...c.records[0]];
  for (const [word, value] of [[0, NaN], [0, Infinity], [0, 0.1], [1, 1.5], [1, 2 ** 31]] as const) assert.throws(() => checkCase({ ...c, records: [one.map((x, i) => (i === word ? value : x))] }), /is not a finite/);
  assert.throws(() => checkCase({ ...c, records: [one.slice(1)] }), /words instead of/);
  assert.throws(() => checkCase({ ...c, params: [NaN] }), /parameter/);
  assert.equal(judge(c, c.records.map(() => [NaN, NaN])).pass, false);
  assert.throws(() => judge(c, []), /0 results/);
});
