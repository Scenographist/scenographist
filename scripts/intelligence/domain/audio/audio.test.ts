// SCENO-INT-12 (#592). Run: node --import tsx --test scripts/intelligence/domain/audio/*.test.ts
// Positive: the product audio maths on main passes every analytic case.
// Adversarial: deliberately wrong implementations must fail named cases, and
// tampered receipts must be refused by the closed check.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { PRODUCT, FLOAT_TRAPS, ROOT, buildAudioReceipt, verifyReceipt, type AudioReceipt, type Product } from './receipt';
import { refSampleToTick, refSpatial, refTickToFrame, refTickToSample } from './reference.mjs';
import { validateAudioReceipt, verdictOf } from './validate.mjs';
import { TOLERANCES } from './tolerances.mjs';

const REV = '9f0cde63ad632c58d2c03a0cfa8896b4de8438ce';
const good = () => buildAudioReceipt({ revision: REV }) as AudioReceipt;
const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v));
const codes = (doc: unknown) => validateAudioReceipt(doc).map((p: { code: string }) => p.code);
const failedIds = (r: AudioReceipt) => r.measurements.filter((m) => m.verdict === 'fail').map((m) => m.id);

test('positive: main passes every case, and the receipt passes the closed check', () => {
  const r = good();
  assert.equal(r.verdict, 'pass', failedIds(r).join(', '));
  assert.ok(r.summary.total >= 250);
  assert.deepEqual(validateAudioReceipt(r), []);
  // Every quantity in the pinned table is exercised at least once.
  for (const q of Object.keys(TOLERANCES)) assert.ok(r.measurements.some((m) => m.quantity === q), q);
  // Explicit sample rates on every timing and render case.
  for (const m of r.measurements.filter((m) => /^time\.(t2s|s2t|offset|late)|^render\./.test(m.id))) assert.ok(m.sampleRate, m.id);
});

test('deterministic: two runs give identical measurements', () => {
  assert.deepEqual(good().measurements, good().measurements);
});

test('the reference agrees with hand-stated anchors, independently of the product', () => {
  const F = 705_600_000;
  assert.equal(refTickToSample(F, F, 48000), 48000n);
  assert.equal(refTickToSample(14_700, F, 48000), 1n);
  assert.equal(refTickToSample(14_699, F, 48000), 0n);
  assert.equal(refTickToSample(16_000, F, 44100), 1n);
  assert.equal(refSampleToTick(1, F, 48000), 14_700n);
  assert.equal(refSampleToTick(1, 240_000, 44100), 6n); // 240000/44100 = 5.44… → ceil 6
  // The float trap ticks really are traps: a float64 implementation is off by one there.
  for (const [rate, tick] of Object.entries(FLOAT_TRAPS)) {
    const exact = refTickToSample(tick, F, Number(rate));
    assert.notEqual(BigInt(Math.floor((tick * Number(rate)) / F)), exact, rate);
  }
});

test('the reference imports no product code', () => {
  const src = readFileSync(resolve(ROOT, 'scripts/intelligence/domain/audio/reference.mjs'), 'utf8');
  assert.ok(!/\bimport\b/.test(src.replace(/^\s*\/\/.*$/gm, '')), 'reference.mjs must have no imports');
});

