// Tests for SCENO-INT-38 (#618) geometry oracles. Synthetic fixtures only.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';

import * as g from './geometry-oracles.mjs';

const FIXTURES = join(import.meta.dirname, 'fixtures', 'int-38');
const fixture = (name) => JSON.parse(readFileSync(join(FIXTURES, `${name}.json`), 'utf8'));
const u = g.UNIT_ROUNDOFF;

test('the contract is versioned', () => {
  assert.deepEqual(g.ORACLE, { name: 'geometry-oracles', version: '2.0.0' });
  assert.equal(fixture('predicates').fixtures, 'sceno.intelligence.geometry-oracles.predicates/v1');
  assert.equal(fixture('segments').fixtures, 'sceno.intelligence.geometry-oracles.segments/v1');
  assert.equal(fixture('meshes').fixtures, 'sceno.intelligence.geometry-oracles.meshes/v1');
});

test('dyadic reads doubles exactly, subnormals and signs included', () => {
  assert.deepEqual(g.dyadic(0), { n: 0n, e: 0 });
  assert.deepEqual(g.dyadic(-0), { n: 0n, e: 0 });
  assert.deepEqual(g.dyadic(2), { n: 1n, e: 1 });
  assert.deepEqual(g.dyadic(-0.75), { n: -3n, e: -2 });
  assert.deepEqual(g.dyadic(5e-324), { n: 1n, e: -1074 });
  assert.deepEqual(g.dyadic(Number.MAX_VALUE), { n: (1n << 53n) - 1n, e: 971 });
  for (const x of [0.1, -1 / 3, Math.PI, 1e300, -2.5e-310, 2 ** 52 + 1]) {
    const { n, e } = g.dyadic(x);
    assert.equal(g.dyadicToNumber(n, e), x, `${x} round-trips`);
  }
  for (const bad of [NaN, Infinity, -Infinity, '1']) {
    assert.throws(() => g.dyadic(bad), { code: 'NON_FINITE' });
  }
});

test('dyadicToNumber rounds long integers to nearest, ties to even', () => {
  assert.equal(g.dyadicToNumber((1n << 53n) + 1n, 0), 2 ** 53); // tie, to even
  assert.equal(g.dyadicToNumber((1n << 53n) + 3n, 0), 2 ** 53 + 4); // tie, to even
  assert.equal(g.dyadicToNumber((1n << 200n) + (1n << 147n) + 1n, -200), 1 + 2 ** -52); // above the tie by a far sticky bit
  assert.equal(g.dyadicToNumber(-((1n << 200n) + (1n << 147n)), -200), -1); // exact tie, to even
});

test('gamma is n·u/(1 − n·u) and refuses nonsense', () => {
  assert.equal(g.gamma(0), 0);
  assert.equal(g.gamma(1), u / (1 - u));
  assert.throws(() => g.gamma(-1), { code: 'MALFORMED_INPUT' });
  assert.throws(() => g.gamma(1.5), { code: 'MALFORMED_INPUT' });
  assert.throws(() => g.gamma(2 ** 53), { code: 'MALFORMED_INPUT' });
});

test('orient2d matches every hand-derived fixture sign', () => {
  for (const c of fixture('predicates').orient2d) {
    assert.equal(g.orient2d(...c.points), c.expected, c.name);
    assert.equal(g.orient2dExact(...c.points), c.expected, `${c.name} (exact)`);
  }
});

test('the Kettner case defeats naive orient2d but not the oracle', () => {
  const pts = [[0.5, 0.5], [12, 12], [24, 24 + 2 ** -48]];
  assert.equal(pts[2][1], 24.000000000000004);
  assert.equal(g.orient2dNaive(...pts), 0);
  assert.deepEqual(g.orient2dDetail(...pts), { sign: 1, exact: true });
});

