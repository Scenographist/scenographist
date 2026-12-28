/**
 * When and how each call of a scatter source sounds (#1208). The schedule is
 * worked out from the source's settings alone, in whole numbers, so a frozen
 * take gives the same calls on every machine. A change here would change what
 * a frozen take plays: give the schedule a new name instead.
 */
import { rotate, type Vec3 } from "../lens/geometry";
import type { PlacedEmitter, ScatterEmitter } from "./layout";
import type { OfflineSource } from "./offline";

export const SCATTER_SCHEDULE = "scenographist.scatter/v1" as const;
/** The clock of the schedule. */
export const SCATTER_TICKS = 48_000;
export interface ScatterCall {
  index: number;
  /** Ticks from the start of the take, 48,000 a second. */
  tick: number;
  /** Which of the source's recordings. */
  stem: number;
  /** From the middle of the region, in millimetres. */
  offset: Vec3;
  /** Hundredths of a decibel below the source's own gain. */
  quieter: number;
  /** Hundredths of a semitone. */
  cents: number;
}

/** 32 bits from the seed, the call and what is being chosen (the finaliser of MurmurHash3). */
function bits(seed: number, index: number, choice: number) {
  let h = (seed ^ Math.imul(index + 1, 0x9e3779b1) ^ Math.imul(choice + 1, 0x85ebca77)) >>> 0;
  h = Math.imul(h ^ (h >>> 16), 0x85ebca6b); h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
  return (h ^ (h >>> 16)) >>> 0;
}
/** A whole number from 0 to `most`, evenly spread. */
const pick = (h: number, most: number) => Math.floor((h * (most + 1)) / 2 ** 32);

type Settings = Pick<ScatterEmitter, "interval" | "region" | "gainVaryDb" | "pitchVary" | "seed"> & { stems: readonly unknown[] };
/** Calls that start from `from` up to but not including `to`, in ticks. The first comes within one longest gap of the start. */
export function scatterCalls(e: Settings, from: number, to: number): ScatterCall[] {
  const low = Math.round(e.interval.min * SCATTER_TICKS), spread = Math.round(e.interval.max * SCATTER_TICKS) - low, out: ScatterCall[] = [];
  const side = (h: number, metres: number) => { const mm = Math.round(metres * 1000); return pick(h, mm) - Math.floor(mm / 2); };
  let last = -1;
  for (let index = 0, tick = pick(bits(e.seed, 0, 0), low + spread); tick < to; index++, tick += low + pick(bits(e.seed, index, 0), spread)) {
    // With more than one recording, never the same twice in a row.
    const n = e.stems.length, h = bits(e.seed, index, 1), stem = last < 0 || n === 1 ? pick(h, n - 1) : (last + 1 + pick(h, n - 2)) % n;
    last = stem;
    if (tick < from) continue;
    const vary = Math.round(e.pitchVary * 100);
    out.push({ index, tick, stem, offset: { x: side(bits(e.seed, index, 2), e.region.x), y: side(bits(e.seed, index, 3), e.region.y), z: side(bits(e.seed, index, 4), e.region.z) },
      quieter: pick(bits(e.seed, index, 5), Math.round(e.gainVaryDb * 100)), cents: pick(bits(e.seed, index, 6), 2 * vary) - vary });
  }
  return out;
}
export const callRate = (c: Pick<ScatterCall, "cents">) => 2 ** (c.cents / 1200);
/** Where a call comes from, in the scene. */
export function callPosition(c: Pick<ScatterCall, "offset">, placed: Extract<PlacedEmitter, { state: "placed"; kind: "scatter" }>): Vec3 {
  const o = rotate({ x: c.offset.x / 1000, y: c.offset.y / 1000, z: c.offset.z / 1000 }, placed.turn);
  return { x: placed.position.x + o.x, y: placed.position.y + o.y, z: placed.position.z + o.z };
}
/** A recording played faster or slower, read between samples in a straight line. */
export function atRate(samples: Float32Array, rate: number): Float32Array {
  if (rate === 1) return samples;
  const out = new Float32Array(Math.floor((samples.length - 1) / rate) + 1);
  for (let i = 0; i < out.length; i++) { const at = i * rate, k = Math.floor(at), f = at - k; out[i] = samples[k] + (f ? f * (samples[k + 1] - samples[k]) : 0); }
  return out;
}
/** The calls in the first `frames` output samples, for the offline renderer. `stems` are mono, at the output rate. */
export function scatterSources(e: ScatterEmitter, placed: Extract<PlacedEmitter, { state: "placed"; kind: "scatter" }>, stems: Float32Array[], frames: number, sampleRate: number): OfflineSource[] {
  if (e.muted) return [];
  return scatterCalls(e, 0, Math.ceil((frames * SCATTER_TICKS) / sampleRate)).map((c) => ({
    id: `${e.id}#${c.index}`, samples: atRate(stems[c.stem], callRate(c)), startSample: Math.floor((c.tick * sampleRate) / SCATTER_TICKS), gainDb: e.gainDb - c.quieter / 100,
    placement: { kind: "point", position: callPosition(c, placed), distance: e.distance },
  }));
}