const mutants: Record<string, [Partial<Product>, RegExp]> = {
  'float64 tick-to-sample': [{ tickToSample: (t, b, r) => Math.floor((t * r) / b.ticksPerSecond) }, /^time\.t2s\.flicks\.\d+\.4000000/],
  'rounded tick-to-sample': [{ tickToSample: (t, b, r) => Math.round((t * r) / b.ticksPerSecond) }, /^time\.t2s\./],
  'floor sample-to-tick': [{ sampleToTick: (s, b, r) => Math.floor((s * b.ticksPerSecond) / r) }, /^time\.s2t\./],
  'frame by rounding': [{ tickToFrame: (t, b) => Math.round((t * b.frameRate.numerator) / (b.ticksPerSecond * b.frameRate.denominator)) }, /^time\.(frame|anchor\.before-frame)/],
  'offset from accumulated seconds': [{ bufferOffset: (c, h, b, r) => Math.round(((h - c) / b.ticksPerSecond) * r) }, /^time\.offset-cross\./],
  'no minimum ramp length': [{ planRamp: (from, to, startTime, seconds = 0.01) => ({ from, to, startTime, endTime: startTime + seconds }) }, /^gain\.ramp\.(min|zero)-length$/],
  'stepped envelope': [{ sampleEnvelope: (e, t) => [...e].reverse().find((p) => p.tick <= t)?.gain ?? e[0].gain }, /^gain\.env\./],
  'power dB law': [{ dbToGain: (db) => 10 ** (db / 10) }, /^gain\.db\./],
  'inverse-square distance': [{ distanceGain: (d, m) => { const c = Math.min(Math.max(d, m.refDistanceM), m.maxDistanceM); return (m.refDistanceM / c) ** 2; } }, /^spatial\.distance\.(2|4|anchor-2m)$/],
  'no far clamp': [{ distanceGain: (d, m) => { const c = Math.max(d, m.refDistanceM); return m.refDistanceM / (m.refDistanceM + m.rolloff * (c - m.refDistanceM)); } }, /^spatial\.distance\.(100|anchor-clamp)$/],
  'linear pan law': [{ equalPowerPan: (p) => ({ left: (1 - p) / 2, right: (1 + p) / 2 }) }, /^spatial\.pan\.0\.power$/],
  'swapped channels': [{ spatialise: (...a) => { const s = PRODUCT.spatialise(...a); return { ...s, left: s.right, right: s.left, pan: -s.pan }; } }, /^spatial\.src\.right-2m\.pan$/],
  'render one sample late': [{ renderOffline: (o) => PRODUCT.renderOffline({ ...o, sources: o.sources.map((s) => ({ ...s, startSample: s.startSample + 1 })) }) }, /^render\.onset\./],
  'render gain per sample, not per block': [{ renderOffline: (o) => PRODUCT.renderOffline({ ...o, blockSize: 1 }) }, /^render\.amp\./],
  'inverted polarity': [{ renderOffline: (o) => PRODUCT.renderOffline({ ...o, sources: o.sources.map((s) => ({ ...s, samples: s.samples.map((v) => -v) })) }) }, /^signal\.phase\./],
  'late decode restarts at cue': [{ lateDecodeStart: (c, h) => (h < c ? { start: 'at_cue', inTicks: c - h } : { start: 'now', offsetFrames: 0 }) }, /^time\.late\.(inside|ended)\./],
};

for (const [name, [patch, expected]] of Object.entries(mutants))
  test(`adversarial product: ${name} fails`, () => {
    const r = buildAudioReceipt({ product: { ...PRODUCT, ...patch } as Product, revision: REV });
    assert.equal(r.verdict, 'fail');
    const ids = failedIds(r);
    assert.ok(ids.some((id) => expected.test(id)), `expected a failure matching ${expected}; got ${ids.slice(0, 5).join(', ')}`);
    // A failing receipt is still a valid, honest receipt.
    assert.deepEqual(validateAudioReceipt(r), []);
  });

test('adversarial product: a listener that never moves fails exactly the impulses heard after the move', () => {
  const frozen: typeof PRODUCT.renderOffline = (o) => PRODUCT.renderOffline({ ...o, listenerAt: () => o.listenerAt(0) });
  const failed = buildAudioReceipt({ product: { ...PRODUCT, renderOffline: frozen }, revision: REV }).measurements.filter((m) => m.verdict === 'fail').map((m) => m.id);
  assert.deepEqual(failed, ['render.amp.44100.12153.left', 'render.amp.48000.13128.left', 'render.amp.96000.25128.left']);
});