test('orient2d agrees with an analytical sign over a 128 × 128 ulp grid', () => {
  // With q = (12, 12) and r = (24, 24) the determinant is exactly 12·(py − px),
  // so the true sign is the sign of py − px, which a float comparison gives exactly.
  let naiveWrong = 0;
  let filtered = 0;
  for (let i = 0; i < 128; i++) {
    for (let j = 0; j < 128; j++) {
      const p = [0.5 + i * 2 ** -53, 0.5 + j * 2 ** -53];
      const expected = Math.sign(p[1] - p[0]);
      const { sign, exact } = g.orient2dDetail(p, [12, 12], [24, 24]);
      assert.equal(sign, expected);
      if (g.orient2dNaive(p, [12, 12], [24, 24]) !== expected) naiveWrong++;
      if (!exact) filtered++;
    }
  }
  assert.ok(naiveWrong > 1000, `naive orient2d is wrong on ${naiveWrong} of 16384 points`);
  assert.equal(filtered, 0, 'no point this close to the line is decided by the float filter');
});

test('orient2d decides easy cases in the float filter and agrees with exact', () => {
  let state = 0x2545f491;
  const rand = () => ((state = (Math.imul(state, 1664525) + 1013904223) >>> 0) / 2 ** 32) * 200 - 100;
  for (let n = 0; n < 2000; n++) {
    const a = [rand(), rand()], b = [rand(), rand()], c = [rand(), rand()];
    const detail = g.orient2dDetail(a, b, c);
    assert.equal(detail.exact, false);
    assert.equal(detail.sign, g.orient2dExact(a, b, c));
  }
});

test('orient3d matches every hand-derived fixture sign', () => {
  for (const c of fixture('predicates').orient3d) {
    assert.equal(g.orient3d(...c.points), c.expected, c.name);
    assert.equal(g.orient3dExact(...c.points), c.expected, `${c.name} (exact)`);
  }
});

test('orient3d agrees with an analytical sign over a 64 × 64 ulp grid near z = x + y', () => {
  // det[b − a, c − a, d − a] = 144·(dz − dx − dy). With dy = 0.5 and dz in [1, 2),
  // dz − 0.5 is exact (Sterbenz), so the true sign is a float comparison.
  const [a, b, c] = [[12, 12, 24], [24, 12, 36], [12, 24, 36]];
  let naiveWrong = 0;
  for (let i = 0; i < 64; i++) {
    for (let j = 0; j < 64; j++) {
      const d = [0.5 + i * 2 ** -53, 0.5, 1 + j * 2 ** -52];
      const expected = Math.sign(d[2] - 0.5 - d[0]);
      assert.equal(g.orient3d(a, b, c, d), expected);
      if (g.orient3dNaive(a, b, c, d) !== expected) naiveWrong++;
    }
  }
  assert.ok(naiveWrong > 0, `naive orient3d is wrong on ${naiveWrong} of 4096 points`);
});

test('orient3d filter and exact path agree on random input, and the sign flips with order', () => {
  let state = 7;
  const rand = () => ((state = (Math.imul(state, 1103515245) + 12345) >>> 0) / 2 ** 32) * 20 - 10;
  for (let n = 0; n < 1000; n++) {
    const [a, b, c, d] = [0, 1, 2, 3].map(() => [rand(), rand(), rand()]);
    const s = g.orient3dDetail(a, b, c, d);
    assert.equal(s.sign, g.orient3dExact(a, b, c, d));
    assert.equal(g.orient3d(b, a, c, d), -s.sign);
  }
});

test('predicates refuse non-finite and malformed points', () => {
  assert.throws(() => g.orient2d([0, 0], [1, NaN], [0, 1]), { code: 'NON_FINITE' });
  assert.throws(() => g.orient2d([0, 0], [1, 0]), { code: 'MALFORMED_INPUT' });
  assert.throws(() => g.orient3d([0, 0, 0], [1, 0, 0], [0, 1, 0], [0, 0, Infinity]), { code: 'NON_FINITE' });
  assert.throws(() => g.orient3d([0, 0, 0], [1, 0, 0], [0, 1, 0], [0, 0]), { code: 'MALFORMED_INPUT' });
});

