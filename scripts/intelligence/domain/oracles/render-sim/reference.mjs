// Independent references for the render and simulation oracles (#619).
// Imports nothing from the product: every answer here is closed-form or a
// small textbook method written from scratch, so a bug shared with the
// product's code cannot hide.

const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const unit = (a) => { const l = Math.hypot(a[0], a[1], a[2]); if (!(l > 1e-9)) throw new RangeError('degenerate direction'); return [a[0] / l, a[1] / l, a[2] / l]; };

/** Pinhole camera with world up +Y; a zero-length view or one along the up axis is refused. Returns [x px, y px down, depth] or null behind the near plane. */
export function refProject(cam, W, H, p) {
  const f = unit(sub(cam.target, cam.position));
  const r = unit(cross(f, [0, 1, 0]));
  const u = cross(r, f);
  const d = sub(p, cam.position), z = dot(d, f);
  if (z < cam.near) return null;
  const t = Math.tan((cam.verticalFovDeg * Math.PI) / 360);
  return [W / 2 + (W / 2) * (dot(d, r) / z) / (t * (W / H)), H / 2 - (H / 2) * (dot(d, u) / z) / t, z];
}

/** Where the ray through continuous pixel (px, py) meets the floor y = 0, with the same pinhole model as refProject. */
export function refFloorPoint(cam, W, H, px, py) {
  const f = unit(sub(cam.target, cam.position)), r = unit(cross(f, [0, 1, 0])), u = cross(r, f);
  const t = Math.tan((cam.verticalFovDeg * Math.PI) / 360);
  const sx = ((px - W / 2) / (W / 2)) * t * (W / H), sy = ((H / 2 - py) / (H / 2)) * t;
  const dir = [f[0] + r[0] * sx + u[0] * sy, f[1] + r[1] * sx + u[1] * sy, f[2] + r[2] * sx + u[2] * sy];
  if (dir[1] >= 0) return null;
  const k = -cam.position[1] / dir[1];
  return [cam.position[0] + k * dir[0], 0, cam.position[2] + k * dir[2]];
}

/** Radiance of a Lambert point on a horizontal floor under one point light (candela), per the declared model. */
export function refFloorRadiance({ albedo, ambient, exposure, light, point }) {
  const L = sub(light.position, point), d2 = dot(L, L), d = Math.sqrt(d2); if (!(d2 > 0)) throw new RangeError('light on the shaded point');
  const cos = L[1] / d;
  const e = cos > 0 ? (light.intensityCd * cos) / d2 / Math.PI : 0;
  return (albedo * ambient + albedo * light.color * e) * exposure;
}

/** Pixel-centre coverage count of an axis-aligned screen rectangle with inclusive edges. */
export function refRectPixels(x0, x1, y0, y1, W, H) {
  const span = (a, b, n) => { let c = 0; for (let i = 0; i < n; i++) if (i + 0.5 >= a && i + 0.5 <= b) c++; return c; };
  return span(x0, x1, W) * span(y0, y1, H);
}

/** Fraction of stratified n×n samples left of a vertical edge at sub-pixel e, when e is a stratum boundary k/n. */
export function refStratifiedFraction(e, n) {
  const k = e * n;
  if (Math.abs(k - Math.round(k)) > 1e-12) throw new RangeError('edge is not on a stratum boundary');
  return Math.round(k) / n;
}

// --- Simulation -----------------------------------------------------------------------------

/** Harmonic oscillator x'' = -w² x. */
export const oscillator = (w) => ({
  w,
  accel: (x) => -w * w * x,
  exact: (x0, v0, t) => ({ x: x0 * Math.cos(w * t) + (v0 / w) * Math.sin(w * t), v: -x0 * w * Math.sin(w * t) + v0 * Math.cos(w * t) }),
  energy: (x, v) => 0.5 * v * v + 0.5 * w * w * x * x,
});

export const INTEGRATORS = {
  'explicit-euler': (s, dt, a) => ({ x: s.x + dt * s.v, v: s.v + dt * a(s.x) }),
  'semi-implicit-euler': (s, dt, a) => { const v = s.v + dt * a(s.x); return { x: s.x + dt * v, v }; },
  rk4: (s, dt, a) => {
    const k1x = s.v, k1v = a(s.x);
    const k2x = s.v + (dt / 2) * k1v, k2v = a(s.x + (dt / 2) * k1x);
    const k3x = s.v + (dt / 2) * k2v, k3v = a(s.x + (dt / 2) * k2x);
    const k4x = s.v + dt * k3v, k4v = a(s.x + dt * k3x);
    return { x: s.x + (dt / 6) * (k1x + 2 * k2x + 2 * k3x + k4x), v: s.v + (dt / 6) * (k1v + 2 * k2v + 2 * k3v + k4v) };
  },
};
export const EXPECTED_ORDER = { 'explicit-euler': 1, 'semi-implicit-euler': 1, rk4: 4 };

