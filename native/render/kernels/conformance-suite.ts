/** #444/#446: the kernels as specified, against hand-worked values, the whole renderer, and wrong candidates. CPU only. */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { ADDED_KERNELS, KERNELS } from '../backend';
import { normalize } from '../math';
import { cameraBasis, rasterize, RENDER_DEFAULTS, sampleOffsets } from '../raster';
import { resolveScene } from '../scene';
import { cameraOf } from '../still';
import { readTake } from '../take-manifest';
import { frozenFixture } from '../testing/fixture';
import { cases, checkCase, judge, KERNEL, SPEC, type Case, type KernelId } from './conformance';
import { dispatches, refusal } from './input-rules';
import * as ref from './reference';

const all = cases(), listed = [...KERNELS, ...ADDED_KERNELS].map(k => k.id), added = new Set<string>(ADDED_KERNELS.map(k => k.id));
const rounded = (c: Case) => c.records.map(r => KERNEL[c.kernel].reference(r, c.params).map((x, i) => (KERNEL[c.kernel].out[i] === 'f' ? Math.fround(x) : x)));

test('the specification covers exactly the kernels the renderer lists, and the page shows every one', () => {
  assert.deepEqual(Object.keys(SPEC.kernels), listed);
  assert.deepEqual(Object.keys(KERNEL), listed);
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
  // A lamp 4 m up, aimed straight down, 60° beam and 120° field: half at 30° off the axis, a tenth at 60°, nothing defined by it behind.
  const down = ref.beamParams({ position: [0, 4, 0], beam: { direction: [0, -1, 0], beamAngle: 60, fieldAngle: 120 } }), near = (x: number, want: number) => assert.ok(Math.abs(x - want) < 1e-12, `${x} is not ${want}`);
  near(ref.beamShape([0, 0, 0], down)[0], 1); near(ref.beamShape([4 * Math.tan(Math.PI / 6), 0, 0], down)[0], 0.5); near(ref.beamShape([0, 0, 4 * Math.tan(Math.PI / 3)], down)[0], 0.1);
  const cone = ref.beamParams({ position: [0, 4, 0], beam: { direction: [0, -1, 0], beamAngle: 60 } });
  assert.deepEqual([[2.3, 0, 0], [2.4, 0, 0], [0, 9, 0]].map(v => ref.beamShape(v, cone)[0]), [1, 0, 0]);
  assert.deepEqual([[0, 0], [1, 1], [2, 2]].map(p => ref.textureWrap([-0.25, 1.25], p)), [[-0.25, 1.25], [0.75, 0.25], [0.25, 0.75]]);
});

