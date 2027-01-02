/**
 * Loudness, true peak, loop joins and preview levels (#1209). Pure numbers on
 * sample arrays: no browser audio and no storage. The measurements follow
 * ITU-R BS.1770 (K weighting, 400 ms blocks, −70 LUFS and −10 LU gates, 4×
 * oversampled peak), checked in docs/spatial-sound.md. They describe a file,
 * not how loud it is in a room.
 */

import { sampleSource, type SampleSource } from "./wav";

export type StemClass = "bed" | "one_shot";
/** Preview levels in LUFS. Scenographist's own starting points, not a delivery standard. */
export const TARGET_LUFS: Record<StemClass, number> = { bed: -30, one_shot: -20 };
/** A level gain never lifts a stem's true peak above this, in dBTP. */
export const PEAK_CEILING_DBTP = -1;
const GAIN_LIMITS_DB = { min: -96, max: 12 } as const;

type Filter = { b: [number, number, number]; a: [number, number] };
/** The two K-weighting stages for any rate, from their analogue prototypes. At 48 kHz they are the published coefficients. */
export function kWeighting(rate: number): [Filter, Filter] {
  const shelf = () => {
    const k = Math.tan((Math.PI * 1681.9744509555319) / rate), q = 0.7071752369554193, vh = 10 ** (3.99984385397 / 20), vb = vh ** 0.499666774155, a0 = 1 + k / q + k * k;
    return { b: [(vh + (vb * k) / q + k * k) / a0, (2 * (k * k - vh)) / a0, (vh - (vb * k) / q + k * k) / a0], a: [(2 * (k * k - 1)) / a0, (1 - k / q + k * k) / a0] } as Filter;
  };
  const highPass = () => {
    const k = Math.tan((Math.PI * 38.13547087613982) / rate), q = 0.5003270373253953, a0 = 1 + k / q + k * k;
    return { b: [1, -2, 1], a: [(2 * (k * k - 1)) / a0, (1 - k / q + k * k) / a0] } as Filter;
  };
  return [shelf(), highPass()];
}
const lufs = (power: number) => (power > 0 ? -0.691 + 10 * Math.log10(power) : -Infinity);
const mean = (list: number[]) => list.reduce((s, v) => s + v, 0) / list.length;

/** Integrated loudness in LUFS, or null when it is shorter than one 400 ms block or silent after gating. Every channel counts once, as BS.1770 has it for left, right and mono. */
export function integratedLoudness(samples: Float32Array[], rate: number): number | null {
  return loudnessOf(sampleSource(samples, rate));
}
export function loudnessOf(source: SampleSource): number | null {
  const hop = Math.round(source.sampleRate / 10), hops = Math.floor(source.frames / hop);
  if (hops < 4) return null;
  const energy = new Float64Array(hops), [s, h] = kWeighting(source.sampleRate), kept = Array.from({ length: source.channels }, () => [0, 0, 0, 0, 0, 0]);
  for (let b = 0; b < hops; b++) source.read(b * hop, hop).forEach((channel, c) => {
    let [x1, x2, y1, y2, z1, z2] = kept[c];
    for (let i = 0; i < hop; i++) {
      const x = channel[i], y = s.b[0] * x + s.b[1] * x1 + s.b[2] * x2 - s.a[0] * y1 - s.a[1] * y2, z = y - 2 * y1 + y2 - h.a[0] * z1 - h.a[1] * z2;
      x2 = x1; x1 = x; y2 = y1; y1 = y; z2 = z1; z1 = z;
      energy[b] += z * z;
    }
    kept[c] = [x1, x2, y1, y2, z1, z2];
  });
  const blocks = Array.from({ length: hops - 3 }, (_, i) => (energy[i] + energy[i + 1] + energy[i + 2] + energy[i + 3]) / (4 * hop)).filter((p) => lufs(p) > -70);
  if (!blocks.length) return null;
  const gate = lufs(mean(blocks)) - 10, loud = blocks.filter((p) => lufs(p) > gate);
  return loud.length ? lufs(mean(loud)) : null;
}

