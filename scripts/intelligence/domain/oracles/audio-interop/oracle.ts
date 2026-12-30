// SCENO-INT-40 (#620): audio, temporal and spatial interoperability oracles.
//
// Audio-side scope only. glTF, USD, IFC and MVR geometry is checked in CI by
// scripts/intelligence/format-conformance.ts and by third-party readers, not in
// this receipt, which records it as not run here.
//
//  - Sample synchronisation across 44.1, 48 and 96 kHz from integer ticks
//    (shared/sound/timing.ts), against exact rational arithmetic.
//  - Impulse-response properties of the offline renderer
//    (shared/sound/offline.ts): delta, linearity, shift invariance.
//  - A reference low-pass biquad, cross-checked in time and frequency, for
//    the day a product filter exists (none does at this revision).
//  - Audio through the MVR axis conversion (shared/export/mvr-transform.ts):
//    pan and gain must not change when a source goes to Z-up millimetres and
//    back, and left must stay left.
//
// Usage: node --import tsx scripts/intelligence/domain/oracles/audio-interop/oracle.ts [--out file]
//        node --import tsx scripts/intelligence/domain/oracles/audio-interop/oracle.ts --verify file --sha <trusted commit>
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { relative, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import * as timing from '../../../../../shared/sound/timing';
import * as offline from '../../../../../shared/sound/offline';
import * as listener from '../../../../../shared/sound/listener';
import * as mvr from '../../../../../shared/export/mvr-transform';
import { parseMatrix } from '../../../../../shared/export/mvr';
import { TICKS_PER_SECOND } from '../../../../../shared/playback/ticks';
import {
  AXIS_MAP, det3, refBracketed, refCommonGridHz, refExact, refFromMvr, refImpulseResponse, refLowpass,
  refMagnitude, refHeard, refPoleRadius, refSample, refSpectralEnergy, refToMvr,
} from './reference.mjs';
import { REQUIRED_NOT_RUN, TOLERANCES, TOLERANCE_TABLE_VERSION } from './tolerances.mjs';
import { validateAudioOracleReceipt, verdictOf } from './validate.mjs';
import { compareReplay } from '../../replay.mjs';

export const SCHEMA = 'scenographist.audio-interop-oracle/1';
export const ROOT = resolve(import.meta.dirname, '../../../../..');
const DIR = 'scripts/intelligence/domain/oracles/audio-interop';
export const SUBJECT_FILES = ['shared/sound/timing.ts', 'shared/sound/offline.ts', 'shared/sound/listener.ts', 'shared/export/mvr-transform.ts', 'shared/export/mvr.ts', 'shared/playback/ticks.ts'];
export const CHECKER_FILES = [`${DIR}/oracle.ts`, `${DIR}/reference.mjs`, `${DIR}/tolerances.mjs`, `${DIR}/validate.mjs`, 'scripts/intelligence/domain/replay.mjs'];
export const SAMPLE_RATES = [44100, 48000, 96000] as const;

export interface Product {
  ticksPerSecond: number;
  tickToSample: typeof timing.tickToSample;
  sampleToTick: typeof timing.sampleToTick;
  renderOffline: typeof offline.renderOffline;
  spatialise: typeof listener.spatialise;
  listenerFromCamera: typeof listener.listenerFromCamera;
  mvrTransform: typeof mvr.mvrTransform;
  mvrMatrix: typeof mvr.mvrMatrix;
  parseMatrix: typeof parseMatrix;
}
export const PRODUCT: Product = {
  ticksPerSecond: TICKS_PER_SECOND,
  tickToSample: timing.tickToSample, sampleToTick: timing.sampleToTick,
  renderOffline: offline.renderOffline,
  spatialise: listener.spatialise, listenerFromCamera: listener.listenerFromCamera,
  mvrTransform: mvr.mvrTransform, mvrMatrix: mvr.mvrMatrix, parseMatrix,
};

type Value = number | string;
export interface Measurement { id: string; quantity: string; unit: string; inputs: Record<string, Value>; expected: Value; actual: Value; tolerance: number; verdict: 'pass' | 'fail' }
type V = { x: number; y: number; z: number };

function caseList(p: Product) {
  const out: Measurement[] = [];
  const add = (id: string, quantity: string, inputs: Record<string, Value>, expected: Value, actual: () => Value) => {
    const { unit, tolerance } = TOLERANCES[quantity as keyof typeof TOLERANCES];
    let a: Value;
    try { a = actual(); } catch (e) { a = `threw: ${(e as Error).name}`; }
    if (typeof a === 'number' && !Number.isFinite(a)) a = `non-finite: ${String(a)}`;
    out.push({ id, quantity, unit, inputs, expected, actual: a, tolerance, verdict: verdictOf({ unit, expected, actual: a, tolerance }) });
  };

  // Inputs hold everything the expected value depends on: ../recompute.py works each one out from the receipt alone.

  // --- Sample synchronisation -------------------------------------------------------------
  const T = 705_600_000; // flicks, stated here independently of the product constant
  const base = { ticksPerSecond: T, frameRate: { numerator: 24, denominator: 1 } };
  add('sync.time-base', 'sync.time-base', { quantity: 'ticksPerSecond' }, T, () => p.ticksPerSecond);
  add('sync.common-grid', 'sync.common-grid', { rates: SAMPLE_RATES.join(',') }, 300, () => refCommonGridHz([...SAMPLE_RATES]));
  const time = { ticksPerSecond: T }, grid = T / 300; // every rate has a sample on each 1/300 s
  // 4_000_001_013_632_000 is a float trap at 44.1 kHz: tick x rate is past 2^53 and a float product floors one sample low.
  const ticks = [0, 1, grid - 1, grid, grid + 1, 7 * grid, T / 24, T / 24 + 1, 1001 * (T / 24000), 3600 * T + 1, 3600 * T + grid, 4_000_001_013_632_000];
  for (const tick of ticks) {
    const onGrid = tick % grid === 0;
    for (const rate of SAMPLE_RATES) {
      const exp = Number(refSample(tick, T, rate));
      add(`sync.sample.${rate}.${tick}`, 'sync.sample', { ...time, tick, rate }, exp, () => p.tickToSample(tick, base, rate));
      add(`sync.bracket.${rate}.${tick}`, 'sync.bracket', { ...time, tick, rate }, 'bracketed',
        () => (refBracketed(p.tickToSample(tick, base, rate), tick, T, rate) ? 'bracketed' : 'outside'));
      // On the 1/300 s grid every rate lands exactly; off it, at least one rate cannot.
      if (onGrid) add(`sync.exact.${rate}.${tick}`, 'sync.exact-landing', { ...time, tick, rate }, 'exact',
        () => (p.sampleToTick(p.tickToSample(tick, base, rate), base, rate) === tick ? 'exact' : 'inexact'));
    }
    if (!onGrid) add(`sync.not-all-exact.${tick}`, 'sync.exact-landing', { ...time, tick, rates: SAMPLE_RATES.join(',') }, SAMPLE_RATES.every((r) => refExact(tick, T, r)) ? 'all-exact' : 'some-inexact',
      () => (SAMPLE_RATES.every((r) => p.sampleToTick(p.tickToSample(tick, base, r), base, r) === tick) ? 'all-exact' : 'some-inexact'));
  }
  // Round trip from samples: tickToSample(sampleToTick(s)) == s at every rate. Flicks divide every
  // rate here evenly, so the 240 000 ticks/s base (which does not divide 44.1 or 96 kHz) is checked too.
  const coarse = { ticksPerSecond: 240_000, frameRate: { numerator: 24, denominator: 1 } };
  for (const [name, b] of [['flicks', base], ['240k', coarse]] as const)
    for (const rate of SAMPLE_RATES) for (const s of [0, 1, 1837, 1838, rate - 1, rate, 3 * rate + 7]) {
      add(`sync.round-trip.${name}.${rate}.${s}`, 'sync.round-trip', { base: name, ticksPerSecond: b.ticksPerSecond, sample: s, rate, asks: 'round-trip' }, 'identity',
        () => (p.tickToSample(p.sampleToTick(s, b, rate), b, rate) === s ? 'identity' : 'drift'));
      // The tick found is the first one at or after the sample: one tick earlier maps to the sample before.
      if (s > 0) add(`sync.first-tick.${name}.${rate}.${s}`, 'sync.round-trip', { base: name, ticksPerSecond: b.ticksPerSecond, sample: s, rate, asks: 'first-tick' }, 'first',
        () => (p.tickToSample(p.sampleToTick(s, b, rate) - 1, b, rate) === s - 1 ? 'first' : 'late'));
    }

  // --- Offline renderer impulse responses ---------------------------------------------------
  const model = { refDistanceM: 1, maxDistanceM: 50, rolloff: 1 };
  const still = () => p.listenerFromCamera({ position: { x: 0, y: 1.6, z: 0 }, target: { x: 0, y: 1.6, z: -1 } });
  const imp = (n: number, at: number, a = 1) => { const s = new Float32Array(n); s[at] = a; return s; };
  const render = (sources: { at: number; amp: number; start: number }[], frames = 1024) =>
    p.renderOffline({ frames, sources: sources.map((s, i) => ({ id: `s${i}`, samples: imp(64, s.at, s.amp), startSample: s.start, gainDb: 0, placement: { kind: 'ambient' as const } })), listenerAt: still });
  // What `render` holds fixed: one-impulse sources of 64 samples at 0 dB, heard from everywhere (centre pan).
  const ambient = { frames: 1024, impulseSamples: 64, gainDb: 0, placement: 'ambient' };
  // Offset 5: starts 122 and 123 put the impulse on samples 127 and 128, the two sides of a block edge.
  for (const start of [0, 122, 123, 300]) {
    const k = start + 5;
    add(`dsp.delta.${start}.left`, 'dsp.ir-amplitude', { ...ambient, start, offset: 5, amplitude: 1 }, Math.fround(Math.SQRT1_2), () => render([{ at: 5, amp: 1, start }]).left[k]);
    add(`dsp.delta.${start}.right`, 'dsp.ir-amplitude', { ...ambient, start, offset: 5, amplitude: 1 }, Math.fround(Math.SQRT1_2), () => render([{ at: 5, amp: 1, start }]).right[k]);
    add(`dsp.delta.${start}.stray`, 'dsp.ir-stray-energy', { ...ambient, start, offset: 5, amplitude: 1 }, 0, () => {
      const r = render([{ at: 5, amp: 1, start }]); let e = 0;
      for (let i = 0; i < r.left.length; i++) if (i !== k) e += r.left[i] ** 2 + r.right[i] ** 2;
      return e;
    });
  }
  add('dsp.linearity', 'dsp.linearity', { ...ambient, start: 0, a: 0.25, b: 0.5, offset: 10 }, 0, () => {
    const both = render([{ at: 10, amp: 0.25, start: 0 }, { at: 10, amp: 0.5, start: 0 }]);
    const a = render([{ at: 10, amp: 0.25, start: 0 }]), b = render([{ at: 10, amp: 0.5, start: 0 }]);
    let m = 0;
    for (const ch of ['left', 'right'] as const) for (let i = 0; i < both[ch].length; i++) m = Math.max(m, Math.abs(both[ch][i] - (a[ch][i] + b[ch][i])));
    return m;
  });
  add('dsp.shift-invariance', 'dsp.shift-invariance', { ...ambient, start: 20, offset: 3, amplitude: 0.5, shift: 77 }, 0, () => {
    const a = render([{ at: 3, amp: 0.5, start: 20 }]), b = render([{ at: 3, amp: 0.5, start: 97 }]);
    // Every output sample, both channels; the first 77 samples of the shifted render must be silent.
    let m = 0;
    for (const ch of ['left', 'right'] as const) for (let i = 0; i < b[ch].length; i++) m = Math.max(m, Math.abs(b[ch][i] - (i < 77 ? 0 : a[ch][i - 77])));
    return m;
  });

  // --- Reference low-pass biquad (library; no product filter exists) ------------------------
  for (const fs of SAMPLE_RATES) for (const fc of [100, 1000, 8000]) {
    const f = refLowpass(fc, fs, Math.SQRT1_2), lowpass = { fs, fc, q: Math.SQRT1_2 };
    add(`filter.dc.${fs}.${fc}`, 'filter.magnitude', { ...lowpass, atHz: 0 }, 1, () => refMagnitude(f, 0));
    add(`filter.nyquist.${fs}.${fc}`, 'filter.magnitude', { ...lowpass, atHz: fs / 2 }, 0, () => refMagnitude(f, Math.PI));
    add(`filter.cutoff.${fs}.${fc}`, 'filter.magnitude', { ...lowpass, atHz: fc }, Math.SQRT1_2, () => refMagnitude(f, (2 * Math.PI * fc) / fs));
    add(`filter.stable.${fs}.${fc}`, 'filter.stable', lowpass, 'stable', () => (refPoleRadius(f) < 1 ? 'stable' : 'unstable'));
    // Long enough for the slowest pole (100 Hz at 96 kHz) to decay below 1e-12.
    const n = Math.ceil((Math.log(1e-13) / Math.log(refPoleRadius(f))) * 1.5);
    add(`filter.ir-sum.${fs}.${fc}`, 'filter.ir-sum', { ...lowpass, n }, 1, () => refImpulseResponse(f, n).reduce((s, v) => s + v, 0));
    add(`filter.parseval.${fs}.${fc}`, 'filter.parseval', { ...lowpass, n }, refSpectralEnergy(f, 1 << 18), () => refImpulseResponse(f, n).reduce((s, v) => s + v * v, 0));
  }

  // --- Audio through the MVR axis conversion -------------------------------------------------
  add('coord.axis-map-determinant', 'coord.handedness', { map: 'reference', to: 'x,-z,y' }, 1, () => det3(AXIS_MAP));
  // The product's own map, read off from where it sends the three unit positions.
  add('coord.product-determinant', 'coord.handedness', { map: 'product', to: 'x,-z,y' }, 1, () => det3([[1, 0, 0], [0, 1, 0], [0, 0, 1]].map(([x, y, z]) =>
    p.mvrTransform({ position: { x, y, z }, rotation: { x: 0, y: 0, z: 0 } })[3].map((v) => v / 1000))));
  const pose = still();
  const spots: [string, V][] = [['stage-left-3m', { x: -3, y: 1.6, z: -2 }], ['house-right', { x: 4.25, y: 2, z: 6 }], ['overhead', { x: 0.5, y: 6, z: -0.5 }], ['far', { x: -12.345678, y: 0.3, z: -40.000001 }]];
  for (const [name, pos] of spots) {
    const text = () => p.mvrMatrix({ position: pos, rotation: { x: 0, y: 30, z: 0 } });
    const back = () => { const m = p.parseMatrix(text()); if (!m) throw new Error('unparsed'); return refFromMvr(m[3]); };
    const mm = refToMvr(pos), at = { x: pos.x, y: pos.y, z: pos.z, rotationYDeg: 30 };
    const hear = { ...model, panLaw: 'angle', listener: '0,1.6,0', forward: '0,0,-1', up: '0,1,0', source: `${pos.x},${pos.y},${pos.z}`, rotationYDeg: 30 };
    for (const [i, axis] of ['x', 'y', 'z'].entries()) {
      add(`coord.mvr-mm.${name}.${axis}`, 'coord.position', { ...at, axis, to: 'mvr' }, mm[i] / 1000, () => p.mvrTransform({ position: pos, rotation: { x: 0, y: 30, z: 0 } })[3][i] / 1000);
      add(`coord.round-trip.${name}.${axis}`, 'coord.position', { ...at, axis, to: 'scene' }, pos[axis as 'x'], () => back()[axis as 'x']);
    }
    // Expected values come from the reference and the scene position, never from the product's own spatialiser.
    const want = refHeard(pos, { x: 0, y: 1.6, z: 0 }), heard = () => p.spatialise(pose, back(), model);
    add(`coord.pan.${name}`, 'coord.pan-invariance', hear, want.pan, () => heard().pan);
    add(`coord.gain.${name}`, 'coord.gain-invariance', hear, want.gain, () => heard().gain);
    add(`coord.left.${name}`, 'coord.channel-gain', { ...hear, channel: 'left' }, want.left, () => heard().left);
    add(`coord.right.${name}`, 'coord.channel-gain', { ...hear, channel: 'right' }, want.right, () => heard().right);
    const side = (pan: number) => (Math.abs(pan) < 1e-9 ? 'centre' : pan > 0 ? 'right' : 'left');
    add(`coord.side.${name}`, 'coord.side', hear, side(want.pan), () => side(p.spatialise(pose, back(), model).pan));
  }
  return out;
}

const sha256 = (path: string) => createHash('sha256').update(readFileSync(resolve(ROOT, path))).digest('hex');

export function buildAudioOracleReceipt(opts: { product?: Product; revision?: string; dirtyFiles?: string[] } = {}) {
  const measurements = caseList(opts.product ?? PRODUCT);
  const failed = measurements.filter((m) => m.verdict === 'fail').length;
  return {
    schema: SCHEMA,
    domain: 'oracle-audio',
    toleranceTable: TOLERANCE_TABLE_VERSION,
    revision: opts.revision ?? null,
    dirtyFiles: opts.dirtyFiles ?? [],
    subject: SUBJECT_FILES.map((path) => ({ path, sha256: sha256(path) })),
    checker: CHECKER_FILES.map((path) => ({ path, sha256: sha256(path) })),
    reference: { path: `${DIR}/reference.mjs`, importsProductCode: false },
    deviceClass: 'software',
    evidenceKind: 'fixture',
    measurements,
    findings: [] as { id: string; severity: 'info' | 'low' | 'medium'; statement: string }[],
    summary: { total: measurements.length, passed: measurements.length - failed, failed },
    verdict: failed === 0 ? 'pass' : 'fail',
    notRun: [
      { area: 'product-filter', reason: 'No filter, EQ or convolution exists in shared/sound or the client audio path; the biquad oracles check the reference library only.' },
      { area: 'browser-audio', reason: 'No Web Audio context runs here; scheduling in a browser is not measured.' },
      { area: 'physical-output', reason: 'No headphone, speaker or audio interface is used. Software only.' },
      { area: 'gltf-usd-ifc-conformance', reason: 'Not run in this receipt. CI checks it separately: scripts/intelligence/format-conformance.ts with this repository\'s own readers, and the third-party readers listed in docs/intelligence/audio-interop-oracles.md.' },
      { area: 'mvr-receiver-audio', reason: 'MVR receiver evidence is #593; no receiving application places audio sources here.' },
    ],
  };
}
export type AudioOracleReceipt = ReturnType<typeof buildAudioOracleReceipt>;
export { REQUIRED_NOT_RUN };

const git = (args: string[]) => execFileSync('git', args, { cwd: ROOT, encoding: 'utf8' }).trim();

/** The checkout this runs in: its commit, and any judged or checking file that differs from it. */
export function checkoutState() {
  const dirty = git(['status', '--porcelain', '--', ...SUBJECT_FILES, ...CHECKER_FILES]).split('\n').filter(Boolean).map((l) => l.replace(/^\s*\S+\s+/, ''));
  return { revision: git(['rev-parse', 'HEAD']), dirtyFiles: dirty };
}

/** Full check: well formed, passing, and identical to a rebuild from this checkout at the commit the caller trusts. */
export function verifyReceipt(doc: unknown, trustedRevision: string, state = checkoutState(), fresh = buildAudioOracleReceipt(state)) {
  const problems: { code: string; where: string }[] = validateAudioOracleReceipt(doc);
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
    const receipt = buildAudioOracleReceipt(checkoutState());
    const text = `${JSON.stringify(receipt, null, 2)}\n`;
    if (outFile) {
      writeFileSync(outFile, text);
      console.log(`${relative(process.cwd(), outFile)}: ${receipt.verdict} ${receipt.summary.passed}/${receipt.summary.total}`);
    } else process.stdout.write(text);
    process.exitCode = receipt.verdict === 'pass' ? 0 : 1;
  }
}