test('adversarial product: a throwing implementation is a recorded failure, not a crash', () => {
  const r = buildAudioReceipt({ product: { ...PRODUCT, tickToSample: () => { throw new TypeError('boom'); } }, revision: REV });
  const m = r.measurements.find((m) => m.id === 'time.anchor.one-second-48k')!;
  assert.equal(m.actual, 'threw: TypeError');
  assert.equal(m.verdict, 'fail');
  assert.deepEqual(validateAudioReceipt(r), []);
});

test('adversarial product: a non-finite result is recorded as text and fails', () => {
  const r = buildAudioReceipt({ product: { ...PRODUCT, distanceGain: () => Number.NaN }, revision: REV });
  assert.ok(r.measurements.some((m) => m.actual === 'non-finite: NaN' && m.verdict === 'fail'));
  assert.deepEqual(validateAudioReceipt(r), []);
});

const tamper: Record<string, [(r: AudioReceipt) => void, string]> = {
  'flipped verdict': [(r) => { const m = r.measurements[5]; m.actual = (m.expected as number) + 1; }, 'verdict-mismatch'],
  'pass claimed for a failure': [(r) => { const m = r.measurements.find((m) => m.unit === 'ratio')!; m.actual = (m.expected as number) + 0.5; m.verdict = 'pass'; }, 'verdict-mismatch'],
  'loosened tolerance': [(r) => { const m = r.measurements.find((m) => m.unit === 'ratio')!; m.tolerance = 0.1; }, 'tolerance-changed'],
  'tolerance on an integer quantity': [(r) => { r.measurements[1].tolerance = 1; }, 'tolerance-changed'],
  'non-integer sample': [(r) => { const m = r.measurements.find((m) => m.unit === 'sample')!; m.expected = 1.5; m.actual = 1.5; }, 'non-integer-expected'],
  'unknown field': [(r) => { (r as Record<string, unknown>).extra = 1; }, 'unknown-field'],
  'unknown measurement field': [(r) => { (r.measurements[0] as unknown as Record<string, unknown>).note = 'x'; }, 'unknown-field'],
  'missing field': [(r) => { delete (r as Partial<AudioReceipt>).notRun; }, 'missing-field'],
  'duplicate id': [(r) => { r.measurements[2].id = r.measurements[1].id; }, 'duplicate-id'],
  'summary inflated': [(r) => { r.summary.passed += 1; }, 'summary-mismatch'],
  'overall pass over a failure': [(r) => { const m = r.measurements[0]; m.actual = 1; m.verdict = 'fail'; r.summary.passed -= 1; r.summary.failed += 1; }, 'overall-mismatch'],
  'physical device claimed': [(r) => { (r as Record<string, unknown>).deviceClass = 'physical'; }, 'device-class'],
  'not-run area dropped': [(r) => { r.notRun = r.notRun.filter((n) => n.area !== 'filter'); }, 'missing-not-run'],
  'reference marked dependent': [(r) => { (r.reference as Record<string, unknown>).importsProductCode = true; }, 'reference-not-independent'],
  'bad subject digest': [(r) => { r.subject[0].sha256 = 'abc'; }, 'bad-digest'],
  'escaping subject path': [(r) => { r.subject[0].path = '../secrets'; }, 'bad-path'],
  'unknown quantity': [(r) => { r.measurements[0].quantity = 'time.made-up'; }, 'unknown-quantity'],
  'undeclared sample rate': [(r) => { r.sampleRates = [48000]; }, 'undeclared-sample-rate'],
  'unsupported sample rate': [(r) => { r.measurements.find((m) => m.sampleRate)!.sampleRate = 12345; }, 'bad-sample-rate'],
  'short revision': [(r) => { r.revision = '9f0cde6'; }, 'bad-revision'],
  'non-finite input': [(r) => { r.measurements[0].inputs = { tick: Number.POSITIVE_INFINITY }; }, 'bad-inputs'],
};