const TAPS = 12;
/** Highest level between samples too, in dBTP; −∞ for silence. Oversampled four times below 96 kHz, twice below 192 kHz. */
export function truePeak(samples: Float32Array[], rate: number): number {
  return truePeakOf(sampleSource(samples, rate));
}
const PEAK_PART = 4096;
export function truePeakOf(source: SampleSource): number {
  const rate = source.sampleRate, factor = rate < 96_000 ? 4 : rate < 192_000 ? 2 : 1;
  // Windowed sinc, one short filter for each place between two samples.
  const phases = Array.from({ length: factor - 1 }, (_, p) => {
    const at = (p + 1) / factor, raw = Array.from({ length: 2 * TAPS }, (_v, k) => { const t = k - TAPS + 1 - at; return (Math.sin(Math.PI * t) / (Math.PI * t)) * (0.5 + 0.5 * Math.cos((Math.PI * t) / TAPS)); }), sum = raw.reduce((s, v) => s + v, 0);
    return raw.map((v) => v / sum);
  });
  // No place between two samples can pass the samples around it by more than this.
  const most = Math.max(0, ...phases.map((f) => f.reduce((s, v) => s + Math.abs(v), 0)));
  let peak = 0;
  for (let from = -TAPS; from < source.frames; from += PEAK_PART) {
    // Every place from `from` needs samples on both sides; there is silence outside the sound.
    const start = from - TAPS + 1, lo = Math.max(0, start), hi = Math.min(source.frames, from + PEAK_PART + TAPS);
    if (hi <= lo) continue;
    for (const part of source.read(lo, hi - lo)) {
      const c = new Float64Array(PEAK_PART + 2 * TAPS);
      c.set(part, lo - start);
      let near = 0;
      for (let i = 0; i < c.length; i++) near = Math.max(near, Math.abs(c[i]));
      const end = Math.min(PEAK_PART, source.frames - from);
      for (let i = 0; i < end; i++) peak = Math.max(peak, Math.abs(c[i + TAPS - 1]));
      if (near * most <= peak) continue;
      for (const f of phases) for (let i = 0; i < end; i++) { let v = 0; for (let k = 0; k < 2 * TAPS; k++) v += f[k] * c[i + k]; peak = Math.max(peak, Math.abs(v)); }
    }
  }
  return peak ? 20 * Math.log10(peak) : -Infinity;
}

export interface StemLevel {
  /** Null when too short or too quiet to measure. */
  integratedLufs: number | null;
  truePeakDbtp: number | null;
  /** Gain that brings the stem to its class's preview level without its peak passing the ceiling. The file itself is never changed. */
  gainDb: number;
  limitedBy: "target" | "peak" | "unmeasured";
}
export function stemLevel(samples: Float32Array[], rate: number, kind: StemClass): StemLevel {
  return levelFor(integratedLoudness(samples, rate), truePeak(samples, rate), kind);
}
/** The same from figures measured earlier. */
export function levelFor(loudness: number | null, top: number | null, kind: StemClass): StemLevel {
  const peak = top !== null && Number.isFinite(top) ? top : null, round = (v: number) => Math.round(v * 100) / 100;
  if (peak === null) return { integratedLufs: null, truePeakDbtp: null, gainDb: 0, limitedBy: "unmeasured" };
  const room = PEAK_CEILING_DBTP - peak;
  // A short one-shot has no integrated loudness, so only its peak limits it.
  const wanted = loudness === null ? Math.min(0, room) : TARGET_LUFS[kind] - loudness, gain = Math.max(GAIN_LIMITS_DB.min, Math.min(GAIN_LIMITS_DB.max, wanted, room));
  return { integratedLufs: loudness === null ? null : round(loudness), truePeakDbtp: round(peak), gainDb: Math.floor(gain * 100) / 100, limitedBy: loudness === null ? "unmeasured" : wanted > room ? "peak" : "target" };
}

/** Joins are compared with the sound this close to them. */
const NEAR_SECONDS = 0.02, LEVEL_SECONDS = 0.2;
export const JOIN_LIMITS = {
  /** Largest bend at the join, against the largest bend in the sound around it. */
  bendRatio: 2,
  /** A bend this small is not heard, however smooth the sound around it. */
  quietBend: 0.002,
  /** Level change across the join, dB. */
  levelDb: 6,
} as const;
export interface LoopJoin { ok: boolean; reason: string; /** Worst channel. */ bend: number; around: number; levelDb: number }
/**
 * Whether a loop can be heard to repeat where its end meets its start. Noise
 * may jump from sample to sample anywhere; a click is a jump the sound beside
 * the join does not have.
 */
