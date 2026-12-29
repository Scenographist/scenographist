/**
 * Native shot recipe v1 (#392 H2): a still recipe sampled at frame times.
 *
 * Frame boundary semantics: frame i covers the half-open output interval
 * [t_i, t_{i+1}) with t_i = framesToTicks(i, rate). The shutter opens at t_i
 * ("frame-start") and stays open for angle/360 of the frame interval; a frame
 * with one shutter sample is rendered at t_i exactly. A frame range is
 * inclusive: frames first..last.
 *
 * Output time becomes project time through the take's score and a recorded
 * trace: a manual cue at project tick H holds project time at H until its
 * recorded Go, after which it resumes at H. Deterministic, no clock.
 */
import { createHash } from 'node:crypto';
import { canonicalJson } from './canonical';
import { COLOR_CONFIG, COLOR_CONFIG_DIGEST } from './color';
import { exactRate, framesToTicks, frameRateProblem, msToTicks, TICKS_PER_SECOND, type FrameRate } from './timebase';
import { scoreAt } from './score-state';
import type { VerifiedTake } from './take-manifest';

export const SHOT_RECIPE = 'scenographist.native-shot/v1' as const;

/** A recorded synthetic Go input, in the shape of T1's replay inputs (seq, cue, project tick, recorded wall time). */
export interface TraceInput { seq: number; kind: 'go'; cueId: string; tick: number; wallMs: number }
export interface RecordedTrace { takeDigest: string; inputs: TraceInput[] }

export interface ShotPlan {
  recipe: typeof SHOT_RECIPE;
  shotId: string;
  take: { takeId: string; takeDigest: string; sceneRevision: number };
  camera: { id: string; revision: number };
  rate: FrameRate;
  frames: { first: number; last: number };
  boundary: 'frame-start';
  shutter: { angleDeg: number; samples: number };
  /** Light revisions the shot was planned against: a different take light revision is refused. */
  lighting: { id: string; revision: number }[];
  color: { configDigest: string; display: string; view: string };
  render: { profile: 'preview' | 'final'; width: number; height: number; samples: number; seed: number };
  renderer: { name: string; version: string; engineDigest: string };
  trace: RecordedTrace | null;
}

export class ShotError extends Error { constructor(message: string) { super(message); this.name = 'ShotError'; } }
export const planDigest = (p: ShotPlan) => createHash('sha256').update(canonicalJson(p)).digest('hex');