test('segment intersections match every hand-derived fixture', () => {
  for (const c of fixture('segments').cases) {
    const r = g.segmentIntersection2d(...c.p, ...c.q);
    assert.equal(r.kind, c.kind, c.name);
    assert.deepEqual(r.points, c.points, c.name);
    // Symmetric in the two segments and in each segment's direction.
    assert.equal(g.segmentIntersection2d(...c.q, ...c.p).kind, c.kind, `${c.name} swapped`);
    assert.equal(g.segmentIntersection2d(c.p[1], c.p[0], c.q[1], c.q[0]).kind, c.kind, `${c.name} reversed`);
  }
});

test('a proper crossing point retains its compatibility flag and reports exact rounding', () => {
  const r = g.segmentIntersection2d([0, 0], [3, 1], [0, 1], [3, 0]);
  assert.equal(r.kind, 'proper');
  assert.equal(r.pointExact, false);
  assert.ok(Math.abs(r.points[0][0] - 1.5) <= 4 * u * 3 && Math.abs(r.points[0][1] - 0.5) <= 4 * u * 3);
});

test('proper crossings carry rounding bounds even when products underflow or overflow', () => {
  for (const magnitude of [Number.MIN_VALUE, 1, Number.MAX_VALUE]) {
    const result = g.segmentIntersection2d([-magnitude, 0], [magnitude, 0], [0, -magnitude], [0, magnitude]);
    assert.equal(result.kind, 'proper');
    assert.deepEqual(result.points, [[0, 0]]);
    assert.deepEqual(result.pointErrorBound, [0, 0]);
  }
  const result = g.segmentIntersection2d([0, 0], [1, 1], [0, 1], [1, -1]);
  assert.deepEqual(result.points, [[1 / 3, 1 / 3]]);
  assert.deepEqual(result.pointErrorBound, [2 ** -55, 2 ** -55]);
  const tiny = g.segmentIntersection2d([0, 0], [Number.MIN_VALUE, Number.MIN_VALUE], [0, Number.MIN_VALUE], [Number.MIN_VALUE, 0]);
  assert.deepEqual(tiny.points, [[0, 0]]);
  assert.deepEqual(tiny.pointErrorBound, [Number.MIN_VALUE, Number.MIN_VALUE]);
});

test('box overlap is exact and classified', () => {
  const a = { min: [0, 0, 0], max: [2, 2, 2] };
  assert.deepEqual(g.aabbIntersection(a, { min: [1, 1, 1], max: [3, 3, 3] }).box, { min: [1, 1, 1], max: [2, 2, 2] });
  assert.equal(g.aabbIntersection(a, { min: [1, 1, 1], max: [3, 3, 3] }).volume, 1);
  assert.equal(g.aabbIntersection(a, { min: [2, 0, 0], max: [3, 1, 1] }).kind, 'touch');
  assert.equal(g.aabbIntersection(a, { min: [2.000000000000001, 0, 0], max: [3, 1, 1] }).kind, 'disjoint');
  const r = g.aabbIntersection(a, { min: [0.1, 0.2, 0.3], max: [1.1, 1.2, 1.3] });
  assert.equal(r.kind, 'overlap');
  assert.ok(Math.abs(r.volume - 1) <= r.volumeBound + u, `${r.volume} within ${r.volumeBound}`);
  assert.throws(() => g.aabbIntersection({ min: [1, 0, 0], max: [0, 1, 1] }, a), { code: 'MALFORMED_INPUT' });
});

test('overlap and mesh volumes have valid bounds across extreme intermediate ranges', () => {
  const origin = [0, 0, 0];
  const cases = [
    { max: [2 ** 600, 2 ** 600, 2 ** -600], expected: 2 ** 600, bound: 0 },
    { max: [2 ** -359, 2 ** -359, 2 ** -359], expected: 0, bound: Number.MIN_VALUE },
  ];
  for (const { max, expected, bound } of cases) {
    const box = { min: origin, max };
    const intersection = g.aabbIntersection(box, box);
    assert.equal(intersection.kind, 'overlap');
    assert.equal(intersection.volume, expected);
    assert.equal(intersection.volumeBound, bound);
    assert.deepEqual(g.meshVolume(g.boxMesh(origin, max)), { volume: expected, bound });
  }
  const beyondRange = { min: origin, max: [2 ** 450, 2 ** 450, 2 ** 450] };
  assert.throws(() => g.aabbIntersection(beyondRange, beyondRange), { code: 'NON_FINITE' });
  assert.throws(() => g.meshVolume(g.boxMesh(origin, beyondRange.max)), { code: 'NON_FINITE' });
});

