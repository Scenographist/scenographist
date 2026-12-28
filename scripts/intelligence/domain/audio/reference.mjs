// SCENO-INT-12 (#592): independent audio reference.
//
// Written from the stated mathematics, not from the product code: this file
// imports nothing from shared/, and where the product and the reference share a
// formula the reference reaches it by a different route (quotient–remainder
// decomposition instead of one big multiply, closed forms instead of
// interpolation loops, an explicit sum of contributions instead of a block
// renderer). Hand-stated values in cases.mjs check the reference itself.

/** BigInt division truncates toward zero, so it is a floor only for non-negative input: refuse anything else. */
const natural = (v, name) => { const n = BigInt(v); if (n < 0n) throw new RangeError(`${name} must be non-negative`); return n; };
const positive = (v, name) => { const n = BigInt(v); if (n <= 0n) throw new RangeError(`${name} must be positive`); return n; };

/** Exact floor(tick · rate / tps) by quotient and remainder, so no term exceeds tps · rate. */
export function refTickToSample(tick, tps, rate) {
  const t = natural(tick, 'tick'), T = positive(tps, 'tps'), R = positive(rate, 'rate');
  const whole = t / T; // complete seconds
  const rest = t % T; // ticks into the current second
  return whole * R + (rest * R) / T;
}

/** Smallest tick whose sample is at or after `sample`: ceil(sample · tps / rate). */
export function refSampleToTick(sample, tps, rate) {
  const s = natural(sample, 'sample'), T = positive(tps, 'tps'), R = positive(rate, 'rate');
  const whole = s / R;
  const rest = s % R;
  const n = rest * T;
  return whole * T + n / R + (n % R === 0n ? 0n : 1n);
}

/** Frame index containing a tick at a rational rate num/den frames per second. */
export function refTickToFrame(tick, tps, num, den) {
  return (natural(tick, 'tick') * positive(num, 'num')) / (positive(tps, 'tps') * positive(den, 'den'));
}

/** Linear ramp value: the straight line through (t0, a) and (t1, b), held outside. */
export function refRamp(a, b, t0, t1, t) {
  if (t <= t0) return a;
  if (t >= t1) return b;
  const u = (t - t0) / (t1 - t0);
  return a * (1 - u) + b * u;
}

/** Piecewise-linear envelope by locating the segment with a linear scan. */
export function refEnvelope(points, tick) {
  if (tick <= points[0].tick) return points[0].gain;
  for (let i = 1; i < points.length; i++) {
    const p = points[i - 1], q = points[i];
    if (tick <= q.tick) return refRamp(p.gain, q.gain, p.tick, q.tick, tick);
  }
  return points[points.length - 1].gain;
}

/** Inverse distance law with reference and maximum distance (Web Audio "inverse"). */
export function refDistanceGain(d, ref, max, rolloff) {
  const dc = d < ref ? ref : d > max ? max : d;
  return 1 / (1 + (rolloff * (dc - ref)) / ref);
}

/** Equal-power pan: left = cos θ, right = sin θ with θ = (p + 1)·π/4. */
export function refPan(p) {
  const c = Number.isFinite(p) ? Math.min(1, Math.max(-1, p)) : 0;
  const theta = (c + 1) * (Math.PI / 4);
  return { left: Math.cos(theta), right: Math.sin(theta) };
}

/** dB to linear amplitude. */
export const refDbToGain = (db) => 10 ** (db / 20);

/**
 * Pan of a source for a listener in a right-handed Y-up frame looking along
 * `forward`, with right = forward × up. Pan is the azimuth over 90 degrees on the
 * listener's horizontal plane, a source behind counting as its mirror ahead (Web
 * Audio, "equalpower" panning); a source with no horizontal offset is centred.
 * `forward` and `up` must be unit length and perpendicular: anything else is refused.
 */
export function refSpatial(listener, forward, up, source, model) {
  const d3 = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  if (!(Math.abs(d3(forward, forward) - 1) <= 1e-9 && Math.abs(d3(up, up) - 1) <= 1e-9 && Math.abs(d3(forward, up)) <= 1e-9))
    throw new RangeError('forward and up must be unit length and perpendicular');
  const rel = [0, 1, 2].map((i) => source[i] - listener[i]);
  const right = [
    forward[1] * up[2] - forward[2] * up[1],
    forward[2] * up[0] - forward[0] * up[2],
    forward[0] * up[1] - forward[1] * up[0],
  ];
  const x = rel[0] * right[0] + rel[1] * right[1] + rel[2] * right[2];
  const f = rel[0] * forward[0] + rel[1] * forward[1] + rel[2] * forward[2];
  const distance = Math.sqrt(rel[0] ** 2 + rel[1] ** 2 + rel[2] ** 2);
  const h = Math.sqrt(x * x + f * f);
  const pan = h > 1e-9 ? Math.atan2(x, Math.abs(f)) / (Math.PI / 2) : 0;
  const gain = refDistanceGain(distance, model.ref, model.max, model.rolloff);
  const { left, right: r } = refPan(pan);
  return { distance, pan, gain, left: left * gain, right: r * gain };
}

/**
 * Expected stereo output of impulse sources with block-held (k-rate) control:
 * a source's gains are read at the start of the block that contains each
 * output sample. `gainsAt(blockStart, source)` returns {left, right}.
 * Returns only the non-zero samples, as a sparse map index -> [l, r].
 */
export function refImpulseRender({ frames, blockSize, sources, gainsAt }) {
  const out = new Map();
  for (const s of sources)
    for (const [k, amp] of s.impulses) {
      const i = s.startSample + k;
      if (i < 0 || i >= frames) continue;
      const block = i - (i % blockSize);
      const g = gainsAt(block, s);
      const prev = out.get(i) ?? [0, 0];
      out.set(i, [prev[0] + amp * g.left, prev[1] + amp * g.right]);
    }
  return out;
}

/**
 * Amplitude and phase of a cosine at f Hz, by correlating x[from, from + count)
 * with a cosine and a sine whose time origin is sample 0. Exact for whole cycles.
 */
export function refTone(x, f, rate, from, count) {
  let c = 0, s = 0;
  for (let i = from; i < from + count; i++) {
    const w = (2 * Math.PI * f * i) / rate;
    c += x[i] * Math.cos(w);
    s -= x[i] * Math.sin(w);
  }
  return { amplitude: (2 * Math.hypot(c, s)) / count, phase: Math.atan2(s, c) };
}
