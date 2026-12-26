// SCENO-INT-38 (#618): geometry oracles with analytical expected values and
// numerical error bounds.
//
// A dependency-free library (node built-ins only) that other checks can use
// as an independent source of expected values: the CAD, export and spatial
// receipt builders (#589, #590, #591) and any future test. It writes no
// receipts of its own and adds no receipt domain.
//
// What it gives, and how far each answer can be trusted:
//
// - Exact predicates. orient2d, orient3d and the exact signed mesh volume
//   read every double as the dyadic rational it is and compute in BigInt,
//   so their signs and values are exact for every finite input. orient2d and
//   orient3d first try the float result with Shewchuk's stage-A error bound
//   and fall back to exact arithmetic only when that bound cannot decide.
// - Intersections. Segment/segment classification in the plane (proper,
//   touch, overlap, disjoint) is decided by the exact predicates. The
//   crossing point of a proper intersection is rounded from an exact ratio
//   and carries absolute per-coordinate error bounds. Axis-aligned box overlap is exact (min/max), and its
//   volume carries a bound.
// - Transforms. The rotation convention of shared/lens/geometry.ts (degrees,
//   X first, then Y, then Z), the exact integer matrix for quarter turns, a
//   bound on the Euclidean error of the float rotation of a vector, and the
//   exact Y-up metres to Z-up exchange axis change with orientation
//   conjugation (shared/export/mvr-transform.ts).
// - Mesh topology. Edge and vertex manifoldness, boundary edges, orientation
//   consistency, degenerate faces (exactly collinear corners), repeated
//   faces, connected components, Euler characteristic and genus of indexed
//   triangle meshes.
// - Volume. The float divergence-theorem volume of a mesh with an error
//   bound, the exact volume, and analytical volumes and areas of boxes,
//   cylinders, spheres and inscribed regular prisms with their own bounds.
// - B-rep. The Euler–Poincaré relation V − E + F − (L − F) = 2(S − G) over
//   topology counts as a CAD reader reports them.
//
// Bounds use the unit roundoff u = 2^-53 of round-to-nearest doubles and the
// usual gamma(n) = n·u / (1 − n·u). They are upper bounds on rounding error
// for the operation order written here; they say nothing about the error of
// whatever produced the inputs (a tessellator, a CAD kernel, a scanner).
//
// Refusals throw GeometryOracleError with a stable code: NON_FINITE,
// MALFORMED_MESH, MALFORMED_INPUT.

export const ORACLE = Object.freeze({ name: 'geometry-oracles', version: '2.0.0' });

/** Unit roundoff of IEEE 754 binary64 with round to nearest. */
export const UNIT_ROUNDOFF = 2 ** -53;

export class GeometryOracleError extends Error {
  /** @param {string} code @param {string} message */
  constructor(code, message) {
    super(`${code}: ${message}`);
    this.name = 'GeometryOracleError';
    this.code = code;
  }
}

const u = UNIT_ROUNDOFF;

/** gamma(n) = n·u / (1 − n·u): bound on the relative error of n roundings. */
export function gamma(n) {
  if (!Number.isInteger(n) || n < 0 || n * u >= 1) throw new GeometryOracleError('MALFORMED_INPUT', `gamma(${n}) is undefined`);
  return (n * u) / (1 - n * u);
}

function finite(x, what) {
  if (typeof x !== 'number' || !Number.isFinite(x)) throw new GeometryOracleError('NON_FINITE', `${what} is not a finite number`);
  return x;
}

function point(p, dims, what) {
  if (!Array.isArray(p) || p.length !== dims) throw new GeometryOracleError('MALFORMED_INPUT', `${what} is not a ${dims}-component point`);
  p.forEach((x, i) => finite(x, `${what}[${i}]`));
  return p;
}

const sign = (x) => (x > 0 ? 1 : x < 0 ? -1 : 0);
const bigSign = (x) => (x > 0n ? 1 : x < 0n ? -1 : 0);

// --- exact arithmetic over doubles -------------------------------------------------

const view = new DataView(new ArrayBuffer(8));

/**
 * The exact value of a finite double as n · 2^e with n a BigInt.
 * @param {number} x
 * @returns {{n: bigint, e: number}}
 */
export function dyadic(x) {
  finite(x, 'value');
  if (x === 0) return { n: 0n, e: 0 };
  view.setFloat64(0, x);
  const hi = view.getUint32(0);
  const lo = view.getUint32(4);
  const biased = (hi >>> 20) & 0x7ff;
  let mantissa = (BigInt(hi & 0xfffff) << 32n) | BigInt(lo);
  let e;
  if (biased === 0) e = -1074;
  else {
    mantissa |= 1n << 52n;
    e = biased - 1075;
  }
  // Strip trailing zero bits so integers stay small (2 is 1 · 2^1, not 2^52 · 2^-51).
  while ((mantissa & 0xffffn) === 0n) (mantissa >>= 16n), (e += 16);
  while ((mantissa & 1n) === 0n) (mantissa >>= 1n), e++;
  return { n: hi >>> 31 ? -mantissa : mantissa, e };
}

/**
 * Scale doubles to integers on one common power of two: xs[i] = ints[i] · 2^exponent exactly.
 * @param {number[]} xs
 */