for (const [name, [mutate, code]] of Object.entries(tamper))
  test(`adversarial receipt: ${name} is refused (${code})`, () => {
    const r = clone(good());
    mutate(r);
    assert.ok(codes(r).includes(code), `expected ${code}; got ${codes(r).join(', ') || 'none'}`);
  });

test('a JSON round trip keeps a receipt valid (no Infinity or NaN can be stored)', () => {
  const r = good();
  const back = JSON.parse(JSON.stringify(r));
  assert.deepEqual(back, r); // Infinity or NaN would come back as null and differ
  assert.deepEqual(validateAudioReceipt(back), []);
});

test('verdictOf is exact for integers and text, tolerant only for ratios and seconds', () => {
  assert.equal(verdictOf({ unit: 'sample', expected: 10, actual: 10, tolerance: 0 }), 'pass');
  assert.equal(verdictOf({ unit: 'sample', expected: 10, actual: 10.0000001, tolerance: 0 }), 'fail');
  assert.equal(verdictOf({ unit: 'ratio', expected: 0.5, actual: 0.5 + 1e-13, tolerance: 1e-12 }), 'pass');
  assert.equal(verdictOf({ unit: 'ratio', expected: 0.5, actual: 0.5 + 1e-11, tolerance: 1e-12 }), 'fail');
  assert.equal(verdictOf({ unit: 'label', expected: 'skip', actual: 'skip', tolerance: 0 }), 'pass');
  assert.equal(verdictOf({ unit: 'furlong', expected: 1, actual: 1, tolerance: 0 }), 'fail');
});

test('the reference refuses negative time and poses that are not unit and perpendicular', () => {
  assert.throws(() => refTickToSample(-1, 240_000, 44100), RangeError);
  assert.throws(() => refSampleToTick(-1, 240_000, 44100), RangeError);
  assert.throws(() => refTickToFrame(-1, 240_000, 24, 1), RangeError);
  assert.throws(() => refTickToSample(1, 0, 44100), RangeError);
  const m = { ref: 1, max: 50, rolloff: 1 };
  for (const [f, u] of [[[0, 0, -2], [0, 1, 0]], [[0, 0, -1], [0, 0, -1]], [[0, 0, 0], [0, 1, 0]], [[0, 0, -1], [0, NaN, 0]]])
    assert.throws(() => refSpatial([0, 0, 0], f, u, [1, 0, 0], m), RangeError);
});

// --- Replay: a well-formed receipt is not evidence until it matches a rebuild ------------------

const SHA = 'a'.repeat(40), CLEAN = { revision: SHA, dirtyFiles: [] as string[] };
// One rebuild is shared; the cases change only copies of it.
const FRESH = buildAudioReceipt(CLEAN);
const evidence = (): any => JSON.parse(JSON.stringify(FRESH));
const replayCodes = (r: unknown, sha = SHA, state = CLEAN) => verifyReceipt(r, sha, state, { ...FRESH, ...state }).map((p) => p.code);

test('replay: a receipt from the trusted clean commit is verified', () => assert.deepEqual(replayCodes(evidence()), []));

test('replay: one invented case that agrees with itself is well formed but refused', () => {
  const r = evidence();
  r.measurements = [{ ...r.measurements[0], id: 'made.up', expected: 7, actual: 7, verdict: 'pass' }];
  r.summary = { total: 1, passed: 1, failed: 0 };
  assert.deepEqual(validateAudioReceipt(r), [], 'the closed check alone cannot see this');
  const c = replayCodes(r);
  assert.ok(c.includes('missing-case') && c.includes('unknown-case'));
});