export function validatePlan(p: ShotPlan, take?: VerifiedTake): void {
  if (p.recipe !== SHOT_RECIPE) throw new ShotError(`Unknown shot recipe ${p.recipe}`);
  if (!/^[a-z0-9][a-z0-9-]{0,62}$/.test(p.shotId)) throw new ShotError('Shot id must be a short lower-case identifier');
  const rp = frameRateProblem(p.rate);
  if (rp) throw new ShotError(rp);
  if (!exactRate(p.rate)) throw new ShotError(`Frame rate ${p.rate.num}/${p.rate.den} does not fall on whole ticks`);
  const { first, last } = p.frames;
  if (!Number.isSafeInteger(first) || !Number.isSafeInteger(last) || first < 0 || last < first || last - first + 1 > 10_000) throw new ShotError('Frame range must be whole frames first ≤ last, at most 10,000 frames');
  if (p.boundary !== 'frame-start') throw new ShotError('Only frame-start boundaries are defined');
  const { angleDeg, samples } = p.shutter;
  if (!(angleDeg >= 0 && angleDeg <= 360)) throw new ShotError(`Shutter angle ${angleDeg}° is outside 0–360°: the shutter cannot stay open longer than one frame interval`);
  if (!Number.isSafeInteger(samples) || samples < 1 || samples > 16) throw new ShotError('Shutter samples must be 1–16');
  if (angleDeg === 0 && samples !== 1) throw new ShotError('A closed (0°) shutter takes exactly one sample');
  if (samples > 1 && (shutterOffsets(p)[samples - 1] >= framesToTicks(1, p.rate, 'floor'))) throw new ShotError('Shutter samples must fall inside the frame interval');
  if (p.color.configDigest !== COLOR_CONFIG_DIGEST || p.color.display !== COLOR_CONFIG.display || p.color.view !== COLOR_CONFIG.view) throw new ShotError('Shot colour settings do not match the pinned configuration');
  if (take) {
    const m = take.manifest;
    if (take.digest !== p.take.takeDigest || m.source.takeId !== p.take.takeId || m.source.sceneRevision !== p.take.sceneRevision) throw new ShotError('Shot is pinned to a different take or source revision');
    const cam = m.cameras.find(c => c.id === p.camera.id);
    if (!cam || cam.revision !== p.camera.revision) throw new ShotError(`Camera ${p.camera.id}@${p.camera.revision} is not in this take`);
    const lights = [...m.lights].map(l => ({ id: l.id, revision: l.revision })).sort((a, b) => (a.id < b.id ? -1 : 1));
    if (canonicalJson(lights) !== canonicalJson([...p.lighting].sort((a, b) => (a.id < b.id ? -1 : 1)))) throw new ShotError('Shot lighting revisions differ from the take');
    if (p.trace && p.trace.takeDigest !== take.digest) throw new ShotError('Trace was recorded against a different take');
    for (const input of p.trace?.inputs ?? []) if (!m.manualCues?.some(c => c.id === input.cueId && c.tick === input.tick)) throw new ShotError(`Trace input ${input.seq} releases an unknown hold ${input.cueId}`);
    if (take.playback) momentAt(take, p.trace, Math.max(0, ...(p.trace?.inputs ?? []).map(i => msToTicks(i.wallMs))));
  }
}

/** Offsets in ticks from the frame start at which the shutter samples (midpoints of equal sub-intervals). */
export function shutterOffsets(p: Pick<ShotPlan, 'rate' | 'shutter'>): number[] {
  const { angleDeg, samples } = p.shutter;
  if (samples === 1) return [0];
  // open = interval × angle/360, computed in integers: TICKS × den × angle / (num × 360).
  const open = (BigInt(TICKS_PER_SECOND) * BigInt(p.rate.den) * BigInt(Math.round(angleDeg * 1000))) / (BigInt(p.rate.num) * 360000n);
  return Array.from({ length: samples }, (_, k) => Number((open * BigInt(2 * k + 1)) / BigInt(2 * samples)));
}

/** The take's score at an output tick, with the trace's Go inputs. */
export const momentAt = (take: VerifiedTake, trace: RecordedTrace | null, outputTick: number) => scoreAt(take.playback!.score, trace?.inputs ?? [], outputTick, m => new ShotError(m));

export interface FrameTime { index: number; frameId: string; outputTick: number; samples: { outputTick: number; projectTick: number }[]; timeSeconds: string }
export function frameTimes(p: ShotPlan, take: VerifiedTake): FrameTime[] {
  const offsets = shutterOffsets(p), out: FrameTime[] = [];
  for (let i = p.frames.first; i <= p.frames.last; i++) {
    const t = framesToTicks(i, p.rate, 'nearest');
    out.push({ index: i, frameId: frameId(p, i), outputTick: t, samples: offsets.map(o => ({ outputTick: t + o, projectTick: take.playback ? momentAt(take, p.trace, t + o).projectTick : t + o })), timeSeconds: `${i * p.rate.den}/${p.rate.num}` });
  }
  return out;
}
export const frameId = (p: Pick<ShotPlan, 'shotId'>, index: number) => `${p.shotId}.f${String(index).padStart(5, '0')}`;
export const frameFile = (p: Pick<ShotPlan, 'shotId'>, index: number) => `${p.shotId}.${String(index).padStart(5, '0')}.exr`;

/** The take as it is at one shutter sample. Without a score it never changes. */
export const takeAt = (take: VerifiedTake, trace: RecordedTrace | null, s: { outputTick: number }): VerifiedTake =>
  take.playback ? take.playback.at(momentAt(take, trace, s.outputTick).values) : take;