test('quarter turns are exact integer matrices in the product convention', () => {
  assert.deepEqual(g.quarterTurnMatrix([0, 0, 0]), [[1, 0, 0], [0, 1, 0], [0, 0, 1]]);
  assert.deepEqual(g.quarterTurnMatrix([0, 0, 90]), [[0, -1, 0], [1, 0, 0], [0, 0, 1]]);
  // X first, then Y: x̂ → x̂ (about X) → −ẑ (about Y by 90).
  assert.deepEqual(g.matrixApply(g.quarterTurnMatrix([90, 90, 0]), [1, 0, 0]), [0, 0, -1]);
  assert.deepEqual(g.quarterTurnMatrix([-90, 450, 0]), g.quarterTurnMatrix([270, 90, 0]));
  assert.equal(g.quarterTurnMatrix([45, 0, 0]), null);
  // Every one of the 64 quarter-turn triples is orthonormal with determinant 1.
  for (const rx of [0, 90, 180, 270]) for (const ry of [0, 90, 180, 270]) for (const rz of [0, 90, 180, 270]) {
    const m = g.quarterTurnMatrix([rx, ry, rz]);
    const t = [0, 1, 2].map((i) => [0, 1, 2].map((j) => m[j][i]));
    assert.deepEqual(g.matrixMultiply(m, t), [[1, 0, 0], [0, 1, 0], [0, 0, 1]]);
  }
});

test('applyRotation stays within its bound of the exact quarter-turn result', () => {
  const vectors = [[1, 0, 0], [0, 1, 0], [0, 0, 1], [3, -4, 12], [1e6, 2e-3, -7.5]];
  for (const rx of [0, 90, 180, 270, -90]) for (const ry of [0, 90, 180, 270]) for (const rz of [0, 90, 180, 270, 360]) {
    const r = [rx, ry, rz];
    const m = g.quarterTurnMatrix(r);
    for (const v of vectors) {
      const exact = g.matrixApply(m, v); // integer matrix: exact
      const got = g.applyRotation(r, v);
      const err = Math.hypot(got[0] - exact[0], got[1] - exact[1], got[2] - exact[2]);
      const bound = g.rotationErrorBound(r, v);
      assert.ok(err <= bound, `${r} ${v}: error ${err} > bound ${bound}`);
    }
  }
});

test('applyRotation stays within its bound of closed-form 30, 45 and 60 degree results', () => {
  // Expected values from correctly rounded sqrt; each component is within u·|x| of the exact value.
  const s3 = Math.sqrt(3) / 2;
  const s2 = Math.SQRT1_2;
  const cases = [
    { r: [0, 0, 30], v: [1, 0, 0], exact: [s3, 0.5, 0] },
    { r: [0, 0, 60], v: [2, 0, 0], exact: [1, 2 * s3, 0] },
    { r: [45, 0, 0], v: [0, 1, 0], exact: [0, s2, s2] },
    { r: [0, -45, 0], v: [4, 0, 4], exact: [0, 0, 8 * s2] },
    { r: [30, 0, 0], v: [0, 0, 1], exact: [0, -0.5, s3] },
  ];
  for (const { r, v, exact } of cases) {
    const got = g.applyRotation(r, v);
    const err = Math.hypot(...got.map((x, i) => x - exact[i]));
    const slack = u * Math.hypot(...exact);
    assert.ok(err <= g.rotationErrorBound(r, v) + slack, `${r}: ${err}`);
  }
});