export function commonScale(xs) {
  const ds = xs.map(dyadic);
  const exponent = ds.reduce((m, d) => (d.n !== 0n && d.e < m ? d.e : m), Infinity);
  const base = exponent === Infinity ? 0 : exponent;
  return { ints: ds.map((d) => (d.n === 0n ? 0n : d.n << BigInt(d.e - base))), exponent: base };
}

/** Convert n · 2^e to the nearest double (ties to even; no overflow handling past ±Infinity). */
export function dyadicToNumber(n, e) {
  if (n === 0n) return 0;
  const negative = n < 0n;
  let m = negative ? -n : n;
  let k = e;
  const bits = m.toString(2).length;
  if (bits > 64) {
    // Keep 63 significant bits and fold every dropped bit into a sticky bit:
    // rounding that to 53 bits gives the same result as rounding m itself.
    const drop = bits - 63;
    const sticky = m & ((1n << BigInt(drop)) - 1n) ? 1n : 0n;
    m = (m >> BigInt(drop)) | sticky;
    k += drop;
  }
  let x = Number(m); // exact when m < 2^53; otherwise rounds once, to nearest
  while (k > 0) {
    const step = Math.min(k, 1000);
    x *= 2 ** step;
    k -= step;
  }
  while (k < 0) {
    const step = Math.max(k, -1000);
    x *= 2 ** step;
    k -= step;
  }
  return negative ? -x : x;
}

// --- robust predicates ---------------------------------------------------------------

const CCW_BOUND_A = (3 + 16 * u) * u; // Shewchuk, ccwerrboundA
const O3D_BOUND_A = (7 + 56 * u) * u; // Shewchuk, o3derrboundA

/** The float orientation determinant with no protection, for comparisons only. */
export function orient2dNaive(a, b, c) {
  return sign((a[0] - c[0]) * (b[1] - c[1]) - (a[1] - c[1]) * (b[0] - c[0]));
}

/** Exact sign of det[b − a, c − a] in the plane: 1 counterclockwise, −1 clockwise, 0 collinear. */
export function orient2dExact(a, b, c) {
  point(a, 2, 'a');
  point(b, 2, 'b');
  point(c, 2, 'c');
  const [ax, ay, bx, by, cx, cy] = commonScale([...a, ...b, ...c]).ints;
  return bigSign((bx - ax) * (cy - ay) - (by - ay) * (cx - ax));
}

/** orient2d with the stage-A float filter; `exact` says whether BigInt arithmetic decided. */
export function orient2dDetail(a, b, c) {
  point(a, 2, 'a');
  point(b, 2, 'b');
  point(c, 2, 'c');
  const detLeft = (a[0] - c[0]) * (b[1] - c[1]);
  const detRight = (a[1] - c[1]) * (b[0] - c[0]);
  const det = detLeft - detRight;
  const bound = CCW_BOUND_A * (Math.abs(detLeft) + Math.abs(detRight));
  if (Number.isFinite(det) && Number.isFinite(bound) && Math.abs(det) > bound) return { sign: sign(det), exact: false };
  return { sign: orient2dExact(a, b, c), exact: true };
}

/** Exact orientation of three points in the plane: 1 counterclockwise, −1 clockwise, 0 collinear. */
export const orient2d = (a, b, c) => orient2dDetail(a, b, c).sign;

/** The float 3D orientation determinant with no protection, for comparisons only. */
export function orient3dNaive(a, b, c, d) {
  const m = [0, 1, 2].map((i) => [b[i] - a[i], c[i] - a[i], d[i] - a[i]]);
  return sign(
    m[0][0] * (m[1][1] * m[2][2] - m[1][2] * m[2][1]) -
      m[0][1] * (m[1][0] * m[2][2] - m[1][2] * m[2][0]) +
      m[0][2] * (m[1][0] * m[2][1] - m[1][1] * m[2][0]),
  );
}

/**
 * Exact sign of det[b − a, c − a, d − a]: 1 when d lies on the side of the
 * normal (b − a) × (c − a), −1 on the other side, 0 when coplanar.
 */
export function orient3dExact(a, b, c, d) {
  [a, b, c, d].forEach((p, i) => point(p, 3, 'abcd'[i]));
  const s = commonScale([...a, ...b, ...c, ...d]).ints;
  const [ax, ay, az] = s.slice(0, 3);
  const [ux, uy, uz] = [s[3] - ax, s[4] - ay, s[5] - az];
  const [vx, vy, vz] = [s[6] - ax, s[7] - ay, s[8] - az];
  const [wx, wy, wz] = [s[9] - ax, s[10] - ay, s[11] - az];
  return bigSign(wx * (uy * vz - uz * vy) + wy * (uz * vx - ux * vz) + wz * (ux * vy - uy * vx));
}

