// SCENO-INT-40 (#620): the audio interoperability oracles pass on the product,
// fail on deliberately wrong products, and the validator refuses tampering.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { PRODUCT, ROOT, buildAudioOracleReceipt, verifyReceipt, type Product, type AudioOracleReceipt } from './oracle';
import { validateAudioOracleReceipt, verdictOf } from './validate.mjs';
import { REQUIRED_NOT_RUN, TOLERANCES } from './tolerances.mjs';
import { det3, refBracketed, refCommonGridHz, refExact, refLowpass, refMagnitude, refPoleRadius, refSample } from './reference.mjs';

const base = buildAudioOracleReceipt();
const clone = (): AudioOracleReceipt => JSON.parse(JSON.stringify(base));
const failing = (r: AudioOracleReceipt) => r.measurements.filter((m) => m.verdict === 'fail').map((m) => m.id);

test('the product passes every oracle and the receipt validates', () => {
  assert.equal(base.verdict, 'pass', JSON.stringify(failing(base)));
  assert.ok(base.summary.total >= 200);
  assert.deepEqual(validateAudioOracleReceipt(base), []);
});

test('every quantity in the tolerance table is exercised', () => {
  const used = new Set(base.measurements.map((m) => m.quantity));
  for (const q of Object.keys(TOLERANCES)) assert.ok(used.has(q), q);
});

test('the receipt is deterministic', () => assert.deepEqual(buildAudioOracleReceipt(), base));

