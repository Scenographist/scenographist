// SCENO-INT-12 (#592): audio timing and gain receipt.
//
// Runs the product audio maths (shared/sound) on analytic cases and compares
// each result with the independent reference in reference.mjs at the explicit
// sample rate and the tolerance fixed in tolerances.mjs. The product functions
// are passed in, so tests can substitute deliberately wrong versions and show
// that the receipt fails.
//
// Usage: node --import tsx scripts/intelligence/domain/audio/receipt.ts [--out file]
//        node --import tsx scripts/intelligence/domain/audio/receipt.ts --verify file --sha <trusted commit>
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { relative, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import * as timing from '../../../../shared/sound/timing';
import * as mix from '../../../../shared/sound/mix';
import * as listener from '../../../../shared/sound/listener';
import * as offline from '../../../../shared/sound/offline';
import { TICKS_PER_SECOND } from '../../../../shared/playback/ticks';
import {
  refDbToGain, refDistanceGain, refEnvelope, refImpulseRender, refPan, refRamp,
  refSampleToTick, refSpatial, refTone, refTickToFrame, refTickToSample,
} from './reference.mjs';
import { REQUIRED_NOT_RUN, TOLERANCES, TOLERANCE_TABLE_VERSION, UNITS } from './tolerances.mjs';
import { validateAudioReceipt, verdictOf } from './validate.mjs';
import { compareReplay } from '../replay.mjs';

export const SCHEMA = 'scenographist.audio-timing/1';
export const ROOT = resolve(import.meta.dirname, '../../../..');

/** Product modules the receipt judges; their digests are the receipt's subject. */
export const SUBJECT_FILES = [
  'shared/sound/timing.ts',
  'shared/sound/mix.ts',
  'shared/sound/listener.ts',
  'shared/sound/offline.ts',
  'shared/sound/layout.ts',
  'shared/playback/ticks.ts',
];
export const CHECKER_FILES = [
  'scripts/intelligence/domain/audio/receipt.ts',
  'scripts/intelligence/domain/audio/reference.mjs',
  'scripts/intelligence/domain/audio/tolerances.mjs',
  'scripts/intelligence/domain/audio/validate.mjs',
  'scripts/intelligence/domain/replay.mjs',
];

export interface Product {
  ticksPerSecond: number;
  tickToSample: typeof timing.tickToSample;
  sampleToTick: typeof timing.sampleToTick;
  tickToFrame: typeof timing.tickToFrame;
  bufferOffset: typeof timing.bufferOffset;
  lateDecodeStart: typeof timing.lateDecodeStart;
  planRamp: typeof mix.planRamp;
  rampValue: typeof mix.rampValue;
  sampleEnvelope: typeof mix.sampleEnvelope;
  dbToGain: typeof listener.dbToGain;
  distanceGain: typeof listener.distanceGain;
  equalPowerPan: typeof listener.equalPowerPan;
  spatialise: typeof listener.spatialise;
  listenerFromCamera: typeof listener.listenerFromCamera;
  renderOffline: typeof offline.renderOffline;
}

export const PRODUCT: Product = {
  ticksPerSecond: TICKS_PER_SECOND,
  ...timing, ...mix, ...listener, ...offline,
} as Product;

/** Tick bases: S09's flick (705,600,000 per second) and the #387 fixture base, which 44.1 kHz does not divide. */
const FLICKS = { ticksPerSecond: 705_600_000, frameRate: { numerator: 24000, denominator: 1001 } };
const FIXTURE = { ticksPerSecond: 240_000, frameRate: { numerator: 25, denominator: 1 } };
export const SAMPLE_RATES = [44100, 48000, 96000] as const;

/**
 * Ticks near the top of the tick range where a float64 product (tick · rate)
 * rounds and a floating implementation lands one sample late or early. Found
 * by search against the exact reference; each is below MAX_TICK.
 */
export const FLOAT_TRAPS: Record<number, number> = {
  44100: 4000001013632000,
  48000: 4000000566208500,
  96000: 4000000042366650,
};

type Value = number | string;
export interface Measurement {
  id: string;
  quantity: string;
  unit: string;
  sampleRate: number | null;
  inputs: Record<string, Value>;
  expected: Value;
  actual: Value;
  tolerance: number;
  verdict: 'pass' | 'fail';
}

function caseList(p: Product) {
  const out: Measurement[] = [];
  const add = (id: string, quantity: string, sampleRate: number | null, inputs: Record<string, Value>, expected: Value, actual: () => Value) => {
    const { unit, tolerance } = TOLERANCES[quantity as keyof typeof TOLERANCES];
    let a: Value;
    try {
      a = actual();
    } catch (e) {
      a = `threw: ${(e as Error).name}`;
    }
    if (typeof a === 'number' && !Number.isFinite(a)) a = `non-finite: ${String(a)}`;
    out.push({ id, quantity, unit, sampleRate, inputs, expected, actual: a, tolerance, verdict: verdictOf({ unit, expected, actual: a, tolerance }) });
  };

  // --- Time base ---------------------------------------------------------
  add('time.flick-base', 'time.ticks-per-second', null, {}, 705_600_000, () => p.ticksPerSecond);

  // Inputs hold everything the expected value depends on, so a case can be recomputed from the receipt alone.
  for (const [baseName, base] of [['flicks', FLICKS], ['fixture', FIXTURE]] as const) {
    const T = base.ticksPerSecond;
    const time = { base: baseName, ticksPerSecond: T };
    for (const rate of SAMPLE_RATES) {
      const ticks = [0, 1, T - 1, T, T + 1, Math.floor(T / 2), 3 * T + Math.floor(T / 7), 3600 * T + 12345];
      if (baseName === 'flicks') ticks.push(FLOAT_TRAPS[rate]);
      for (const tick of ticks) {
        const exp = Number(refTickToSample(tick, T, rate));
        add(`time.t2s.${baseName}.${rate}.${tick}`, 'time.tick-to-sample', rate, { ...time, tick }, exp, () => p.tickToSample(tick, base, rate));
      }
      for (const sample of [0, 1, rate - 1, rate, 12_345, 3 * rate + 7]) {
        const exp = Number(refSampleToTick(sample, T, rate));
        add(`time.s2t.${baseName}.${rate}.${sample}`, 'time.sample-to-tick', rate, { ...time, sample }, exp, () => p.sampleToTick(sample, base, rate));
      }
      // Cue at a tick that falls between samples; playhead two seconds later.
      const cue = T + Math.floor(T / 3) + 1;
      const head = cue + 2 * T + 17;
      add(`time.offset.${baseName}.${rate}`, 'time.buffer-offset', rate, { ...time, cue, head },
        Number(refTickToSample(head, T, rate) - refTickToSample(cue, T, rate)), () => p.bufferOffset(cue, head, base, rate));
      // A cue one tick before a sample boundary and a playhead two seconds and two ticks later:
      // the difference of floors crosses one more boundary than the rounded duration suggests.
      const cueX = Number(refSampleToTick(1000, T, rate)) - 1;
      const headX = cueX + 2 * T + 2;
      add(`time.offset-cross.${baseName}.${rate}`, 'time.buffer-offset', rate, { ...time, cue: cueX, head: headX },
        Number(refTickToSample(headX, T, rate) - refTickToSample(cueX, T, rate)), () => p.bufferOffset(cueX, headX, base, rate));
      add(`time.offset-before.${baseName}.${rate}`, 'time.buffer-offset', rate, { ...time, cue, head: cue - 1 }, 0, () => p.bufferOffset(cue, cue - 1, base, rate));
      const frames = rate; // a one-second stem
      const late = (h: number) => {
        const r = p.lateDecodeStart(cue, h, frames, base, rate);
        return r.start === 'now' ? `now@${r.offsetFrames}` : r.start === 'at_cue' ? `at_cue+${r.inTicks}` : 'skip';
      };
      const offIn = Number(refTickToSample(cue + T / 2, T, rate) - refTickToSample(cue, T, rate));
      add(`time.late.before.${baseName}.${rate}`, 'time.late-decode', rate, { ...time, cue, frames, head: cue - 5 }, 'at_cue+5', () => late(cue - 5));
      add(`time.late.inside.${baseName}.${rate}`, 'time.late-decode', rate, { ...time, cue, frames, head: cue + T / 2 }, `now@${offIn}`, () => late(cue + T / 2));
      add(`time.late.ended.${baseName}.${rate}`, 'time.late-decode', rate, { ...time, cue, frames, head: cue + 2 * T }, 'skip', () => late(cue + 2 * T));
    }
    // 24000/1001 (23.976 fps) and 25 fps frame boundaries.
    const { numerator: n, denominator: d } = base.frameRate;
    const frameTicks = (T * d) / n; // exact for both bases chosen here
    for (const tick of [0, frameTicks - 1, frameTicks, 1000 * frameTicks + 1, 3600 * T])
      add(`time.frame.${baseName}.${tick}`, 'time.tick-to-frame', null, { ...time, framesPerSecond: `${n}/${d}`, tick }, Number(refTickToFrame(tick, T, n, d)), () => p.tickToFrame(tick, base));
  }

  // Hand-stated anchors that check the reference itself (not derived from it).
  const flicks = { base: 'flicks', ticksPerSecond: FLICKS.ticksPerSecond }, film = { ...flicks, framesPerSecond: '24000/1001' };
  add('time.anchor.one-second-48k', 'time.tick-to-sample', 48000, { ...flicks, tick: 705_600_000 }, 48000, () => p.tickToSample(705_600_000, FLICKS, 48000));
  add('time.anchor.one-sample-48k', 'time.tick-to-sample', 48000, { ...flicks, tick: 14_700 }, 1, () => p.tickToSample(14_700, FLICKS, 48000));
  add('time.anchor.just-before-48k', 'time.tick-to-sample', 48000, { ...flicks, tick: 14_699 }, 0, () => p.tickToSample(14_699, FLICKS, 48000));
  add('time.anchor.one-sample-44k1', 'time.tick-to-sample', 44100, { ...flicks, tick: 16_000 }, 1, () => p.tickToSample(16_000, FLICKS, 44100));
  add('time.anchor.frame-23976', 'time.tick-to-frame', null, { ...film, tick: 29_429_400 }, 1, () => p.tickToFrame(29_429_400, FLICKS));
  add('time.anchor.before-frame-23976', 'time.tick-to-frame', null, { ...film, tick: 29_429_399 }, 0, () => p.tickToFrame(29_429_399, FLICKS));

  // --- Gain ramps and envelopes -------------------------------------------
  const ramp = p.planRamp(1, 0.25, 2, 0.04);
  const line = { from: 1, to: 0.25, startTime: 2, seconds: 0.04 };
  add('gain.ramp.length', 'gain.ramp-length', null, { seconds: 0.04 }, 0.04, () => ramp.endTime - ramp.startTime);
  add('gain.ramp.min-length', 'gain.ramp-length', null, { seconds: 0.001 }, 0.01, () => { const r = p.planRamp(0, 1, 0, 0.001); return r.endTime - r.startTime; });
  add('gain.ramp.zero-length', 'gain.ramp-length', null, { seconds: 0 }, 0.01, () => { const r = p.planRamp(0, 1, 0, 0); return r.endTime - r.startTime; });
  for (const [label, t] of [['before', 1], ['start', 2], ['quarter', 2.01], ['mid', 2.02], ['end', 2.04], ['after', 3]] as const)
    add(`gain.ramp.${label}`, 'gain.ramp', null, { ...line, time: t }, refRamp(1, 0.25, 2, 2.04, t), () => p.rampValue(ramp, t));
  add('gain.ramp.anchor-mid', 'gain.ramp', null, { ...line, time: 2.02 }, 0.625, () => p.rampValue(ramp, 2.02));
  add('gain.ramp.refuses-negative', 'guard.refusal', null, { from: -0.1, to: 1, startTime: 0 }, 'threw: RangeError', () => { p.planRamp(-0.1, 1, 0); return 'accepted'; });

  const env = [{ tick: 0, gain: 0 }, { tick: 1000, gain: 1 }, { tick: 3000, gain: 0.5 }, { tick: 3001, gain: 2 }];
  const nodes = env.map((n) => `${n.tick}:${n.gain}`).join(' ');
  for (const tick of [-10, 0, 1, 500, 999, 1000, 2000, 2999, 3000, 3001, 10_000])
    add(`gain.env.${tick}`, 'gain.envelope', null, { nodes, tick }, refEnvelope(env, tick), () => p.sampleEnvelope(env, tick));
  add('gain.env.anchor-half', 'gain.envelope', null, { nodes, tick: 500 }, 0.5, () => p.sampleEnvelope(env, 500));
  add('gain.env.anchor-segment', 'gain.envelope', null, { nodes, tick: 2000 }, 0.75, () => p.sampleEnvelope(env, 2000));

  for (const db of [0, -6, 6, -20, 20, -40, -96])
    add(`gain.db.${db}`, 'gain.db', null, { db }, refDbToGain(db), () => p.dbToGain(db));
  add('gain.db.anchor-20', 'gain.db', null, { db: 20 }, 10, () => p.dbToGain(20));
  add('gain.db.anchor-minus20', 'gain.db', null, { db: -20 }, 0.1, () => p.dbToGain(-20));

  // --- Spatial gain ----------------------------------------------------------
  const model = { refDistanceM: 1, maxDistanceM: 50, rolloff: 1 };
  const rm = { ref: 1, max: 50, rolloff: 1 };
  for (const d of [0, 0.5, 1, 2, 4, 10, 50, 100])
    add(`spatial.distance.${d}`, 'spatial.distance-gain', null, { ...model, distanceM: d }, refDistanceGain(d, 1, 50, 1), () => p.distanceGain(d, model));
  add('spatial.distance.rolloff2', 'spatial.distance-gain', null, { ...model, distanceM: 2, rolloff: 2 }, refDistanceGain(2, 1, 50, 2), () => p.distanceGain(2, { ...model, rolloff: 2 }));
  add('spatial.distance.anchor-2m', 'spatial.distance-gain', null, { ...model, distanceM: 2 }, 0.5, () => p.distanceGain(2, model));
  add('spatial.distance.anchor-4m', 'spatial.distance-gain', null, { ...model, distanceM: 4 }, 0.25, () => p.distanceGain(4, model));
  add('spatial.distance.anchor-clamp', 'spatial.distance-gain', null, { ...model, distanceM: 100 }, 0.02, () => p.distanceGain(100, model));
  add('spatial.distance.anchor-rolloff2', 'spatial.distance-gain', null, { ...model, distanceM: 2, rolloff: 2 }, 1 / 3, () => p.distanceGain(2, { ...model, rolloff: 2 }));

  for (const pan of [-1, -0.5, 0, 0.3, 1, 2, -3]) {
    const r = refPan(pan);
    add(`spatial.pan.${pan}.left`, 'spatial.pan-left', null, { pan }, r.left, () => p.equalPowerPan(pan).left);
    add(`spatial.pan.${pan}.right`, 'spatial.pan-right', null, { pan }, r.right, () => p.equalPowerPan(pan).right);
    add(`spatial.pan.${pan}.power`, 'spatial.pan-power', null, { pan }, 1, () => { const g = p.equalPowerPan(pan); return g.left ** 2 + g.right ** 2; });
  }
  add('spatial.pan.anchor-centre', 'spatial.pan-left', null, { pan: 0 }, Math.SQRT1_2, () => p.equalPowerPan(0).left);
  add('spatial.pan.nan-centres', 'spatial.pan-right', null, { pan: 'NaN' }, Math.SQRT1_2, () => p.equalPowerPan(Number.NaN).right);

  // Listener at head height facing −Z (Y up, right-handed, right = +X).
  const head: [number, number, number] = [0, 1.6, 0];
  const pose = p.listenerFromCamera({ position: head, target: [0, 1.6, -1] });
  const place = { ...model, panLaw: 'sine', listener: head.join(','), forward: '0,0,-1', up: '0,1,0' };
  const sources: Array<[string, [number, number, number]]> = [
    ['right-2m', [2, 1.6, 0]], ['left-2m', [-2, 1.6, 0]], ['ahead-3m', [0, 1.6, -3]], ['behind-3m', [0, 1.6, 3]],
    ['front-right-45', [1, 1.6, -1]], ['above-5m', [0, 6.6, 0]], ['far-right', [80, 1.6, 0]], ['at-listener', [0, 1.6, 0]],
  ];
  for (const [name, src] of sources) {
    const r = refSpatial(head, [0, 0, -1], [0, 1, 0], src, rm);
    const inputs = { ...place, source: src.join(',') };
    const s = () => p.spatialise(pose, { x: src[0], y: src[1], z: src[2] }, model);
    add(`spatial.src.${name}.pan`, 'spatial.pan-position', null, inputs, r.pan, () => s().pan);
    add(`spatial.src.${name}.gain`, 'spatial.distance-gain', null, inputs, r.gain, () => s().gain);
    add(`spatial.src.${name}.left`, 'spatial.pan-left', null, inputs, r.left, () => s().left);
    add(`spatial.src.${name}.right`, 'spatial.pan-right', null, inputs, r.right, () => s().right);
  }
  add('spatial.src.anchor-right-pan', 'spatial.pan-position', null, { ...place, source: '2,1.6,0' }, 1, () => p.spatialise(pose, { x: 2, y: 1.6, z: 0 }, model).pan);
  add('spatial.src.anchor-45-pan', 'spatial.pan-position', null, { ...place, source: '1,1.6,-1' }, Math.SQRT1_2, () => p.spatialise(pose, { x: 1, y: 1.6, z: -1 }, model).pan);

  // --- Offline render: placement of impulses in the output ------------------
  for (const rate of SAMPLE_RATES) {
    const T = FLICKS.ticksPerSecond;
    const cueTick = Math.floor(T / 4) + 3; // just after 0.25 s, between samples at every rate
    const expStart = Number(refTickToSample(cueTick, T, rate));
    let start: number | Error;
    try {
      start = p.tickToSample(cueTick, FLICKS, rate);
    } catch (e) {
      start = e as Error;
    }
    const frames = Math.floor(rate / 2);
    const impulses: Array<[number, number]> = [[0, 1], [100, 0.5], [1000, 0.25], [1128, 0.5]];
    const samples = new Float32Array(1129);
    for (const [k, a] of impulses) samples[k] = a;
    const blockSize = 128;
    // The listener steps 4 m to the right at the sample of the third impulse, which is not on a
    // block boundary at any of the three rates: block-held (k-rate) control keeps the old gain
    // for that impulse, a per-sample control would not. The fourth impulse is one block later, so it
    // is heard from the new place: a listener that never moves gets it wrong.
    const step = expStart + 1000;
    if (step % blockSize === 0) throw new Error('fixture: step must fall inside a block');
    const at = (x: number) => p.listenerFromCamera({ position: [x, 1.6, 0], target: [x, 1.6, -1] });
    const run = () => {
      if (start instanceof Error) throw start;
      return p.renderOffline({
      frames, blockSize,
      sources: [{ id: 'imp', samples, startSample: start, gainDb: -6, placement: { kind: 'point', position: { x: -2, y: 1.6, z: 0 }, distance: model } }],
      listenerAt: (s) => at(s < step ? 0 : 4),
      });
    };
    const g = refDbToGain(-6);
    const exp = refImpulseRender({
      frames, blockSize,
      sources: [{ startSample: expStart, impulses }],
      gainsAt: (block: number) => {
        const r = refSpatial([block < step ? 0 : 4, 1.6, 0], [0, 0, -1], [0, 1, 0], [-2, 1.6, 0], rm);
        return { left: r.left * g, right: r.right * g };
      },
    });
    const setup = {
      ...flicks, ...place, cueTick, frames, blockSize, impulses: impulses.map(([k, a]) => `${k}:${a}`).join(' '),
      gainDb: -6, source: '-2,1.6,0', listenerFromSample: step, listenerThen: '4,1.6,0',
    };
    let out: { left: Float32Array; right: Float32Array } | null = null;
    const get = () => (out ??= run());
    const idx = [...exp.keys()].sort((a, b) => a - b);
    add(`render.onset.${rate}`, 'render.onset', rate, setup, idx[0], () => {
      const o = get();
      for (let i = 0; i < o.left.length; i++) if (o.left[i] !== 0 || o.right[i] !== 0) return i;
      return -1;
    });
    add(`render.nonzero.${rate}`, 'render.nonzero-count', rate, setup, idx.length, () => {
      const o = get();
      let n = 0;
      for (let i = 0; i < o.left.length; i++) if (o.left[i] !== 0 || o.right[i] !== 0) n++;
      return n;
    });
    for (const i of idx) {
      const [l, r] = exp.get(i)!;
      add(`render.amp.${rate}.${i}.left`, 'render.amplitude', rate, { ...setup, sample: i, channel: 'left' }, Math.fround(l), () => get().left[i]);
      add(`render.amp.${rate}.${i}.right`, 'render.amplitude', rate, { ...setup, sample: i, channel: 'right' }, Math.fround(r), () => get().right[i]);
    }
  }

  // --- Known signal: a 1 kHz cosine through the offline renderer keeps its frequency, amplitude and phase. ---
  // The start offset alone sets the phase: -2 pi f d / rate. Both channels, off a block edge.
  for (const rate of SAMPLE_RATES) {
    const f = 1000, delay = 137, n = rate / 10; // 100 whole cycles at every rate
    const tone = Float32Array.from({ length: n + delay }, (_, i) => 0.5 * Math.cos((2 * Math.PI * f * i) / rate));
    const side = refSpatial([0, 1.6, 0], [0, 0, -1], [0, 1, 0], [1, 1.6, -1], rm);
    let rendered: { left: Float32Array; right: Float32Array } | null = null;
    const get = () => (rendered ??= p.renderOffline({
      frames: n + delay, listenerAt: () => pose,
      sources: [{ id: 'tone', samples: tone, startSample: delay, gainDb: 0, placement: { kind: 'point', position: { x: 1, y: 1.6, z: -1 }, distance: model } }],
    }));
    const wantPhase = Math.atan2(Math.sin((-2 * Math.PI * f * delay) / rate), Math.cos((-2 * Math.PI * f * delay) / rate));
    for (const ch of ['left', 'right'] as const) {
      const inputs = { ...place, source: '1,1.6,-1', gainDb: 0, amplitude: 0.5, frequencyHz: f, delaySamples: delay, channel: ch };
      // Measure over 90 whole cycles that start after the onset, with phase taken at output sample 0.
      const measure = () => refTone(get()[ch], f, rate, delay, (rate / 1000) * 90);
      add(`signal.phase.${rate}.${ch}`, 'signal.phase', rate, inputs, wantPhase, () => measure().phase);
      add(`signal.amplitude.${rate}.${ch}`, 'signal.amplitude', rate, inputs, 0.5 * side[ch], () => measure().amplitude);
    }
  }
  return out;
}

const sha256 = (path: string) => createHash('sha256').update(readFileSync(resolve(ROOT, path))).digest('hex');

export interface BuildOptions {
  product?: Product;
  revision?: string;
  /** Files changed relative to the revision, if any; a receipt from a dirty tree says so. */
  dirtyFiles?: string[];
}

export function buildAudioReceipt(opts: BuildOptions = {}) {
  const measurements = caseList(opts.product ?? PRODUCT);
  const failed = measurements.filter((m) => m.verdict === 'fail').length;
  return {
    schema: SCHEMA,
    domain: 'audio',
    toleranceTable: TOLERANCE_TABLE_VERSION,
    revision: opts.revision ?? null,
    dirtyFiles: opts.dirtyFiles ?? [],
    subject: SUBJECT_FILES.map((path) => ({ path, sha256: sha256(path) })),
    checker: CHECKER_FILES.map((path) => ({ path, sha256: sha256(path) })),
    reference: { path: 'scripts/intelligence/domain/audio/reference.mjs', importsProductCode: false },
    deviceClass: 'software',
    evidenceKind: 'fixture',
    sampleRates: [...SAMPLE_RATES],
    measurements,
    summary: { total: measurements.length, passed: measurements.length - failed, failed },
    verdict: failed === 0 ? 'pass' : 'fail',
    notRun: [
      { area: 'browser-audio', reason: 'No Web Audio context runs here; preview scheduling in a browser is not measured.' },
      { area: 'headphone-or-speaker', reason: 'No physical output device is used. Software device only.' },
      { area: 'room-acoustics', reason: 'shared/sound/listener.ts declares room acoustics unmeasured (ROOM_ACOUSTICS).' },
      { area: 'filter', reason: 'No filter, EQ or convolution exists in shared/sound or the client audio path at this revision, so there is nothing to compare.' },
    ],
  };
}
export type AudioReceipt = ReturnType<typeof buildAudioReceipt>;
export { REQUIRED_NOT_RUN, UNITS };

function git(args: string[]) {
  return execFileSync('git', args, { cwd: ROOT, encoding: 'utf8' }).trim();
}

/** The checkout this runs in: its commit, and any judged or checking file that differs from it. */
export function checkoutState() {
  const dirty = git(['status', '--porcelain', '--', ...SUBJECT_FILES, ...CHECKER_FILES]).split('\n').filter(Boolean).map((l) => l.replace(/^\s*\S+\s+/, ''));
  return { revision: git(['rev-parse', 'HEAD']), dirtyFiles: dirty };
}

/** Full check: well formed, passing, and identical to a rebuild from this checkout at the commit the caller trusts. */
export function verifyReceipt(doc: unknown, trustedRevision: string, state = checkoutState(), fresh = buildAudioReceipt(state)) {
  const problems: { code: string; where: string }[] = validateAudioReceipt(doc);
  if (state.revision !== trustedRevision) problems.push({ code: 'checkout-not-trusted-revision', where: state.revision });
  problems.push(...compareReplay(doc, fresh, trustedRevision));
  if ((doc as { verdict?: unknown })?.verdict !== 'pass') problems.push({ code: 'not-passing', where: 'verdict' });
  return problems;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const arg = (name: string) => { const i = process.argv.indexOf(name); return i > 0 ? process.argv[i + 1] : undefined; };
  const outFile = arg('--out'), verifyFile = arg('--verify');
  if (verifyFile) {
    const problems = verifyReceipt(JSON.parse(readFileSync(verifyFile, 'utf8')), arg('--sha') ?? '');
    for (const q of problems.slice(0, 20)) console.log(`${q.code} ${q.where}`);
    console.log(`${verifyFile}: ${problems.length ? `refused (${problems.length} problems)` : 'verified by replay'}`);
    process.exitCode = problems.length ? 1 : 0;
  } else {
    const receipt = buildAudioReceipt(checkoutState());
    const text = `${JSON.stringify(receipt, null, 2)}\n`;
    if (outFile) {
      writeFileSync(outFile, text);
      console.log(`${relative(process.cwd(), outFile)}: ${receipt.verdict} ${receipt.summary.passed}/${receipt.summary.total}`);
    } else process.stdout.write(text);
    process.exitCode = receipt.verdict === 'pass' ? 0 : 1;
  }
}