/** orient3d with Shewchuk's stage-A filter; `exact` says whether BigInt arithmetic decided. */
export function orient3dDetail(a, b, c, d) {
  [a, b, c, d].forEach((p, i) => point(p, 3, 'abcd'[i]));
  const adx = a[0] - d[0], ady = a[1] - d[1], adz = a[2] - d[2];
  const bdx = b[0] - d[0], bdy = b[1] - d[1], bdz = b[2] - d[2];
  const cdx = c[0] - d[0], cdy = c[1] - d[1], cdz = c[2] - d[2];
  const bdxcdy = bdx * cdy, cdxbdy = cdx * bdy;
  const cdxady = cdx * ady, adxcdy = adx * cdy;
  const adxbdy = adx * bdy, bdxady = bdx * ady;
  const det = adz * (bdxcdy - cdxbdy) + bdz * (cdxady - adxcdy) + cdz * (adxbdy - bdxady);
  const permanent =
    (Math.abs(bdxcdy) + Math.abs(cdxbdy)) * Math.abs(adz) +
    (Math.abs(cdxady) + Math.abs(adxcdy)) * Math.abs(bdz) +
    (Math.abs(adxbdy) + Math.abs(bdxady)) * Math.abs(cdz);
  const bound = O3D_BOUND_A * permanent;
  // Shewchuk's determinant is det[a − d, b − d, c − d] = −det[b − a, c − a, d − a].
  if (Number.isFinite(det) && Number.isFinite(bound) && Math.abs(det) > bound) return { sign: -sign(det), exact: false };
  return { sign: orient3dExact(a, b, c, d), exact: true };
}

/** Exact orientation of four points; see orient3dExact for the sign convention. */
export const orient3d = (a, b, c, d) => orient3dDetail(a, b, c, d).sign;

// --- intersections -------------------------------------------------------------------

const same2 = (p, q) => p[0] === q[0] && p[1] === q[1];

/** True when p lies on the closed segment ab (exact). */
export function onSegment2d(a, b, p) {
  if (orient2d(a, b, p) !== 0) return false;
  return (
    Math.min(a[0], b[0]) <= p[0] && p[0] <= Math.max(a[0], b[0]) && Math.min(a[1], b[1]) <= p[1] && p[1] <= Math.max(a[1], b[1])
  );
}

// Round (numerator/denominator) * 2^exponent once on the binary64 grid.
// Scaling integers first avoids any intermediate float overflow or underflow.
function roundedRatio(numerator, denominator, exponent) {
  if (numerator === 0n) return { value: 0, bound: 0 };
  const negative = (numerator < 0n) !== (denominator < 0n);
  let n = numerator < 0n ? -numerator : numerator;
  let d = denominator < 0n ? -denominator : denominator;
  let binade = n.toString(2).length - d.toString(2).length;
  if (binade >= 0 ? n < (d << BigInt(binade)) : (n << BigInt(-binade)) < d) binade--;
  const quantum = Math.max(-1074, binade + exponent - 52);
  const shift = exponent - quantum;
  if (shift >= 0) n <<= BigInt(shift);
  else d <<= BigInt(-shift);
  let mantissa = n / d;
  const remainder = n % d;
  if (2n * remainder > d || (2n * remainder === d && mantissa % 2n !== 0n)) mantissa++;
  return {
    value: dyadicToNumber(negative ? -mantissa : mantissa, quantum),
    bound: remainder === 0n ? 0 : Math.max(Number.MIN_VALUE, 2 ** (quantum - 1)),
  };
}

/**
 * Classify the intersection of closed segments p1p2 and q1q2 in the plane.
 * kind: 'proper' (cross at one interior point), 'touch' (meet at exactly one
 * point that is an endpoint of at least one segment), 'overlap' (collinear and
 * share a segment of positive length), 'disjoint'. The classification is exact.
 * `points` are exact input points for touch and overlap; for proper the point
 * is correctly rounded and includes absolute per-coordinate bounds.
 * `pointExact` remains false for proper intersections.
 */
export function segmentIntersection2d(p1, p2, q1, q2) {
  [p1, p2, q1, q2].forEach((p, i) => point(p, 2, ['p1', 'p2', 'q1', 'q2'][i]));
  const d1 = orient2d(q1, q2, p1);
  const d2 = orient2d(q1, q2, p2);
  const d3 = orient2d(p1, p2, q1);
  const d4 = orient2d(p1, p2, q2);
  if (d1 === 0 && d2 === 0 && d3 === 0 && d4 === 0) {
    const shared = [];
    for (const [a, b, p] of [
      [q1, q2, p1],
      [q1, q2, p2],
      [p1, p2, q1],
      [p1, p2, q2],
    ]) {
      if (onSegment2d(a, b, p) && !shared.some((s) => same2(s, p))) shared.push(p);
    }
    if (shared.length === 0) return { kind: 'disjoint', points: [] };
    if (shared.length === 1) return { kind: 'touch', points: [shared[0]], pointExact: true };
    shared.sort((s, t) => s[0] - t[0] || s[1] - t[1]);
    return { kind: 'overlap', points: [shared[0], shared[shared.length - 1]], pointExact: true };
  }
  if (d1 * d2 < 0 && d3 * d4 < 0) {
    const { ints: [px, py, pxx, pyy, qx, qy, qxx, qyy], exponent } = commonScale([...p1, ...p2, ...q1, ...q2]);
    const rx = pxx - px, ry = pyy - py;
    const sx = qxx - qx, sy = qyy - qy;
    const denominator = rx * sy - ry * sx;
    const numerator = (qx - px) * sy - (qy - py) * sx;
    const x = roundedRatio(px * denominator + rx * numerator, denominator, exponent);
    const y = roundedRatio(py * denominator + ry * numerator, denominator, exponent);
    return { kind: 'proper', points: [[x.value, y.value]], pointExact: false, pointErrorBound: [x.bound, y.bound] };
  }
  for (const [a, b, p] of [
    [q1, q2, p1],
    [q1, q2, p2],
    [p1, p2, q1],
    [p1, p2, q2],
  ]) {
    if (onSegment2d(a, b, p)) return { kind: 'touch', points: [p], pointExact: true };
  }
  return { kind: 'disjoint', points: [] };
}

