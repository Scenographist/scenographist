// Independent references for the audio interoperability oracles (#620).
// Imports nothing from the product.

// --- Time: exact rationals with BigInt --------------------------------------------------------

/** floor(tick · rate / T). BigInt division truncates toward zero, so negative input is refused. */
export function refSample(tick, T, rate) {
  const t = BigInt(tick), r = BigInt(rate), d = BigInt(T);
  if (t < 0n || r <= 0n || d <= 0n) throw new RangeError('tick must be non-negative, rate and base positive');
  return (t * r) / d;
}

/** True when sample/rate <= tick/T < (sample+1)/rate, compared exactly. */
export function refBracketed(sample, tick, T, rate) {
  const s = BigInt(sample), t = BigInt(tick), TT = BigInt(T), r = BigInt(rate);
  return s * TT <= t * r && t * r < (s + 1n) * TT;
}

/** True when the tick lands exactly on a sample at this rate. */
export const refExact = (tick, T, rate) => (BigInt(tick) * BigInt(rate)) % BigInt(T) === 0n;

const gcd = (a, b) => { a = BigInt(a); b = BigInt(b); while (b) [a, b] = [b, a % b]; return a; };
/** The coarsest grid (in Hz) on which every listed rate has a sample: gcd of the rates. */
export const refCommonGridHz = (rates) => Number(rates.reduce((g, r) => gcd(g, r), BigInt(rates[0])));

// --- Coordinates ------------------------------------------------------------------------------

/** MVR millimetres, Z up -> scene metres, Y up. Inverse of (x, y, z) -> (x, -z, y) x 1000. */
export const refFromMvr = ([X, Y, Z]) => ({ x: X / 1000, y: Z / 1000, z: -Y / 1000 });
export const refToMvr = (p) => [p.x * 1000, -p.z * 1000, p.y * 1000];
/** Determinant of the axis map, written out: +1 keeps handedness, -1 mirrors left and right. */
export const AXIS_MAP = [[1, 0, 0], [0, 0, -1], [0, 1, 0]];
export const det3 = (m) =>
  m[0][0] * (m[1][1] * m[2][2] - m[1][2] * m[2][1]) - m[0][1] * (m[1][0] * m[2][2] - m[1][2] * m[2][0]) + m[0][2] * (m[1][0] * m[2][1] - m[1][1] * m[2][0]);

/** Pan of a source for a listener at the origin facing -Z with +Y up (scene frame): its angle to the side over 90 degrees, a source behind counting as its mirror ahead (Web Audio, "equalpower" panning). */
export const refPan = (p, at = { x: 0, y: 0, z: 0 }) => { const x = p.x - at.x, f = -(p.z - at.z), h = Math.hypot(x, f); return h > 1e-9 ? Math.atan2(x, Math.abs(f)) / (Math.PI / 2) : 0; };

/** Everything a listener at `at`, facing -Z, hears of a source: inverse distance (ref 1 m, max 50 m, rolloff 1) and equal-power pan. */
export function refHeard(p, at) {
  const pan = refPan(p, at), d = Math.min(50, Math.max(1, Math.hypot(p.x - at.x, p.y - at.y, p.z - at.z)));
  const gain = 1 / d, theta = ((pan + 1) * Math.PI) / 4;
  return { pan, gain, left: gain * Math.cos(theta), right: gain * Math.sin(theta) };
}

// --- DSP: RBJ cookbook low-pass biquad, written from the published formulas --------------------

export function refLowpass(fc, fs, Q) {
  const w = (2 * Math.PI * fc) / fs, c = Math.cos(w), a = Math.sin(w) / (2 * Q);
  const a0 = 1 + a;
  return { b: [(1 - c) / 2 / a0, (1 - c) / a0, (1 - c) / 2 / a0], a: [1, (-2 * c) / a0, (1 - a) / a0] };
}

/** Direct form I impulse response, n samples. */
export function refImpulseResponse({ b, a }, n) {
  const y = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const x0 = i === 0 ? 1 : 0, x1 = i === 1 ? 1 : 0, x2 = i === 2 ? 1 : 0;
    y[i] = b[0] * x0 + b[1] * x1 + b[2] * x2 - a[1] * (i >= 1 ? y[i - 1] : 0) - a[2] * (i >= 2 ? y[i - 2] : 0);
  }
  return y;
}

/** |H(e^{jw})| from the coefficients. */
export function refMagnitude({ b, a }, w) {
  const re = (c) => c[0] + c[1] * Math.cos(w) + c[2] * Math.cos(2 * w);
  const im = (c) => -c[1] * Math.sin(w) - c[2] * Math.sin(2 * w);
  return Math.hypot(re(b), im(b)) / Math.hypot(re(a), im(a));
}

/** Largest pole radius: < 1 means stable. */
export function refPoleRadius({ a }) {
  const disc = a[1] * a[1] - 4 * a[2];
  if (disc >= 0) return Math.max(Math.abs((-a[1] + Math.sqrt(disc)) / 2), Math.abs((-a[1] - Math.sqrt(disc)) / 2));
  return Math.sqrt(a[2]);
}

/** Parseval: (1/2pi) integral of |H|^2 over [-pi, pi], by the midpoint rule with m points. */
export function refSpectralEnergy(f, m) {
  let s = 0;
  for (let k = 0; k < m; k++) { const w = -Math.PI + ((k + 0.5) * 2 * Math.PI) / m; s += refMagnitude(f, w) ** 2; }
  return s / m;
}