test('rotationMatrix agrees with applyRotation and preserves length within the bound', () => {
  let state = 99;
  const rand = (k) => ((state = (Math.imul(state, 1664525) + 1013904223) >>> 0) / 2 ** 32) * 2 * k - k;
  for (let n = 0; n < 500; n++) {
    const r = [rand(360), rand(360), rand(360)];
    const v = [rand(50), rand(50), rand(50)];
    const bound = g.rotationErrorBound(r, v);
    const a = g.applyRotation(r, v);
    const b = g.matrixApply(g.rotationMatrix(r), v);
    assert.ok(Math.hypot(...a.map((x, i) => x - b[i])) <= 4 * bound, 'two evaluation orders agree');
    assert.ok(Math.abs(Math.hypot(...a) - Math.hypot(...v)) <= bound + 4 * u * Math.hypot(...v), 'length kept');
  }
});

test('the rotation bound is conservative but not vacuous', () => {
  // Analytically, for |angles| ≤ 360 degrees: 3 · 2 · (η + gamma(2)(1 + η)) · 1.01 with η ≤ (6π + 2)u, under 140u.
  let worst = 0;
  let state = 5;
  const rand = (k) => ((state = (Math.imul(state, 1664525) + 1013904223) >>> 0) / 2 ** 32) * 2 * k - k;
  for (let n = 0; n < 500; n++) {
    const r = [rand(360), rand(360), rand(360)];
    const v = [rand(10), rand(10), rand(10)];
    worst = Math.max(worst, g.rotationErrorBound(r, v) / (u * Math.hypot(...v)));
  }
  assert.ok(worst < 140, `bound reaches ${worst} u·‖v‖`);
  assert.equal(g.rotationErrorBound([0, 0, 0], [1, 2, 3]) / (u * Math.hypot(1, 2, 3)) < 13, true);
});

test('the Y-up to Z-up change is the exact +90 degree turn about X and keeps handedness', () => {
  assert.deepEqual(g.Y_UP_TO_Z_UP, g.quarterTurnMatrix([90, 0, 0]));
  assert.deepEqual(g.Z_UP_TO_Y_UP, g.quarterTurnMatrix([-90, 0, 0]));
  assert.deepEqual(g.matrixMultiply(g.Y_UP_TO_Z_UP, g.Z_UP_TO_Y_UP), [[1, 0, 0], [0, 1, 0], [0, 0, 1]]);
  const [[a, b, c], [d, e, f], [h, i, j]] = g.Y_UP_TO_Z_UP;
  assert.equal(a * (e * j - f * i) - b * (d * j - f * h) + c * (d * i - e * h), 1, 'proper rotation, not a mirror');
  // Scene up (+Y) is exchange up (+Z); scene forward (−Z) is exchange +Y.
  assert.deepEqual(g.yUpToZUp([0, 1, 0]), [0, 0, 1]);
  assert.deepEqual(g.yUpToZUp([0, 0, -1]), [0, 1, 0]);
  for (const v of [[0.1, -2.5e-310, 7e300], [-0, 0, -0], [3, 4, 5]]) {
    assert.deepEqual(g.zUpToYUp(g.yUpToZUp(v)), v.map((x) => x + 0), 'round trip is exact');
    assert.deepEqual(g.yUpToZUp(v), g.matrixApply(g.Y_UP_TO_Z_UP, v).map((x) => x + 0));
  }
});

test('orientations cross the axis change by conjugation, not Euler renaming', () => {
  // Scene turn about +Y is a turn about +Z; scene turn about +Z is a turn about −Y.
  assert.deepEqual(g.conjugateYUpToZUp(g.quarterTurnMatrix([0, 90, 0])), g.quarterTurnMatrix([0, 0, 90]));
  assert.deepEqual(g.conjugateYUpToZUp(g.quarterTurnMatrix([0, 0, 90])), g.quarterTurnMatrix([0, -90, 0]));
  assert.notDeepEqual(g.conjugateYUpToZUp(g.quarterTurnMatrix([0, 0, 90])), g.quarterTurnMatrix([0, 90, 0]), 'renaming Z to Y gets the sign wrong');
  // Exact for float matrices: C R Cᵀ applied to C v equals C (R v) bit for bit.
  const r = g.rotationMatrix([17, -33.5, 101]);
  const v = [0.3, -1.7, 2.25];
  const conj = g.conjugateYUpToZUp(r);
  assert.deepEqual(g.matrixMultiply(g.matrixMultiply(g.Y_UP_TO_Z_UP, r), g.Z_UP_TO_Y_UP).map((row) => row.map((x) => x + 0)), conj);
  assert.deepEqual(g.matrixApply(conj, g.yUpToZUp(v)), g.yUpToZUp(g.matrixApply(r, v)));
  assert.throws(() => g.conjugateYUpToZUp([[1, 0, 0], [0, 1, 0]]), { code: 'MALFORMED_INPUT' });
});