function box3(b, what) {
  if (!b || typeof b !== 'object') throw new GeometryOracleError('MALFORMED_INPUT', `${what} is not a box`);
  point(b.min, 3, `${what}.min`);
  point(b.max, 3, `${what}.max`);
  for (let i = 0; i < 3; i++) {
    if (b.min[i] > b.max[i]) throw new GeometryOracleError('MALFORMED_INPUT', `${what}.min[${i}] is greater than ${what}.max[${i}]`);
  }
  return b;
}

/**
 * Overlap of two closed axis-aligned boxes. kind: 'overlap' (positive volume),
 * 'touch' (they share a face, edge or corner only), 'disjoint'. The overlap
 * box is exact; its float volume carries volumeBound.
 */
export function aabbIntersection(a, b) {
  box3(a, 'a');
  box3(b, 'b');
  const min = [0, 1, 2].map((i) => Math.max(a.min[i], b.min[i]));
  const max = [0, 1, 2].map((i) => Math.min(a.max[i], b.max[i]));
  if (min.some((lo, i) => lo > max[i])) return { kind: 'disjoint', box: null, volume: 0, volumeBound: 0 };
  if (min.some((lo, i) => lo === max[i])) return { kind: 'touch', box: { min, max }, volume: 0, volumeBound: 0 };
  const { ints: [lx, ly, lz, ux, uy, uz], exponent } = commonScale([...min, ...max]);
  const { value, bound } = roundedRatio((ux - lx) * (uy - ly) * (uz - lz), 1n, 3 * exponent);
  finite(value, 'overlap volume');
  return { kind: 'overlap', box: { min, max }, volume: value, volumeBound: bound };
}

// --- transforms ----------------------------------------------------------------------

function rotation3(r) {
  return point(r, 3, 'rotation');
}

/**
 * The rotation matrix for a scene rotation [rx, ry, rz] in degrees, X applied
 * first, then Y, then Z (shared/lens/geometry.ts rotate): M = Rz · Ry · Rx.
 * Rows of a float matrix; see quarterTurnMatrix for exact quarter turns.
 */
export function rotationMatrix(r) {
  rotation3(r);
  const [cx, sx, cy, sy, cz, sz] = r.flatMap((d) => [Math.cos((d * Math.PI) / 180), Math.sin((d * Math.PI) / 180)]);
  const rx = [[1, 0, 0], [0, cx, -sx], [0, sx, cx]];
  const ry = [[cy, 0, sy], [0, 1, 0], [-sy, 0, cy]];
  const rz = [[cz, -sz, 0], [sz, cz, 0], [0, 0, 1]];
  return matrixMultiply(rz, matrixMultiply(ry, rx));
}

/** 3×3 matrix product. */
export function matrixMultiply(a, b) {
  return [0, 1, 2].map((i) => [0, 1, 2].map((j) => a[i][0] * b[0][j] + a[i][1] * b[1][j] + a[i][2] * b[2][j]));
}

/** 3×3 matrix times a column vector. */
export function matrixApply(m, v) {
  return [0, 1, 2].map((i) => m[i][0] * v[0] + m[i][1] * v[1] + m[i][2] * v[2]);
}

const QUARTER = [
  [1, 0],
  [0, 1],
  [-1, 0],
  [0, -1],
]; // [cos, sin] of 0, 90, 180, 270 degrees

/**
 * The exact integer matrix of a rotation whose three angles are all whole
 * multiples of 90 degrees, or null when any angle is not.
 */
export function quarterTurnMatrix(r) {
  rotation3(r);
  if (!r.every((d) => Number.isInteger(d / 90))) return null;
  const [[cx, sx], [cy, sy], [cz, sz]] = r.map((d) => QUARTER[(((d / 90) % 4) + 4) % 4]);
  const rx = [[1, 0, 0], [0, cx, -sx], [0, sx, cx]];
  const ry = [[cy, 0, sy], [0, 1, 0], [-sy, 0, cy]];
  const rz = [[cz, -sz, 0], [sz, cz, 0], [0, 0, 1]];
  // Small integers: every product and sum below is exact.
  return matrixMultiply(rz, matrixMultiply(ry, rx)).map((row) => row.map((x) => x + 0));
}

/**
 * Rotate v by r with the same operation order as shared/lens/geometry.ts
 * rotate (three planar steps, X then Y then Z), so that its error bound
 * applies to that function's output.
 */
export function applyRotation(r, v) {
  rotation3(r);
  point(v, 3, 'v');
  let [x, y, z] = v;
  let c = Math.cos((r[0] * Math.PI) / 180);
  let s = Math.sin((r[0] * Math.PI) / 180);
  [y, z] = [y * c - z * s, y * s + z * c];
  c = Math.cos((r[1] * Math.PI) / 180);
  s = Math.sin((r[1] * Math.PI) / 180);
  [x, z] = [x * c + z * s, -x * s + z * c];
  c = Math.cos((r[2] * Math.PI) / 180);
  s = Math.sin((r[2] * Math.PI) / 180);
  [x, y] = [x * c - y * s, x * s + y * c];
  return [x, y, z];
}