export function integrate(step, accel, s0, T, n) {
  let s = s0; const dt = T / n;
  for (let i = 0; i < n; i++) s = step(s, dt, accel);
  return s;
}

/** Distance between two states in phase space, with velocity scaled by w to the units of position. */
const stateError = (s, ex, w) => Math.hypot(s.x - ex.x, (s.v - ex.v) / w);

/**
 * Observed order from the global phase-space error at n and 2n steps. Position
 * alone can be accurate by luck where its error crosses zero, so both position
 * and velocity count. Refuses errors too small or not finite to give an order.
 */
export function observedOrder(step, sys, s0, T, n) {
  const ex = sys.exact(s0.x, s0.v, T);
  const e1 = stateError(integrate(step, sys.accel, s0, T, n), ex, sys.w), e2 = stateError(integrate(step, sys.accel, s0, T, 2 * n), ex, sys.w);
  if (!(Number.isFinite(e1) && Number.isFinite(e2) && e1 > 1e-12 && e2 > 1e-12)) throw new RangeError('error is not measurable');
  return { order: Math.log2(e1 / e2), e1, e2 };
}

/** Largest |E - E0| / E0 over a run. */
export function energyDrift(step, sys, s0, dt, n) {
  const E0 = sys.energy(s0.x, s0.v); if (!(E0 > 0)) throw new RangeError('no energy to compare with');
  let s = s0, worst = 0;
  for (let i = 0; i < n; i++) { s = step(s, dt, sys.accel); worst = Math.max(worst, Math.abs(sys.energy(s.x, s.v) - E0) / E0); }
  return worst;
}

/** Time of impact of a point moving p + t·d (t in [0,1]) against an axis-aligned box in the X/Z plan (slab method).
 * The box is open: contact means entering its interior, as in the walk code. Grazing an edge or
 * corner, or stopping exactly on a face, is not a hit (null). Starting inside is a hit at 0. */
export function refPlanTimeOfImpact(p, d, box) {
  let t0 = 0, t1 = 1;
  for (const [o, v, lo, hi] of [[p.x, d.x, box.minX, box.maxX], [p.z, d.z, box.minZ, box.maxZ]]) {
    if (v === 0) { if (o <= lo || o >= hi) return null; continue; }
    let a = (lo - o) / v, b = (hi - o) / v;
    if (a > b) [a, b] = [b, a];
    t0 = Math.max(t0, a); t1 = Math.min(t1, b);
    if (t0 >= t1) return null;
  }
  return t0;
}

// --- Colour ------------------------------------------------------------------------------------

/** IEC 61966-2-1 decoding, encoded [0, 1] -> scene-linear, through exp and log. */
export const refSrgbDecode = (e) => (e <= 0.04045 ? e / 12.92 : Math.exp(2.4 * Math.log((e + 0.055) / 1.055)));

/** Solves a 3x3 system (rows of m) by Cramer's rule. */
function solve3(m, b) {
  const det = (a) => dot(a[0], cross(a[1], a[2]));
  const d = det(m);
  return [0, 1, 2].map((c) => det(m.map((row, r) => row.map((v, i) => (i === c ? b[r] : v)))) / d);
}

/**
 * CIE 1931 [x, y, Y (0 to 100)] of 8-bit sRGB, from the published chromaticities
 * of the Rec.709 primaries and D65, not from a rounded matrix. Black has no
 * chromaticity; the white point is given with Y 0.
 */
export function refXyY(rgb) {
  const white = [0.3127, 0.329];
  const xyz = ([x, y]) => [x / y, 1, (1 - x - y) / y];
  const primaries = [[0.64, 0.33], [0.3, 0.6], [0.15, 0.06]].map(xyz);
  const rows = [0, 1, 2].map((r) => primaries.map((p) => p[r]));
  const scale = solve3(rows, xyz(white));
  const lin = rgb.map((v, i) => refSrgbDecode(v / 255) * scale[i]);
  const [X, Y, Z] = rows.map((row) => dot(row, lin));
  const sum = X + Y + Z;
  return sum === 0 ? [...white, 0] : [X / sum, Y / sum, 100 * Y];
}