test('metres to Z-up millimetres rounds once per component, inside its bound', () => {
  const { point, bound } = g.sceneMetresToZUpMillimetres([0.1, 2.5, -0.003]);
  // Exact values: the doubles 0.1, −0.003 → Z-up (0.1, 0.003, 2.5) times 1000, in BigInt.
  const exact = [0.1, 0.003, 2.5].map((x) => {
    const { n, e } = g.dyadic(x);
    return g.dyadicToNumber(n * 1000n, e); // one rounding of the exact product: within u of it
  });
  const err = Math.hypot(...point.map((x, i) => x - exact[i]));
  assert.ok(err <= bound, `${err} within ${bound}`);
  assert.deepEqual(point, [100, 3, 2500]);
});

test('placePoint adds translation inside its bound', () => {
  const { point, bound } = g.placePoint([0, 0, 90], [10, -2, 0.5], [1, 2, 3]);
  const exact = [8, -1, 3.5]; // Rz(90)·(1,2,3) = (−2, 1, 3), plus t
  assert.ok(Math.hypot(...point.map((x, i) => x - exact[i])) <= bound);
  assert.throws(() => g.placePoint([0, 0, 0], [0, 0], [1, 2, 3]), { code: 'MALFORMED_INPUT' });
});

test('mesh topology matches every hand-derived positive and negative fixture', () => {
  for (const c of fixture('meshes').cases) {
    const t = g.meshTopology(c.mesh);
    for (const [key, value] of Object.entries(c.expected)) {
      if (key === 'volume6') continue;
      assert.equal(t[key], value, `${c.name}: ${key}`);
    }
    assert.equal(t.watertight, c.valid, `${c.name}: watertight`);
    if ('volume6' in c.expected) {
      const { n, e } = g.exactSignedVolume6(c.mesh);
      assert.equal(g.dyadicToNumber(n, e), c.expected.volume6, `${c.name}: exact volume`);
      const { volume, bound } = g.meshVolume(c.mesh);
      assert.ok(Math.abs(volume - c.expected.volume6 / 6) <= bound, `${c.name}: float volume`);
    }
  }
});

test('a repeated triangle is never watertight, in any order of its corners (Scenographist/model#61)', () => {
  const vertices = [[0, 0, 0], [1, 0, 0], [0, 1, 0]];
  const orders = [[0, 1, 2], [1, 2, 0], [2, 0, 1], [2, 1, 0], [1, 0, 2], [0, 2, 1]];
  for (const first of orders) {
    for (const second of orders) {
      const mesh = { vertices, triangles: [first, second] };
      const before = JSON.stringify(mesh);
      const t = g.meshTopology(mesh);
      assert.deepEqual([t.duplicateFaces, t.watertight, t.genus], [1, false, null], `${first} then ${second}`);
      assert.equal(JSON.stringify(mesh), before, 'the input is not changed');
    }
  }
  // Frozen input would throw if the check sorted in place.
  assert.equal(g.meshTopology({ vertices, triangles: [Object.freeze([2, 1, 0]), Object.freeze([0, 1, 2])] }).duplicateFaces, 1);
});

test('doubled meshes count one repeat per face, without comparing pairs', () => {
  for (const mesh of [g.boxMesh([0, 0, 0], [1, 1, 1]), g.prismMesh(24, 1, 2), g.torusMesh(120, 90, 3, 1)]) {
    const faces = mesh.triangles.length;
    assert.equal(g.meshTopology(mesh).duplicateFaces, 0);
    const twice = { vertices: mesh.vertices, triangles: [...mesh.triangles, ...mesh.triangles.map(([i, j, k]) => [k, j, i])] };
    const t = g.meshTopology(twice);
    assert.deepEqual([t.faces, t.duplicateFaces, t.watertight, t.genus], [2 * faces, faces, false, null]);
  }
});