/**
 * Upper bound on the absolute error of each float cosine and sine used for an
 * angle of `degrees`: the conversion d·π/180 has relative error at most 3u
 * (π itself rounded, then two roundings), so the angle is off by at most
 * 3u·|θ|; Math.cos and Math.sin add under one ulp of a value of magnitude ≤ 1.
 * A zero angle gives cos = 1 and sin = 0 exactly.
 */
export function trigErrorBound(degrees) {
  finite(degrees, 'angle');
  if (degrees === 0) return 0;
  const theta = Math.abs((degrees * Math.PI) / 180);
  return (3 * theta * (1 + 4 * u) + 2) * u;
}

/**
 * Upper bound on ‖applyRotation(r, v) − R·v‖₂, R the exact rotation. Each
 * planar step turns a pair of norm ρ ≤ ‖v‖: the trig error η adds at most
 * 2ηρ and the two roundings per component at most 2·gamma(2)·(1 + η)·ρ.
 * The factor 1.01 covers the growth of ρ and of the earlier error through
 * the later steps, both of order u.
 */
export function rotationErrorBound(r, v) {
  rotation3(r);
  point(v, 3, 'v');
  const norm = Math.hypot(v[0], v[1], v[2]);
  const perStep = r.reduce((sum, d) => {
    const eta = trigErrorBound(d);
    return sum + 2 * (eta + gamma(2) * (1 + eta));
  }, 0);
  return 1.01 * norm * perStep;
}

/**
 * Place a local point: rotate by r, then translate by t (scene objects).
 * Returns the float result and a bound on its Euclidean error.
 */
export function placePoint(r, t, v) {
  point(t, 3, 't');
  const rotated = applyRotation(r, v);
  const placed = rotated.map((x, i) => x + t[i]);
  const rotBound = rotationErrorBound(r, v);
  const norm = Math.hypot(v[0], v[1], v[2]);
  const tNorm = Math.hypot(t[0], t[1], t[2]);
  return { point: placed, bound: rotBound + 1.01 * u * (norm + rotBound + tNorm) * Math.SQRT2 };
}

// --- axis and unit conversions ------------------------------------------------------

/**
 * Scene (right-handed, Y-up, metres) to exchange (right-handed, Z-up), as
 * shared/export/mvr-transform.ts and worker/services/export/geometry.ts
 * toZUp do it: C(x, y, z) = (x, −z, y). C is the quarter turn +90° about X,
 * a proper rotation (det +1), so handedness is kept.
 */
export const Y_UP_TO_Z_UP = Object.freeze([Object.freeze([1, 0, 0]), Object.freeze([0, 0, -1]), Object.freeze([0, 1, 0])]);
/** The inverse, Cᵀ: (x, y, z) → (x, z, −y). */
export const Z_UP_TO_Y_UP = Object.freeze([Object.freeze([1, 0, 0]), Object.freeze([0, 0, 1]), Object.freeze([0, -1, 0])]);

/** Y-up to Z-up. Exact: a signed permutation only moves and negates components. */
export function yUpToZUp(v) {
  point(v, 3, 'v');
  return [v[0] + 0, -v[2] + 0, v[1] + 0];
}

/** Z-up to Y-up. Exact. */
export function zUpToYUp(v) {
  point(v, 3, 'v');
  return [v[0] + 0, v[2] + 0, -v[1] + 0];
}

/**
 * An orientation matrix carried across the axis change: C · R · Cᵀ. Exact
 * for any float R, since C and Cᵀ only move and negate entries. This is not
 * renaming Euler angles: a scene turn about +Y becomes a turn about +Z, but a
 * scene turn about +Z becomes a turn about −Y.
 */
export function conjugateYUpToZUp(m) {
  if (!Array.isArray(m) || m.length !== 3) throw new GeometryOracleError('MALFORMED_INPUT', 'm is not a 3×3 matrix');
  m.forEach((row, i) => point(row, 3, `m[${i}]`));
  const c = (i, j) => m[i][j];
  // (C R Cᵀ)[i][j] = R[p(i)][p(j)] · s(i) · s(j) with p = (0, 2, 1), s = (+, −, +).
  const p = [0, 2, 1];
  const s = [1, -1, 1];
  return [0, 1, 2].map((i) => [0, 1, 2].map((j) => s[i] * s[j] * c(p[i], p[j]) + 0));
}

/**
 * Scene metres (Y-up) to exchange millimetres (Z-up), as MVR placement does:
 * the axis change is exact; the scale by 1000 rounds once per component, so
 * the Euclidean error is at most u · ‖1000 v‖.
 */
export function sceneMetresToZUpMillimetres(v) {
  const zUp = yUpToZUp(v);
  const point = zUp.map((x) => x * 1000);
  return { point, bound: u * Math.hypot(point[0], point[1], point[2]) * (1 + u) };
}

// --- meshes --------------------------------------------------------------------------

/**
 * Check an indexed triangle mesh: {vertices: [[x,y,z]...], triangles: [[i,j,k]...]}.
 * @returns {{vertices: number[][], triangles: number[][]}}
 */
export function checkMesh(mesh) {
  if (!mesh || typeof mesh !== 'object' || !Array.isArray(mesh.vertices) || !Array.isArray(mesh.triangles)) {
    throw new GeometryOracleError('MALFORMED_MESH', 'a mesh needs vertices and triangles arrays');
  }
  mesh.vertices.forEach((v, i) => {
    if (!Array.isArray(v) || v.length !== 3) throw new GeometryOracleError('MALFORMED_MESH', `vertex ${i} is not three numbers`);
    v.forEach((x, k) => finite(x, `vertex ${i}[${k}]`));
  });
  mesh.triangles.forEach((t, i) => {
    if (!Array.isArray(t) || t.length !== 3 || !t.every((k) => Number.isInteger(k) && k >= 0 && k < mesh.vertices.length)) {
      throw new GeometryOracleError('MALFORMED_MESH', `triangle ${i} does not name three vertices`);
    }
  });
  return mesh;
}