const forged: Record<string, [(r: any) => void, string]> = {
  'a case dropped': [(r) => { r.measurements.pop(); r.summary.total--; r.summary.passed--; }, 'missing-case'],
  'expected and actual changed together': [(r) => { const m = r.measurements.find((x: any) => x.unit === 'ratio'); m.expected += 1; m.actual += 1; }, 'case-mismatch'],
  'inputs changed': [(r) => { r.measurements[1].inputs = { other: 1 }; }, 'case-mismatch'],
  'well-formed but wrong digest': [(r) => { r.subject[0].sha256 = '0'.repeat(64); }, 'replay-mismatch'],
  'a subject file left out': [(r) => { r.subject.pop(); }, 'replay-mismatch'],
  'not-run reason rewritten': [(r) => { r.notRun[0].reason = 'was run and passed, trust me'; }, 'replay-mismatch'],
  'null revision': [(r) => { r.revision = null; }, 'revision-mismatch'],
  'another revision': [(r) => { r.revision = 'b'.repeat(40); }, 'revision-mismatch'],
  'dirty tree': [(r) => { r.dirtyFiles = ['x.ts']; }, 'dirty-evidence'],
};
for (const [name, [edit, code]] of Object.entries(forged))
  test(`replay: ${name} is refused (${code})`, () => { const r = evidence(); edit(r); assert.ok(replayCodes(r).includes(code), replayCodes(r).join(', ')); });

test('replay: no trusted commit, a different checkout, a dirty checkout or a failing receipt is refused', () => {
  assert.ok(replayCodes(evidence(), '').includes('untrusted-revision'));
  assert.ok(replayCodes(evidence(), SHA, { revision: 'c'.repeat(40), dirtyFiles: [] }).includes('checkout-not-trusted-revision'));
  assert.ok(replayCodes(evidence(), SHA, { revision: SHA, dirtyFiles: ['x.ts'] }).includes('dirty-checkout'));
  const r = evidence(); r.verdict = 'fail';
  assert.ok(replayCodes(r).includes('not-passing'));
});

test('every case records what its expected value depends on', () => {
  const time = 'ticksPerSecond', model = ['refDistanceM', 'maxDistanceM', 'rolloff'], place = [...model, 'listener', 'forward', 'up', 'source'];
  const render = [time, ...place, 'cueTick', 'frames', 'blockSize', 'impulses', 'gainDb', 'listenerFromSample', 'listenerThen'];
  const tone = ['frequencyHz', 'delaySamples'];
  const needs: Record<string, string[]> = {
    'time.ticks-per-second': [], 'time.tick-to-sample': [time, 'tick'], 'time.sample-to-tick': [time, 'sample'], 'time.tick-to-frame': [time, 'framesPerSecond', 'tick'],
    'time.buffer-offset': [time, 'cue', 'head'], 'time.late-decode': [time, 'cue', 'frames', 'head'],
    'gain.ramp-length': ['seconds'], 'gain.ramp': ['from', 'to', 'startTime', 'seconds', 'time'], 'guard.refusal': ['from', 'to', 'startTime'], 'gain.envelope': ['nodes', 'tick'], 'gain.db': ['db'],
    'spatial.distance-gain': model, 'spatial.pan-position': place, 'spatial.pan-power': ['pan'],
    'render.onset': render, 'render.nonzero-count': render, 'render.amplitude': [...render, 'sample'],
    'signal.phase': tone, 'signal.amplitude': [...tone, ...place, 'amplitude', 'gainDb', 'channel'],
  };
  for (const m of buildAudioReceipt().measurements) {
    const one = m.quantity === 'spatial.distance-gain' ? ['distanceM' in m.inputs ? 'distanceM' : 'source'] : m.quantity === 'spatial.pan-left' || m.quantity === 'spatial.pan-right' ? ('pan' in m.inputs ? ['pan'] : place) : [];
    const wanted = [...(needs[m.quantity] ?? []), ...one];
    assert.ok(m.quantity in needs || one.length, `no rule for ${m.quantity}`);
    assert.deepEqual(wanted.filter((k) => !(k in m.inputs)), [], m.id);
  }
});