export function loopJoin(samples: Float32Array[], rate: number): LoopJoin {
  const frames = samples[0]?.length ?? 0, near = Math.min(Math.round(NEAR_SECONDS * rate), Math.floor(frames / 4)), wide = Math.min(Math.round(LEVEL_SECONDS * rate), Math.floor(frames / 2));
  if (near < 8) return { ok: false, reason: "The loop is too short to check", bend: Infinity, around: 0, levelDb: 0 };
  let worst: LoopJoin | null = null;
  for (const c of samples) {
    const at = (i: number) => c[((i % frames) + frames) % frames], bendAt = (i: number) => Math.abs(at(i + 1) - 2 * at(i) + at(i - 1));
    // The two bends that reach across the join, then every bend that does not.
    const bend = Math.max(bendAt(-1), bendAt(0));
    let around = 0;
    for (let i = 1; i <= near; i++) around = Math.max(around, bendAt(i), bendAt(-1 - i));
    const level = (from: number) => { let s = 0; for (let i = 0; i < wide; i++) s += at(from + i) ** 2; return s / wide; }, end = level(-wide), start = level(0), floor = 1e-8;
    const levelDb = Math.abs(10 * Math.log10((end + floor) / (start + floor)));
    const click = bend > JOIN_LIMITS.quietBend && bend > JOIN_LIMITS.bendRatio * around, step = levelDb > JOIN_LIMITS.levelDb;
    const join: LoopJoin = { ok: !click && !step, reason: click ? "The loop clicks where it repeats" : step ? "The loop changes level where it repeats" : "The loop repeats smoothly", bend, around, levelDb };
    if (!worst || (worst.ok && !join.ok) || (worst.ok === join.ok && join.bend > worst.bend)) worst = join;
  }
  return worst!;
}
/** The same for a long sound: only the parts that matter at the join are read. */
export function loopJoinOf(source: SampleSource): LoopJoin {
  const edge = Math.round(LEVEL_SECONDS * source.sampleRate) + 2;
  if (source.frames <= 2 * edge) return loopJoin(source.read(0, source.frames), source.sampleRate);
  const head = source.read(0, edge), tail = source.read(source.frames - edge, edge);
  return loopJoin(head.map((h, c) => { const both = new Float32Array(2 * edge); both.set(h); both.set(tail[c], edge); return both; }), source.sampleRate);
}
/**
 * A seamless loop from a longer take: the last `fade` frames are mixed under
 * the first, so the result is `fade` frames shorter. Equal power, which holds
 * the level of unlike sounds such as rain or wind.
 */
export function crossfadeLoop(samples: Float32Array[], fade: number): Float32Array[] {
  const frames = samples[0]?.length ?? 0;
  if (!Number.isInteger(fade) || fade < 1 || fade * 2 > frames) throw new RangeError("The fade must be at most half the sound");
  if (samples.some((c) => c.length !== frames)) throw new Error("Channels must share a length");
  const long = frames - fade;
  return samples.map((c) => {
    const out = c.slice(0, long);
    for (let i = 0; i < fade; i++) { const q = ((i / fade) * Math.PI) / 2; out[i] = c[long + i] * Math.cos(q) + c[i] * Math.sin(q); }
    return out;
  });
}

/** Lowest and highest sample of each part of the sound, −127 to 127, over all channels: enough to draw a waveform. */
export function peakSummary(samples: Float32Array[], parts = 400) {
  return peakSummaryOf(sampleSource(samples, 1), parts);
}
export function peakSummaryOf(source: SampleSource, parts = 400): { frames: number; low: number[]; high: number[] } {
  const frames = source.frames, n = Math.min(parts, frames), low: number[] = [], high: number[] = [], to = (v: number) => Math.max(-127, Math.min(127, v));
  for (let p = 0; p < n; p++) {
    let lo = Infinity, hi = -Infinity;
    const from = Math.floor((p * frames) / n), end = Math.floor(((p + 1) * frames) / n);
    for (const c of source.read(from, end - from)) for (let i = 0; i < c.length; i++) { if (c[i] < lo) lo = c[i]; if (c[i] > hi) hi = c[i]; }
    low.push(to(Math.floor(lo * 127))); high.push(to(Math.ceil(hi * 127)));
  }
  return { frames, low, high };
}

/** The preview limiter: untouched to `KNEE`, then bent so nothing passes `CEILING`. Full scale in is `LIMIT_RANGE`. */
export const KNEE = 0.7, CEILING = 0.98, LIMIT_RANGE = 8;
export function softLimit(x: number) {
  const a = Math.abs(x);
  return a <= KNEE ? x : Math.sign(x) * (KNEE + (CEILING - KNEE) * Math.tanh((a - KNEE) / (CEILING - KNEE)));
}
/** The limiter as a Web Audio WaveShaper curve, whose input is first divided by `LIMIT_RANGE`. Anything louder stays at the end of the curve. */
export function limiterCurve(points = 16_385) {
  return Float32Array.from({ length: points }, (_, i) => softLimit(((2 * i) / (points - 1) - 1) * LIMIT_RANGE));
}
