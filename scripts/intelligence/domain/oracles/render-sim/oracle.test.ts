// SCENO-INT-39 (#619): the oracle receipt passes on the product, fails on
// deliberately wrong products, and the validator refuses tampered receipts.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { PRODUCT, ROOT, buildOracleReceipt, type Product, type OracleReceipt } from './oracle';
import { validateOracleReceipt, verdictOf } from './validate.mjs';
import { REQUIRED_NOT_RUN, TOLERANCES } from './tolerances.mjs';
import { refPlanTimeOfImpact, refStratifiedFraction, oscillator, INTEGRATORS, observedOrder } from './reference.mjs';

const base = buildOracleReceipt();
const clone = (): OracleReceipt => JSON.parse(JSON.stringify(base));
const failing = (r: OracleReceipt) => r.measurements.filter((m) => m.verdict === 'fail').map((m) => m.id);

test('the product passes every oracle and the receipt validates', () => {
  assert.equal(base.verdict, 'pass', JSON.stringify(failing(base)));
  assert.ok(base.summary.total >= 90);
  assert.deepEqual(validateOracleReceipt(base), []);
});

test('every quantity in the tolerance table is exercised', () => {
  const used = new Set(base.measurements.map((m) => m.quantity));
  for (const q of Object.keys(TOLERANCES)) assert.ok(used.has(q), q);
});

test('the receipt is deterministic', () => {
  assert.deepEqual(buildOracleReceipt(), base);
});