test('the kernels in order make the same image as the renderer, bit for bit', async () => {
  const take = await frozenFixture({ objects: xs => xs.map(o => (o.id === 'speaker' ? { ...o, fidelity: 'proxy' } : o)) }), read = readTake(take.bundle, take.digest);
  const scene = resolveScene(read, { allowProxies: ['object:speaker'] }), cam = cameraOf(read, 'cam-2');
  // Every wrap and both kinds of beam are used: the chart runs past its edges, and a soft lamp joins the take's even cone.
  const chart = scene.materials.findIndex(m => m.texture), key = scene.lights[0];
  scene.materials[chart].texture!.wrap = ['repeat', 'mirror'];
  for (const tri of scene.triangles) if (tri.material === chart) tri.uv = tri.uv.map(([a, b]) => [a * 2.6 - 0.7, b * 2.2 - 0.9]) as typeof tri.uv;
  scene.lights.push({ ...key, id: 'soft', position: [-2, 3, 1], color: [1, 0.6, 0.3], beam: { direction: normalize([0.5, -0.7, -0.6]), beamAngle: 25, fieldAngle: 60 } });
  // The camera moves in until the floor crosses the near plane, so clipping is used too.
  cam.near = 4;
  const [W, H, samples, seed] = [80, 45, 4, 11], { f, r, u } = cameraBasis(cam), t = Math.tan((cam.verticalFovDeg * Math.PI) / 360), { ambient, exposure, background } = RENDER_DEFAULTS;
  const view = [...cam.position, ...r, ...u, ...f], lights = (P: number[]) => [...cam.position, ambient, exposure, ...scene.lights.flatMap(l => [...l.position, ...l.color, l.intensityCd * ref.beamShape(P, ref.beamParams({ ...l, beam: l.beam! }))[0]])];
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
      const texel = m.texture ? ref.textureNearest(ref.textureWrap([tu, tv], (m.texture.wrap ?? ['clamp', 'clamp']).map(w => ['clamp', 'repeat', 'mirror'].indexOf(w))), [m.texture.width, m.texture.height, ...Array.from(m.texture.linear)]) : null;
      const albedo = m.base.map((b, k) => (texel ? b * texel[k] : b));
      return ref.proxyHatch([...ref.lambert([...albedo, ...P, ...tri.normal, m.unlit ? 1 : 0], lights(P)), x + ox, y + oy, scene.instances[tri.instance].proxy ? 1 : 0]).map(Math.fround);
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
    // The renderer's own formula at float32: acos loses the angles near the axis.
    'beam-shape': (v, p) => { const L = [0, 1, 2].map(k => f(p[k] - v[k])), far = f(Math.hypot(...L)); return [ref.beamStrength(f(Math.acos(Math.min(1, f(-[0, 1, 2].reduce((s, k) => f(s + f(p[3 + k] * f(L[k] / far))), 0))))), p[6], p[7])]; },
    // A remainder that keeps the sign.
    'texture-wrap': (v, p) => v.map((x, k) => (p[k] === 1 ? x % 1 : ref.textureWrap([x, x], [p[k], p[k]])[0])),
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

test('the fixtures and their expected outputs are the pinned ones', () => {
  // Little-endian words, as a device gets them. A changed seed, case or reference shows here first.
  const digest = (set: Case[], rows: (c: Case) => [string, number[][]][]) => { const h = createHash('sha256'); for (const c of set) for (const [type, list] of rows(c)) for (const row of list) {
    const view = new DataView(new ArrayBuffer(row.length * 4));
    row.forEach((x, i) => (type[i % type.length] === 'i' ? view.setInt32(i * 4, x, true) : view.setFloat32(i * 4, x, true)));
    h.update(new Uint8Array(view.buffer));
  } return h.digest('hex'); };
  for (const [set, pin] of [[all.filter(c => !added.has(c.kernel)), SPEC.fixtures], [all.filter(c => added.has(c.kernel)), SPEC.fixtures.added]] as const)
    assert.deepEqual({ inputs: digest(set, c => [['f', [c.params]], [KERNEL[c.kernel].in, c.records]]), expected: digest(set, c => [[KERNEL[c.kernel].out, rounded(c)]]) },
      { inputs: pin.inputsSha256, expected: pin.expectedSha256 });
});

test('every fixture is valid input, and each kernel refuses input outside its range', () => {
  for (const c of all) assert.equal(refusal(c), null);
  const first = (id: KernelId) => all.find(c => c.kernel === id)!, set = (list: number[], at: number, x: number) => list.map((y, i) => (i === at ? x : y));
  const record = (id: KernelId, at: number, x: number): Case => ({ ...first(id), records: [set(first(id).records[0], at, x)] }), param = (id: KernelId, at: number, x: number): Case => ({ ...first(id), params: set(first(id).params, at, x) });
  const lit = first('lambert-point-lights'), refused: [Case, RegExp][] = [
    [record('world-to-view', 0, 1001), /1000 m/], [param('world-to-view', 0, -1001), /1000 m/], [param('world-to-view', 3, 2), /unit vectors/],
    [param('near-clip', 0, 0), /near plane/], [param('near-clip', 0, 101), /near plane/], [record('near-clip', 3, 1001), /too far/],
    [record('perspective-project', 2, 0), /depth/], [record('perspective-project', 2, -1), /depth/], [param('perspective-project', 0, 0), /field of view/], [param('perspective-project', 2, 8193), /8192/], [param('perspective-project', 3, 1.5), /8192/],
    [record('coverage', 0, 32769), /guard band/], [{ ...first('coverage'), params: [1] }, /no parameters/],
    [record('depth-test', 0, -1), /1\/depth/], [record('depth-test', 0, 1001), /1\/depth/],
    [record('perspective-correct-interpolation', 0, 1.5), /barycentric/], [record('perspective-correct-interpolation', 3, 0), /above 0/],
    [param('texture-nearest', 0, 0), /4096/], [param('texture-nearest', 0, 4097), /4096/], [param('texture-nearest', 0, 6), /texel count/],
    [param('lambert-point-lights', 4, -1), /exposure/], [param('lambert-point-lights', 11, -1), /intensity/], [{ ...lit, params: lit.params.slice(0, -1) }, /whole lights/],
    [{ ...lit, params: [...lit.params.slice(0, 5), ...Array(65 * 7).fill(0)] }, /64/], [record('lambert-point-lights', 6, 3), /unit vector/], [record('lambert-point-lights', 9, 2), /unlit/],
    [{ ...lit, records: [[1, 1, 1, lit.params[5] + 0.0005, lit.params[6], lit.params[7], 0, 0, 1, 0]] }, /1 mm/],
    [record('proxy-hatch', 3, -1), /outside the frame/], [record('proxy-hatch', 5, 2), /proxy/],
    [param('sample-accumulate', 0, 3), /square/], [param('sample-accumulate', 0, 81), /square/], [record('sample-accumulate', 0, -1), /65,504/], [record('sample-accumulate', 191, 1), /unused/],
    [record('beam-shape', 0, 1001), /1000 m/], [param('beam-shape', 0, 1001), /1000 m/], [param('beam-shape', 3, 2), /unit vector/], [param('beam-shape', 6, 2), /120°/], [param('beam-shape', 7, 0.1), /exponent/],
    [{ ...first('beam-shape'), records: [first('beam-shape').params.slice(0, 3)] }, /1 mm/], [param('texture-wrap', 0, 3), /wrap/], [record('texture-wrap', 0, 2e6), /repeats/],
    [record('id-pass', 11, -1), /negative/], [record('id-pass', 2, 40000), /guard band/],
  ];
  for (const [c, why] of refused) assert.match(refusal(c) ?? 'accepted', why, `${c.kernel}`);
  // Every kernel except the one that takes any finite value has at least one refusal.
  assert.deepEqual((Object.keys(KERNEL) as KernelId[]).filter(id => !refused.some(([c]) => c.kernel === id)), ['display-encode']);
});

test('work is split so that every conforming device accepts it, and no record is lost or run twice', () => {
  for (const id of Object.keys(KERNEL) as KernelId[]) for (const [n, w] of [[0, 1], [1, 128], [129, 128], [70_000, 1], [20_000_000, 64]] as const) {
    const words = Math.max(KERNEL[id].in.length, KERNEL[id].out.length);
    let next = 0;
    for (const d of dispatches(id, n, w)) {
      assert.equal(d.firstRecord, next);
      assert.ok(d.records > 0 && d.workgroups <= 65_535 && d.workgroups * w >= d.records && (d.workgroups - 1) * w < d.records && d.records * words * 4 <= 2 ** 27);
      next += d.records;
    }
    assert.equal(next, n);
  }
  for (const w of [0, 129, 1.5]) assert.throws(() => dispatches('coverage', 1, w), /workgroup size/);
});