/** True when the three corners are exactly collinear (or coincide). */
export function exactlyCollinear3(a, b, c) {
  const s = commonScale([...a, ...b, ...c]).ints;
  const ux = s[3] - s[0], uy = s[4] - s[1], uz = s[5] - s[2];
  const vx = s[6] - s[0], vy = s[7] - s[1], vz = s[8] - s[2];
  return uy * vz - uz * vy === 0n && uz * vx - ux * vz === 0n && ux * vy - uy * vx === 0n;
}

const edgeKey = (a, b) => (a < b ? `${a},${b}` : `${b},${a}`);

/**
 * Topology of an indexed triangle mesh.
 *
 * - boundaryEdges: undirected edges used by one triangle.
 * - nonManifoldEdges: undirected edges used by three or more triangles.
 * - inconsistentEdges: edges used by exactly two triangles in the same
 *   direction (neighbouring faces wound against each other).
 * - nonManifoldVertices: used vertices whose link (the opposite edges of
 *   their triangles) is not one cycle or one path.
 * - degenerateFaces: triangles with a repeated index or exactly collinear corners.
 * - duplicateFaces: triangles that name the same three indices as an earlier
 *   one, in any order. A triangle and its reversed copy pass every edge and
 *   vertex test but enclose nothing.
 * - components: groups of triangles connected through shared edges.
 * - eulerCharacteristic: V − E + F over used vertices.
 * - genus: (2·components − χ) / 2 for a watertight mesh; else null.
 * - watertight: closed, edge- and vertex-manifold, oriented, and free of
 *   degenerate and repeated faces.
 *
 * Everything is decided by index. Faces that coincide on separate vertices, and
 * faces that cross, are not found.
 */
export function meshTopology(mesh) {
  const { vertices, triangles } = checkMesh(mesh);
  const undirected = new Map(); // key -> count
  const directed = new Map(); // "a>b" -> count
  const degenerateFaces = [];
  const used = new Set();
  const seenFaces = new Set(); // sorted index triples
  let duplicateFaces = 0;
  triangles.forEach((t, f) => {
    const faceKey = [...t].sort((a, b) => a - b).join(',');
    if (seenFaces.has(faceKey)) duplicateFaces++;
    else seenFaces.add(faceKey);
    const [i, j, k] = t;
    t.forEach((x) => used.add(x));
    if (i === j || j === k || k === i || exactlyCollinear3(vertices[i], vertices[j], vertices[k])) degenerateFaces.push(f);
    for (const [a, b] of [
      [i, j],
      [j, k],
      [k, i],
    ]) {
      if (a === b) continue;
      undirected.set(edgeKey(a, b), (undirected.get(edgeKey(a, b)) ?? 0) + 1);
      directed.set(`${a}>${b}`, (directed.get(`${a}>${b}`) ?? 0) + 1);
    }
  });
  let boundaryEdges = 0;
  let nonManifoldEdges = 0;
  let inconsistentEdges = 0;
  for (const [key, count] of undirected) {
    if (count === 1) boundaryEdges++;
    else if (count > 2) nonManifoldEdges++;
    else {
      const [a, b] = key.split(',');
      if ((directed.get(`${a}>${b}`) ?? 0) !== 1 || (directed.get(`${b}>${a}`) ?? 0) !== 1) inconsistentEdges++;
    }
  }

  // Vertex links.
  const link = new Map();
  for (const t of triangles) {
    if (t[0] === t[1] || t[1] === t[2] || t[2] === t[0]) continue;
    for (let n = 0; n < 3; n++) {
      const v = t[n];
      const a = t[(n + 1) % 3];
      const b = t[(n + 2) % 3];
      if (!link.has(v)) link.set(v, new Map());
      const adj = link.get(v);
      for (const [p, q] of [
        [a, b],
        [b, a],
      ]) {
        if (!adj.has(p)) adj.set(p, []);
        adj.get(p).push(q);
      }
    }
  }
  let nonManifoldVertices = 0;
  for (const adj of link.values()) {
    let ok = [...adj.values()].every((ns) => ns.length <= 2);
    if (ok) {
      const start = adj.keys().next().value;
      const seen = new Set([start]);
      const stack = [start];
      while (stack.length) for (const n of adj.get(stack.pop())) if (!seen.has(n)) seen.add(n), stack.push(n);
      ok = seen.size === adj.size;
    }
    if (!ok) nonManifoldVertices++;
  }

  // Components through shared edges (union-find over triangles).
  const parent = triangles.map((_, i) => i);
  const find = (x) => (parent[x] === x ? x : (parent[x] = find(parent[x])));
  const firstByEdge = new Map();
  triangles.forEach((t, f) => {
    for (const [a, b] of [
      [t[0], t[1]],
      [t[1], t[2]],
      [t[2], t[0]],
    ]) {
      if (a === b) continue;
      const key = edgeKey(a, b);
      if (firstByEdge.has(key)) parent[find(f)] = find(firstByEdge.get(key));
      else firstByEdge.set(key, f);
    }
  });
  const components = new Set(triangles.map((_, f) => find(f))).size;

  const V = used.size;
  const E = undirected.size;
  const F = triangles.length;
  const eulerCharacteristic = V - E + F;
  const closed = boundaryEdges === 0;
  const manifold = nonManifoldEdges === 0 && nonManifoldVertices === 0;
  const oriented = inconsistentEdges === 0;
  const watertight = closed && manifold && oriented && degenerateFaces.length === 0 && duplicateFaces === 0 && F > 0;
  return {
    vertices: V,
    unusedVertices: vertices.length - V,
    edges: E,
    faces: F,
    boundaryEdges,
    nonManifoldEdges,
    inconsistentEdges,
    nonManifoldVertices,
    degenerateFaces: degenerateFaces.length,
    duplicateFaces,
    components,
    eulerCharacteristic,
    closed,
    manifold,
    oriented,
    genus: watertight ? (2 * components - eulerCharacteristic) / 2 : null,
    watertight,
  };
}