test('the reference imports nothing', () => {
  const src = readFileSync(resolve(ROOT, 'scripts/intelligence/domain/oracles/render-sim/reference.mjs'), 'utf8');
  assert.doesNotMatch(src, /^\s*import\s/m);
  assert.doesNotMatch(src, /require\(/);
});

test('findings are derived and name the two measured limits', () => {
  assert.deepEqual(base.findings.map((f) => f.id).sort(), ['discrete-collision-tunnelling', 'no-tie-break-fill-rule']);
  assert.match(base.findings.find((f) => f.id === 'discrete-collision-tunnelling')!.statement, /9\.30 m/);
});

test('notRun lists every required area', () => {
  for (const a of REQUIRED_NOT_RUN) assert.ok(base.notRun.some((n) => n.area === a), a);
});

// --- Wrong products ------------------------------------------------------------------------

const mutant = (name: string, patch: Partial<Product>, expectFail: RegExp) =>
  test(`mutant: ${name}`, () => {
    const r = buildOracleReceipt({ product: { ...PRODUCT, ...patch } });
    assert.equal(r.verdict, 'fail');
    assert.ok(failing(r).some((id) => expectFail.test(id)), `${name}: ${failing(r).join(', ')}`);
    assert.deepEqual(validateOracleReceipt(r), [], 'a failing receipt is still a valid receipt');
  });

mutant('projection ignores aspect', { projectPoint: (c, W, H, p) => PRODUCT.projectPoint(c, H, H, p) }, /^projection\.corner\d\.x$/);
mutant('projection never culls behind the camera', { projectPoint: (c, W, H, p) => PRODUCT.projectPoint({ ...c, near: -1e9 }, W, H, p) }, /^projection\.behind$/);
mutant('one triangle of every quad dropped (crack)', { rasterize: (s, c, o) => PRODUCT.rasterize({ ...s, triangles: s.triangles.filter((_, i) => i % 2 === 0) }, c, o) }, /^fill\./);
mutant('later equal-depth triangle replaces earlier', { rasterize: (s, c, o) => PRODUCT.rasterize({ ...s, triangles: [...s.triangles].reverse() }, c, o) }, /^depth\.tie-first-submitted$/);
mutant('antialiasing samples ignored', { rasterize: (s, c, o) => PRODUCT.rasterize(s, c, { ...o, samples: 1 }) }, /^coverage\.stratified-exact/);
mutant('exposure doubled', { rasterize: (s, c, o) => PRODUCT.rasterize(s, c, { ...o, exposure: 2 }) }, /^(furnace\.ambient|radiance\.floor|energy\.lambert-albedo)/);
mutant('ambient ignored', { rasterize: (s, c, o) => PRODUCT.rasterize(s, c, { ...o, ambient: 0.1 }) }, /^furnace\.ambient/);
mutant('light intensity off by pi', { rasterize: (s, c, o) => PRODUCT.rasterize({ ...s, lights: s.lights.map((l) => ({ ...l, intensityCd: l.intensityCd * Math.PI })) }, c, o) }, /^energy\.lambert-albedo$/);
mutant('light distance not squared (height-proportional)', {
  rasterize: (s, c, o) => PRODUCT.rasterize({ ...s, lights: s.lights.map((l) => ({ ...l, intensityCd: l.intensityCd * l.position[1] })) }, c, o),
}, /^energy\.inverse-square/);
mutant('rasterizer throws', { rasterize: () => { throw new Error('gpu lost'); } }, /^coverage\.rect/);
mutant('collision always accepts', { stepCapsule: (p, m) => ({ x: p.x + m.x, y: p.y, z: p.z + m.z }) }, /^collision\.(wall|too-tall)/);
mutant('collision ignores capsule radius', { stepCapsule: (p, mv, l, m) => PRODUCT.stepCapsule(p, mv, l, { ...m, capsuleRadius: 0 }) }, /^collision\.tunnel-threshold$/);
mutant('step height ignored', { stepCapsule: (p, mv, l, m) => PRODUCT.stepCapsule(p, mv, l, { ...m, stepHeight: 1 }) }, /^collision\.too-tall$/);
mutant('ramp rises the wrong way', { surfaceHeight: (c, x, z) => PRODUCT.surfaceHeight(c, x, -z) }, /^collision\.ramp/);

// --- Tampered receipts ---------------------------------------------------------------------

const tamper = (name: string, edit: (r: any) => void, code: string) =>
  test(`tamper: ${name}`, () => {
    const r: any = clone();
    edit(r);
    const codes = validateOracleReceipt(r).map((p: { code: string }) => p.code);
    assert.ok(codes.includes(code), `${name}: ${codes.join(', ')}`);
  });

tamper('loosened tolerance', (r) => { r.measurements[0].tolerance = 1; }, 'tolerance-changed');
tamper('flipped verdict', (r) => { r.measurements[0].verdict = 'fail'; }, 'verdict-mismatch');
tamper('fake pass on a wrong value', (r) => { r.measurements[0].actual = 123; }, 'verdict-mismatch');
tamper('duplicate id', (r) => { r.measurements[1].id = r.measurements[0].id; }, 'duplicate-id');
tamper('unknown field', (r) => { r.gpu = 'rtx'; }, 'unknown-field');
tamper('missing field', (r) => { delete r.findings; }, 'missing-field');
tamper('unknown quantity', (r) => { r.measurements[0].quantity = 'projection.vibes'; }, 'unknown-quantity');
tamper('unit swapped', (r) => { r.measurements[0].unit = 'm'; }, 'unit-mismatch');
tamper('physical device claimed', (r) => { r.deviceClass = 'physical'; }, 'device-class');
tamper('acceptance claimed', (r) => { r.evidenceKind = 'acceptance'; }, 'evidence-kind');
tamper('reference not independent', (r) => { r.reference.importsProductCode = true; }, 'reference-not-independent');
tamper('not-run area dropped', (r) => { r.notRun = r.notRun.filter((n: any) => n.area !== 'gpu-renderer'); }, 'missing-not-run');
tamper('not-run without reason', (r) => { r.notRun[0].reason = ''; }, 'not-run-without-reason');
tamper('summary inflated', (r) => { r.summary.passed += 1; }, 'summary-mismatch');
tamper('overall verdict forced', (r) => { r.measurements[0].actual = 123; r.measurements[0].verdict = 'fail'; r.summary.passed -= 1; r.summary.failed += 1; }, 'overall-mismatch');
tamper('non-finite expected', (r) => { r.measurements[0].expected = null; }, 'non-finite-expected');
tamper('non-integer count', (r) => { const m = r.measurements.find((x: any) => x.unit === 'count'); m.expected = 1.5; }, 'non-integer-expected');
tamper('bad finding severity', (r) => { r.findings[0].severity = 'critical'; }, 'bad-finding');
tamper('digest forged', (r) => { r.subject[0].sha256 = 'abc'; }, 'bad-digest');
tamper('absolute path', (r) => { r.checker[0].path = '/etc/passwd'; }, 'bad-path');
tamper('bad revision', (r) => { r.revision = 'main'; }, 'bad-revision');
tamper('object input', (r) => { r.measurements[0].inputs = { x: { y: 1 } }; }, 'bad-inputs');
tamper('empty measurements', (r) => { r.measurements = []; }, 'no-measurements');

test('JSON round trip keeps the receipt valid', () => {
  const r = JSON.parse(JSON.stringify(base));
  assert.deepEqual(r, base);
  assert.deepEqual(validateOracleReceipt(r), []);
});

// --- Reference self-checks -----------------------------------------------------------------

test('verdictOf: exact units, text units and non-finite values', () => {
  assert.equal(verdictOf({ unit: 'count', expected: 3, actual: 3, tolerance: 0 }), 'pass');
  assert.equal(verdictOf({ unit: 'count', expected: 3, actual: 3.0000001, tolerance: 0 }), 'fail');
  assert.equal(verdictOf({ unit: 'label', expected: 'i0', actual: 'i1', tolerance: 0 }), 'fail');
  assert.equal(verdictOf({ unit: 'ratio', expected: 1, actual: Number.NaN, tolerance: 1 }), 'fail');
  assert.equal(verdictOf({ unit: 'furlong', expected: 1, actual: 1, tolerance: 1 }), 'fail');
});

test('stratified fraction refuses an edge inside a stratum', () => {
  assert.equal(refStratifiedFraction(0.25, 4), 0.25);
  assert.throws(() => refStratifiedFraction(0.4, 4), RangeError);
});

test('time of impact: hit, miss, parallel and start inside', () => {
  const box = { minX: -1, maxX: 1, minZ: -1, maxZ: 1 };
  assert.equal(refPlanTimeOfImpact({ x: -3, z: 0 }, { x: 4, z: 0 }, box), 0.5);
  assert.equal(refPlanTimeOfImpact({ x: -3, z: 2 }, { x: 4, z: 0 }, box), null);
  assert.equal(refPlanTimeOfImpact({ x: -3, z: 0 }, { x: 1, z: 0 }, box), null);
  assert.equal(refPlanTimeOfImpact({ x: 0, z: 0 }, { x: 1, z: 0 }, box), 0);
});

test('a wrong integrator is caught by its order', () => {
  const lazy = (s: { x: number; v: number }, dt: number) => ({ x: s.x + dt * s.v, v: s.v }); // ignores force
  const r = observedOrder(lazy, oscillator(2), { x: 1, v: 0 }, 2, 256);
  assert.ok(!(Math.abs(r.order - 1) <= 0.1) || r.e1 > 0.5, JSON.stringify(r));
  assert.ok(Math.abs(observedOrder(INTEGRATORS.rk4, oscillator(2), { x: 1, v: 0 }, 2, 32).order - 4) <= 0.1);
});