test('coincident faces on separate vertices are outside the contract', () => {
  // Two boxes in the same place, unwelded: no index is repeated, so this is two closed shells.
  const box = g.boxMesh([0, 0, 0], [1, 1, 1]);
  const t = g.meshTopology({ vertices: [...box.vertices, ...box.vertices], triangles: [...box.triangles, ...box.triangles.map((f) => f.map((i) => i + 8))] });
  assert.deepEqual([t.duplicateFaces, t.components, t.watertight], [0, 2, true]);
});

test('malformed meshes are refused with a stable code', () => {
  for (const c of fixture('meshes').malformed) {
    assert.throws(() => g.meshTopology(c.mesh), { code: c.code }, c.name);
    assert.throws(() => g.meshVolume(c.mesh), { code: c.code }, c.name);
  }
  assert.throws(() => g.meshTopology({ vertices: [[0, 0, NaN]], triangles: [] }), { code: 'NON_FINITE' });
});

test('generated meshes have the analytical Euler characteristic and genus', () => {
  const prism = g.meshTopology(g.prismMesh(24, 1.5, 2));
  assert.equal(prism.watertight, true);
  assert.equal(prism.eulerCharacteristic, 2);
  assert.equal(prism.genus, 0);
  const torus = g.meshTopology(g.torusMesh(16, 9, 3, 1));
  assert.equal(torus.watertight, true);
  assert.equal(torus.eulerCharacteristic, 0);
  assert.equal(torus.genus, 1);
  const two = g.boxMesh([0, 0, 0], [1, 1, 1]);
  const shifted = g.boxMesh([5, 0, 0], [6, 1, 1]);
  const both = { vertices: [...two.vertices, ...shifted.vertices], triangles: [...two.triangles, ...shifted.triangles.map((t) => t.map((i) => i + 8))] };
  const t2 = g.meshTopology(both);
  assert.equal(t2.components, 2);
  assert.equal(t2.eulerCharacteristic, 4);
  assert.equal(t2.genus, 0);
});

test('float mesh volume stays within its bound of the exact volume', () => {
  let state = 3;
  const rand = () => ((state = (Math.imul(state, 1664525) + 1013904223) >>> 0) / 2 ** 32) * 0.4 - 0.2;
  const jitter = g.boxMesh([0, 0, 0], [1, 1, 1]);
  jitter.vertices = jitter.vertices.map((v) => v.map((x) => x + rand()));
  const centred = [g.prismMesh(64, 0.3, 1.7), g.torusMesh(24, 12, 1000.25, 0.125), jitter];
  for (const mesh of centred) {
    const { n, e } = g.exactSignedVolume6(mesh);
    const exact = g.dyadicToNumber(n, e) / 6; // within 2u relative of the exact volume
    const { volume, bound } = g.meshVolume(mesh);
    assert.ok(Math.abs(volume - exact) <= bound + 2 * u * Math.abs(exact), `error ${Math.abs(volume - exact)} > bound ${bound}`);
    assert.ok(bound < 1e-6 * Math.abs(exact), `bound ${bound} is useful for a mesh near the origin`);
  }
});

test('the volume bound flags cancellation far from the origin, where the exact volume still holds', () => {
  // A 0.6 × 0.7 × 0.3 box a million units out: the float sum cancels catastrophically.
  const far = g.boxMesh([1e6 + 0.1, -1e6 + 0.2, 3e5], [1e6 + 0.7, -1e6 + 0.9, 3e5 + 0.3]);
  const { n, e } = g.exactSignedVolume6(far);
  const exact = g.dyadicToNumber(n, e) / 6;
  const expected = (1e6 + 0.7 - (1e6 + 0.1)) * (-1e6 + 0.9 - (-1e6 + 0.2)) * (3e5 + 0.3 - 3e5); // exact differences (Sterbenz)
  assert.ok(Math.abs(exact - expected) <= 4 * u * expected);
  const { volume, bound } = g.meshVolume(far);
  assert.ok(Math.abs(volume - exact) <= bound, 'the bound still holds');
  assert.ok(bound > Math.abs(exact), 'and says the float volume cannot be trusted');
});