/**
 * Exact signed volume of a triangle mesh, times six, as n · 2^e:
 * sum over triangles of det[a, b, c]. Positive for an outward-wound closed mesh.
 */
export function exactSignedVolume6(mesh) {
  const { vertices, triangles } = checkMesh(mesh);
  const { ints, exponent } = commonScale(vertices.flat());
  let sum = 0n;
  for (const [i, j, k] of triangles) {
    const [ax, ay, az] = ints.slice(3 * i, 3 * i + 3);
    const [bx, by, bz] = ints.slice(3 * j, 3 * j + 3);
    const [cx, cy, cz] = ints.slice(3 * k, 3 * k + 3);
    sum += ax * (by * cz - bz * cy) + ay * (bz * cx - bx * cz) + az * (bx * cy - by * cx);
  }
  return { n: sum, e: 3 * exponent };
}

/**
 * Float signed volume of a triangle mesh by the divergence theorem, with a
 * bound on its rounding error. Each det[a, b, c] is computed as
 * a·(b × c) in five rounding levels, so its error is at most gamma(5)
 * times its permanent; the recursive sum over F terms adds at most
 * gamma(F) times the sum of magnitudes; the division by six adds one rounding.
 * The volume is only meaningful for a watertight mesh; see meshTopology.
 */
export function meshVolume(mesh) {
  const { vertices, triangles } = checkMesh(mesh);
  // A conservative exponent range keeps products, cancellation and the error
  // estimates away from overflow and gradual underflow. Else use the exact sum.
  const extreme = vertices.some((point) => point.some((value) =>
    value !== 0 && (Math.abs(value) < 2 ** -256 || Math.abs(value) > 2 ** 256)));
  if (extreme) {
    const { n, e } = exactSignedVolume6(mesh);
    const { value, bound } = roundedRatio(n, 6n, e);
    finite(value, 'signed mesh volume');
    return { volume: value, bound };
  }
  let sum = 0;
  let magnitudes = 0;
  let permanents = 0;
  for (const [i, j, k] of triangles) {
    const [ax, ay, az] = vertices[i];
    const [bx, by, bz] = vertices[j];
    const [cx, cy, cz] = vertices[k];
    const det = ax * (by * cz - bz * cy) + ay * (bz * cx - bx * cz) + az * (bx * cy - by * cx);
    sum += det;
    magnitudes += Math.abs(det);
    permanents +=
      Math.abs(ax) * (Math.abs(by * cz) + Math.abs(bz * cy)) +
      Math.abs(ay) * (Math.abs(bz * cx) + Math.abs(bx * cz)) +
      Math.abs(az) * (Math.abs(bx * cy) + Math.abs(by * cx));
  }
  const volume = sum / 6;
  const F = triangles.length;
  const detError = gamma(5) * permanents;
  const sumError = gamma(Math.max(F, 1)) * (magnitudes + detError);
  const bound = (1.01 * (detError + sumError)) / 6 + u * Math.abs(volume);
  return { volume, bound };
}

// --- analytical solids and B-rep -----------------------------------------------------

function positive(x, what) {
  finite(x, what);
  if (!(x > 0)) throw new GeometryOracleError('MALFORMED_INPUT', `${what} must be positive`);
  return x;
}

/**
 * Analytical expected values. Each {value, bound}: value is computed in
 * floats and bound covers its rounding error (Math.PI's own rounding and
 * one ulp for Math.sin and Math.cos included).
 */
