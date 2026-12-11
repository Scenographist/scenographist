/**
 * Offline spatial rendering and measurement (#387). Deterministic: plain
 * arrays, no browser audio, no randomness. It uses the same distance curve and
 * equal-power panning as the preview (listener.ts), so it checks the maths
 * the preview is configured with. It is NOT a browser measurement and NOT a
 * headphone or room measurement: results are fixture evidence only.
 *
 * Test signals are synthetic and nonmusical: silence, single-sample impulses,
 * an impulse train and a one-sample sync click. No recordings, no synthesis
 * of music, no tones.
 */
import type { Vec3 } from "../lens/geometry";
import type { DistanceModel } from "./layout";
import { dbToGain, spatialise, type ListenerPose } from "./listener";

export const signals = {
  silence: (frames: number) => new Float32Array(frames),
  /** One sample at `amplitude`, the rest zero. */
  impulse(frames: number, at = 0, amplitude = 1) {
    const s = new Float32Array(frames);
    if (at < 0 || at >= frames)
      throw new RangeError("Impulse outside the buffer");
    s[at] = amplitude;
    return s;
  },
  /** Unit impulses every `period` samples starting at 0. */
  impulseTrain(frames: number, period: number, amplitude = 0.5) {
    if (!Number.isInteger(period) || period < 1)
      throw new RangeError("Period must be a positive integer");
    const s = new Float32Array(frames);
    for (let i = 0; i < frames; i += period) s[i] = amplitude;
    return s;
  },
};

export interface OfflineSource {
  id: string;
  /** Mono samples. */
  samples: Float32Array;
  /** First output sample at which the source starts. */
  startSample: number;
  gainDb: number;
  /** Point sources are spatialised; ambient beds play centred at their own gain. */
  placement:
    | { kind: "point"; position: Vec3; distance: DistanceModel }
    | { kind: "ambient" };
}

/**
 * Renders stereo. The listener may move: `listenerAt(sample)` is read at the
 * start of each block of `blockSize` samples (the control rate), and the gain
 * is held for the block, as a k-rate control would be.
 */
export function renderOffline(options: {
  frames: number;
  sources: OfflineSource[];
  listenerAt: (sample: number) => ListenerPose;
  blockSize?: number;
}) {
  const { frames, sources, listenerAt } = options;
  const blockSize = options.blockSize ?? 128;
  if (!Number.isInteger(frames) || frames < 0)
    throw new RangeError("Frames must be a non-negative integer");
  const left = new Float32Array(frames);
  const right = new Float32Array(frames);
  for (let block = 0; block < frames; block += blockSize) {
    const listener = listenerAt(block);
    const end = Math.min(frames, block + blockSize);
    for (const s of sources) {
      const g = dbToGain(s.gainDb);
      let l: number, r: number;
      if (s.placement.kind === "ambient") {
        l = r = g * Math.SQRT1_2;
      } else {
        const sp = spatialise(
          listener,
          s.placement.position,
          s.placement.distance,
        );
        l = sp.left * g;
        r = sp.right * g;
      }
      for (let i = Math.max(block, s.startSample); i < end; i++) {
        const k = i - s.startSample;
        if (k >= s.samples.length) break;
        left[i] += s.samples[k] * l;
        right[i] += s.samples[k] * r;
      }
    }
  }
  return { left, right };
}

/** Sum of squares over [from, to). */
export function energy(x: Float32Array, from = 0, to = x.length) {
  let e = 0;
  for (let i = Math.max(0, from); i < Math.min(x.length, to); i++)
    e += x[i] * x[i];
  return e;
}

/** First sample whose magnitude reaches `threshold`, or null. */
export function onset(
  x: Float32Array,
  threshold = 0.01,
  from = 0,
): number | null {
  for (let i = from; i < x.length; i++)
    if (Math.abs(x[i]) >= threshold) return i;
  return null;
}

/** Last sample whose magnitude reaches `threshold`, or null. */
export function lastOnset(x: Float32Array, threshold = 0.01): number | null {
  for (let i = x.length - 1; i >= 0; i--)
    if (Math.abs(x[i]) >= threshold) return i;
  return null;
}

/** Largest absolute sample difference between two equal-length renders. */
export function maxDifference(a: Float32Array, b: Float32Array) {
  if (a.length !== b.length) return Infinity;
  let m = 0;
  for (let i = 0; i < a.length; i++) m = Math.max(m, Math.abs(a[i] - b[i]));
  return m;
}

/** Level difference right minus left, in dB, over a window; positive means louder on the right. */
export function balanceDb(
  l: Float32Array,
  r: Float32Array,
  from = 0,
  to = l.length,
) {
  const el = energy(l, from, to),
    er = energy(r, from, to);
  if (el === 0 && er === 0) return 0;
  if (el === 0) return Infinity;
  if (er === 0) return -Infinity;
  return 10 * Math.log10(er / el);
}