test('a regular prism mesh encloses the analytical regular-prism volume', () => {
  for (const n of [3, 4, 6, 32, 256]) {
    const mesh = g.prismMesh(n, 0.75, 2.5);
    const { volume, bound } = g.meshVolume(mesh);
    const expected = g.analytic.regularPrism(n, 0.75, 2.5).volume;
    // The mesh's corners are themselves rounded cos/sin values: allow their
    // effect too (each corner within 2u·r, area changes by at most n·2·2u·r²).
    const vertexSlack = 4 * n * 2 * u * 0.75 * 0.75 * 2.5;
    assert.ok(Math.abs(volume - expected.value) <= bound + expected.bound + vertexSlack, `n = ${n}`);
  }
  // And it converges to the cylinder from below, by the chordal deviation.
  const cyl = g.analytic.cylinder(0.75, 2.5).volume.value;
  const p256 = g.analytic.regularPrism(256, 0.75, 2.5);
  assert.ok(p256.volume.value < cyl);
  assert.ok(cyl - p256.volume.value < 2 * Math.PI * 0.75 * p256.chordDeviation.value * 2.5);
});

test('analytical solids and their B-rep counts satisfy Euler–Poincaré', () => {
  const box = g.analytic.box(2, 3, 4);
  assert.deepEqual(box.volume, { value: 24, bound: g.gamma(2) * 24 });
  assert.equal(box.area.value, 52);
  assert.deepEqual(g.eulerPoincare(box.brep), { lhs: 2, rhs: 2, holds: true });
  const cyl = g.analytic.cylinder(1, 1);
  assert.ok(Math.abs(cyl.volume.value - Math.PI) <= cyl.volume.bound + u * Math.PI);
  assert.equal(g.eulerPoincare(cyl.brep).holds, true);
  const sphere = g.analytic.sphere(3);
  assert.ok(Math.abs(sphere.volume.value - 36 * Math.PI) <= sphere.volume.bound + u * 36 * Math.PI);
  // Negative controls: a box reported with a missing face, and a torus counted as genus 0.
  assert.equal(g.eulerPoincare({ ...box.brep, faces: 5, loops: 5 }).holds, false);
  // OpenCascade's torus: one face, two seam edges, one vertex.
  assert.deepEqual(g.eulerPoincare({ vertices: 1, edges: 2, faces: 1, loops: 1, shells: 1, genus: 1 }), { lhs: 0, rhs: 0, holds: true });
  assert.equal(g.eulerPoincare({ vertices: 1, edges: 2, faces: 1, loops: 1, shells: 1 }).holds, false);
  // A face with an inner loop (a box with a through-hole counted by face loops).
  assert.equal(g.eulerPoincare({ vertices: 16, edges: 24, faces: 10, loops: 12, shells: 1, genus: 1 }).holds, true);
  assert.throws(() => g.eulerPoincare({ vertices: 1, edges: 0, faces: 2, loops: 1, shells: 1 }), { code: 'MALFORMED_INPUT' });
  assert.throws(() => g.analytic.box(0, 1, 1), { code: 'MALFORMED_INPUT' });
  assert.throws(() => g.analytic.regularPrism(2, 1, 1), { code: 'MALFORMED_INPUT' });
});

test('exact collinearity tells a degenerate triangle from one an ulp away', () => {
  assert.equal(g.exactlyCollinear3([0, 0, 0], [1, 1, 1], [2, 2, 2]), true);
  assert.equal(g.exactlyCollinear3([0, 0, 0], [1, 1, 1], [2, 2, 2 + 2 ** -51]), false);
  assert.equal(g.exactlyCollinear3([0.1, 0.2, 0.3], [0.1, 0.2, 0.3], [5, 6, 7]), true);
});