export const analytic = Object.freeze({
  box(dx, dy, dz) {
    [dx, dy, dz].forEach((x, i) => positive(x, 'xyz'[i]));
    const volume = dx * dy * dz;
    const area = 2 * (dx * dy + dy * dz + dz * dx);
    return {
      volume: { value: volume, bound: gamma(2) * volume },
      area: { value: area, bound: gamma(4) * area },
      brep: { vertices: 8, edges: 12, faces: 6, loops: 6, shells: 1, genus: 0 },
    };
  },
  /** Cylinder of radius r and height h; B-rep counts as OpenCascade builds it (one seam edge). */
  cylinder(r, h) {
    positive(r, 'r');
    positive(h, 'h');
    const volume = Math.PI * r * r * h;
    const area = 2 * Math.PI * r * (r + h);
    return {
      volume: { value: volume, bound: gamma(4) * volume },
      area: { value: area, bound: gamma(5) * area },
      brep: { vertices: 2, edges: 3, faces: 3, loops: 3, shells: 1, genus: 0 },
    };
  },
  sphere(r) {
    positive(r, 'r');
    const volume = (4 / 3) * Math.PI * r * r * r;
    const area = 4 * Math.PI * r * r;
    return {
      volume: { value: volume, bound: gamma(6) * volume },
      area: { value: area, bound: gamma(4) * area },
    };
  },
  /**
   * Right prism over a regular n-gon inscribed in a circle of radius r: the
   * exact solid a cylinder tessellation with n segments encloses.
   * chordDeviation is the largest distance from that solid to the cylinder.
   */
  regularPrism(n, r, h) {
    if (!Number.isInteger(n) || n < 3) throw new GeometryOracleError('MALFORMED_INPUT', 'n must be an integer of at least 3');
    positive(r, 'r');
    positive(h, 'h');
    const angle = (2 * Math.PI) / n;
    const sinA = Math.sin(angle);
    // The angle has relative error ≤ gamma(2); sin is Lipschitz-1 and adds one ulp.
    const sinError = gamma(2) * angle + 2 * u;
    const base = (n / 2) * r * r * sinA;
    const volume = base * h;
    const half = Math.PI / n;
    const deviation = r * (1 - Math.cos(half));
    return {
      volume: { value: volume, bound: gamma(4) * Math.abs(volume) + ((n / 2) * r * r * h * sinError) * (1 + gamma(4)) },
      chordDeviation: { value: deviation, bound: gamma(3) * r + r * (gamma(2) * half + 2 * u) },
    };
  },
});

/**
 * Euler–Poincaré over B-rep topology counts: V − E + F − (L − F) = 2(S − G).
 * loops defaults to faces (no inner loops) and genus to 0.
 */
export function eulerPoincare({ vertices, edges, faces, loops = faces, shells, genus = 0 }) {
  for (const [k, x] of Object.entries({ vertices, edges, faces, loops, shells, genus })) {
    if (!Number.isInteger(x) || x < 0) throw new GeometryOracleError('MALFORMED_INPUT', `${k} must be a non-negative integer`);
  }
  if (loops < faces) throw new GeometryOracleError('MALFORMED_INPUT', 'every face has at least one loop');
  const lhs = vertices - edges + faces - (loops - faces);
  const rhs = 2 * (shells - genus);
  return { lhs, rhs, holds: lhs === rhs };
}

// --- mesh generators for expected-value fixtures -------------------------------------

/** Axis-aligned box mesh, outward-wound, 8 vertices and 12 triangles. */
export function boxMesh(min, max) {
  point(min, 3, 'min');
  point(max, 3, 'max');
  const [x0, y0, z0] = min;
  const [x1, y1, z1] = max;
  const vertices = [
    [x0, y0, z0], [x1, y0, z0], [x1, y1, z0], [x0, y1, z0],
    [x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1],
  ];
  const triangles = [
    [0, 2, 1], [0, 3, 2], // bottom (−z)
    [4, 5, 6], [4, 6, 7], // top (+z)
    [0, 1, 5], [0, 5, 4], // −y
    [1, 2, 6], [1, 6, 5], // +x
    [2, 3, 7], [2, 7, 6], // +y
    [3, 0, 4], [3, 4, 7], // −x
  ];
  return { vertices, triangles };
}

/** Closed, outward-wound regular n-gon prism of radius r from z = 0 to z = h. */
export function prismMesh(n, r, h) {
  if (!Number.isInteger(n) || n < 3) throw new GeometryOracleError('MALFORMED_INPUT', 'n must be an integer of at least 3');
  const vertices = [];
  for (let i = 0; i < n; i++) {
    const a = (2 * Math.PI * i) / n;
    vertices.push([r * Math.cos(a), r * Math.sin(a), 0]);
  }
  for (let i = 0; i < n; i++) vertices.push([vertices[i][0], vertices[i][1], h]);
  const triangles = [];
  for (let i = 1; i < n - 1; i++) triangles.push([0, i + 1, i]); // bottom, facing −z
  for (let i = 1; i < n - 1; i++) triangles.push([n, n + i, n + i + 1]); // top, facing +z
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    triangles.push([i, j, n + j], [i, n + j, n + i]);
  }
  return { vertices, triangles };
}

/** Closed torus mesh (genus 1) with n major and m minor segments. */
export function torusMesh(n, m, major, minor) {
  if (!Number.isInteger(n) || !Number.isInteger(m) || n < 3 || m < 3) throw new GeometryOracleError('MALFORMED_INPUT', 'n and m must be integers of at least 3');
  const vertices = [];
  for (let i = 0; i < n; i++) {
    const a = (2 * Math.PI * i) / n;
    for (let j = 0; j < m; j++) {
      const b = (2 * Math.PI * j) / m;
      const ring = major + minor * Math.cos(b);
      vertices.push([ring * Math.cos(a), ring * Math.sin(a), minor * Math.sin(b)]);
    }
  }
  const at = (i, j) => (i % n) * m + (j % m);
  const triangles = [];
  for (let i = 0; i < n; i++) {
    for (let j = 0; j < m; j++) {
      triangles.push([at(i, j), at(i + 1, j), at(i + 1, j + 1)], [at(i, j), at(i + 1, j + 1), at(i, j + 1)]);
    }
  }
  return { vertices, triangles };
}