test('the reference imports nothing', () => {
  const src = readFileSync(resolve(ROOT, 'scripts/intelligence/domain/oracles/audio-interop/reference.mjs'), 'utf8');
  assert.doesNotMatch(src, /^\s*import\s/m);
  assert.doesNotMatch(src, /require\(/);
});

/** Repository files and folders that the not-run reasons name. Tests run from the repository root. */
const namedPaths = (rows: { reason: string }[]) => rows.flatMap((n) => n.reason.match(/\b(?:scripts|docs|client|native|shared)\/[\w./-]*\w/g) ?? []);
test('notRun lists every required area, and says where the format conformance work runs', () => {
  for (const a of REQUIRED_NOT_RUN) assert.ok(base.notRun.some((n) => n.area === a), a);
  assert.match(base.notRun.find((n) => n.area === 'gltf-usd-ifc-conformance')!.reason, /not run in this receipt.*format-conformance\.ts/i);
  assert.deepEqual(namedPaths(base.notRun).filter((p) => !existsSync(p)), []);
});

// --- Wrong products ------------------------------------------------------------------------

const mutant = (name: string, patch: Partial<Product>, expectFail: RegExp) =>
  test(`mutant: ${name}`, () => {
    const r = buildAudioOracleReceipt({ product: { ...PRODUCT, ...patch } });
    assert.equal(r.verdict, 'fail');
    assert.ok(failing(r).some((id) => expectFail.test(id)), `${name}: ${failing(r).join(', ')}`);
    assert.deepEqual(validateAudioOracleReceipt(r), [], 'a failing receipt is still a valid receipt');
  });

mutant('float rounding instead of exact floor', { tickToSample: (t, b, r) => Math.round((t * r) / b.ticksPerSecond) }, /^sync\.(sample|bracket)\./);
mutant('float product past 2^53', { tickToSample: (t, b, r) => Math.floor((t * r) / b.ticksPerSecond) }, /^sync\.(sample|bracket)\.44100\.4000001013632000$/);
mutant('sampleToTick floors instead of ceiling', { sampleToTick: (s, b, r) => Math.floor((s * b.ticksPerSecond) / r) }, /^sync\.round-trip\.240k\./);
mutant('sampleToTick one tick late', { sampleToTick: (s, b, r) => PRODUCT.sampleToTick(s, b, r) + (s > 0 ? 1 : 0) }, /^sync\.first-tick\./);
mutant('wrong flick constant', { ticksPerSecond: 705_600_001 }, /^sync\.time-base$/);
mutant('renderer starts one sample late', { renderOffline: (o) => PRODUCT.renderOffline({ ...o, sources: o.sources.map((s) => ({ ...s, startSample: s.startSample + 1 })) }) }, /^dsp\.delta\./);
mutant('renderer snaps starts to the block', { renderOffline: (o) => PRODUCT.renderOffline({ ...o, sources: o.sources.map((s) => ({ ...s, startSample: Math.floor(s.startSample / 128) * 128 })) }) }, /^dsp\.(delta|shift)/);
mutant('ambient bed at unity instead of -3 dB per side', { renderOffline: (o) => PRODUCT.renderOffline({ ...o, sources: o.sources.map((s) => ({ ...s, gainDb: s.gainDb + 3.0103 })) }) }, /^dsp\.delta\.\d+\.(left|right)$/);
mutant('renderer is not linear (soft clip)', { renderOffline: (o) => PRODUCT.renderOffline({ ...o, sources: o.sources.map((s) => ({ ...s, samples: s.samples.map((v) => Math.tanh(4 * v) / 4) })) }) }, /^dsp\.(linearity|delta)/);
mutant('MVR conversion mirrors left and right', { mvrTransform: (f, par) => { const m = PRODUCT.mvrTransform(f, par); m[3][0] = -m[3][0]; return m; }, mvrMatrix: (f) => PRODUCT.mvrMatrix({ ...f, position: { ...f.position, x: -f.position.x } }) }, /^coord\.side\./);
mutant('MVR conversion swaps Y and Z without the sign', { mvrMatrix: (f) => PRODUCT.mvrMatrix({ ...f, position: { x: f.position.x, y: f.position.y, z: -f.position.z } }) }, /^coord\.(round-trip|pan|side)\./);
mutant('MVR text rounded to whole millimetres', { mvrMatrix: (f) => PRODUCT.mvrMatrix({ ...f, position: { x: Math.round(f.position.x * 1000) / 1000 + 4e-4, y: f.position.y, z: f.position.z } }) }, /^coord\.round-trip\./);
mutant('spatialiser gain and pan both wrong the same way everywhere', { spatialise: (l, s, m) => { const r = PRODUCT.spatialise(l, s, m); return { ...r, gain: r.gain / 2, pan: r.pan / 2 }; } }, /^coord\.(gain|pan)\./);
mutant('spatialiser swaps channels but reports the right pan', { spatialise: (l, s, m) => { const r = PRODUCT.spatialise(l, s, m); return { ...r, left: r.right, right: r.left }; } }, /^coord\.(left|right)\./);
mutant('right channel wrong only', { renderOffline: (o) => { const r = PRODUCT.renderOffline(o); return { ...r, right: r.right.map((v, i) => (i === 10 ? v * v : v)) }; } }, /^dsp\.linearity$/);
mutant('sample 127 dropped at the block edge', { renderOffline: (o) => { const r = PRODUCT.renderOffline(o); r.left[127] = 0; return r; } }, /^dsp\.delta\.122\.left$/);
mutant('product axis map is a mirror', { mvrTransform: (f, par) => { const m = PRODUCT.mvrTransform(f, par); m[3][1] = -m[3][1]; return m; } }, /^coord\.product-determinant$/);
mutant('MVR text unreadable', { parseMatrix: () => null }, /^coord\.round-trip\./);
mutant('spatialiser pans the wrong way', { spatialise: (l, s, m) => { const r = PRODUCT.spatialise(l, s, m); return { ...r, pan: -r.pan }; } }, /^coord\.side\./);

// --- Tampered receipts ---------------------------------------------------------------------

const tamper = (name: string, edit: (r: any) => void, code: string) =>
  test(`tamper: ${name}`, () => {
    const r: any = clone();
    edit(r);
    const codes = validateAudioOracleReceipt(r).map((p: { code: string }) => p.code);
    assert.ok(codes.includes(code), `${name}: ${codes.join(', ')}`);
  });

tamper('loosened tolerance', (r) => { r.measurements[0].tolerance = 5; }, 'tolerance-changed');
tamper('flipped verdict', (r) => { r.measurements[0].verdict = 'fail'; }, 'verdict-mismatch');
tamper('fake pass on a wrong value', (r) => { r.measurements[0].actual = 1; }, 'verdict-mismatch');
tamper('duplicate id', (r) => { r.measurements[1].id = r.measurements[0].id; }, 'duplicate-id');
tamper('unknown field', (r) => { r.headphones = 'yes'; }, 'unknown-field');
tamper('physical device claimed', (r) => { r.deviceClass = 'physical'; }, 'device-class');
tamper('acceptance claimed', (r) => { r.evidenceKind = 'acceptance'; }, 'evidence-kind');
tamper('wrong domain', (r) => { r.domain = 'oracle-render'; }, 'domain');
tamper('reference not independent', (r) => { r.reference.importsProductCode = true; }, 'reference-not-independent');
tamper('conformance gap hidden', (r) => { r.notRun = r.notRun.filter((n: any) => n.area !== 'gltf-usd-ifc-conformance'); }, 'missing-not-run');
tamper('product filter gap hidden', (r) => { r.notRun = r.notRun.filter((n: any) => n.area !== 'product-filter'); }, 'missing-not-run');
tamper('summary inflated', (r) => { r.summary.passed += 1; }, 'summary-mismatch');
tamper('non-integer sample expected', (r) => { const m = r.measurements.find((x: any) => x.unit === 'sample'); m.expected = 1.5; }, 'non-integer-expected');
tamper('unit swapped', (r) => { r.measurements[0].unit = 'ratio'; }, 'unit-mismatch');
tamper('digest forged', (r) => { r.subject[0].sha256 = '0'.repeat(63); }, 'bad-digest');
tamper('path escapes the repository', (r) => { r.checker[0].path = '../x'; }, 'bad-path');
tamper('bad finding', (r) => { r.findings = [{ id: 'x', severity: 'critical', statement: 'short' }]; }, 'bad-finding');

// --- Reference self-checks -----------------------------------------------------------------

test('exact bracketing and grids', () => {
  assert.throws(() => refSample(-1, 240_000, 44100), RangeError);
  assert.equal(refCommonGridHz([44100, 48000, 96000]), 300);
  assert.equal(refCommonGridHz([48000, 96000]), 48000);
  assert.ok(refBracketed(1837, 29_400_000, 705_600_000, 44100)); // frame 1 at 24 fps sits half a sample after 1837
  assert.ok(!refBracketed(1838, 29_400_000, 705_600_000, 44100));
  assert.ok(!refExact(29_400_000, 705_600_000, 44100) && refExact(29_400_000, 705_600_000, 48000));
});

test('a mirror has determinant -1 and the MVR axis map +1', () => {
  assert.equal(det3([[1, 0, 0], [0, 0, 1], [0, 1, 0]]), -1);
  assert.equal(det3([[1, 0, 0], [0, 0, -1], [0, 1, 0]]), 1);
});

test('biquad evaluation error near DC stays inside the pinned bound for fc / fs >= 1e-3', () => {
  for (const [fc, fs] of [[48, 48000], [100, 96000], [20, 20000]]) {
    const f = refLowpass(fc, fs, Math.SQRT1_2);
    assert.ok(Math.abs(refMagnitude(f, 0) - 1) <= TOLERANCES['filter.magnitude'].tolerance, `${fc}/${fs}`);
    assert.ok(refPoleRadius(f) < 1);
  }
});

test('verdictOf', () => {
  assert.equal(verdictOf({ unit: 'sample', expected: 2, actual: 2, tolerance: 0 }), 'pass');
  assert.equal(verdictOf({ unit: 'sample', expected: 2, actual: 2.5, tolerance: 0 }), 'fail');
  assert.equal(verdictOf({ unit: 'label', expected: 'left', actual: 'right', tolerance: 0 }), 'fail');
  assert.equal(verdictOf({ unit: 'm', expected: 1, actual: Number.POSITIVE_INFINITY, tolerance: 1 }), 'fail');
});

// --- Replay: a well-formed receipt is not evidence until it matches a rebuild ------------------

const SHA = 'a'.repeat(40), CLEAN = { revision: SHA, dirtyFiles: [] as string[] };
// One rebuild is shared; the cases change only copies of it.
const FRESH = buildAudioOracleReceipt(CLEAN);
const evidence = (): any => JSON.parse(JSON.stringify(FRESH));
const replayCodes = (r: unknown, sha = SHA, state = CLEAN) => verifyReceipt(r, sha, state, { ...FRESH, ...state }).map((p) => p.code);

test('replay: a receipt from the trusted clean commit is verified', () => assert.deepEqual(replayCodes(evidence()), []));

test('replay: one invented case that agrees with itself is well formed but refused', () => {
  const r = evidence();
  r.measurements = [{ ...r.measurements[0], id: 'made.up', expected: 7, actual: 7, verdict: 'pass' }];
  r.summary = { total: 1, passed: 1, failed: 0 };
  assert.deepEqual(validateAudioOracleReceipt(r), [], 'the closed check alone cannot see this');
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
