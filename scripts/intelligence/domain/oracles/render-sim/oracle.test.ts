// SCENO-INT-39 (#619): the oracle receipt passes on the product, fails on
// deliberately wrong products, and the validator refuses tampered receipts.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { PRODUCT, ROOT, buildOracleReceipt, verifyReceipt, type Product, type OracleReceipt } from './oracle';
import { validateOracleReceipt, verdictOf } from './validate.mjs';
import { REQUIRED_NOT_RUN, TOLERANCES } from './tolerances.mjs';
import { energyDrift, refFloorRadiance, refPlanTimeOfImpact, refProject, refSrgbDecode, refStratifiedFraction, refXyY, oscillator, INTEGRATORS, observedOrder } from './reference.mjs';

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

test('findings are derived: only the fill-rule limit is left', () => {
  assert.deepEqual(base.findings.map((f) => f.id), ['no-tie-break-fill-rule']);
});

/** Repository files and folders that the not-run reasons name. Tests run from the repository root. */
const namedPaths = (rows: { reason: string }[]) => rows.flatMap((n) => n.reason.match(/\b(?:scripts|docs|client|native|shared)\/[\w./-]*\w/g) ?? []);
test('notRun lists every required area', () => {
  for (const a of REQUIRED_NOT_RUN) assert.ok(base.notRun.some((n) => n.area === a), a);
  assert.match(base.notRun.find((n) => n.area === 'shader-validation')!.reason, /scripts\/backend-spike .*outside CI/);
  assert.deepEqual(namedPaths(base.notRun).filter((p) => !existsSync(p)), []);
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
mutant('jitter seed ignored', { rasterize: (s, c, o) => PRODUCT.rasterize(s, c, { ...o, seed: 1 }) }, /^coverage\.stratified-mean$/);
mutant('touching counts as a collision', { stepCapsule: (p, mv, l, m) => PRODUCT.stepCapsule(p, mv, l, { ...m, capsuleRadius: m.capsuleRadius + 1e-6 }) }, /^collision\.(side\.graze|stop-on-face)$/);
mutant('exposure doubled', { rasterize: (s, c, o) => PRODUCT.rasterize(s, c, { ...o, exposure: 2 }) }, /^(furnace\.ambient|radiance\.floor|energy\.lambert-albedo)/);
mutant('ambient ignored', { rasterize: (s, c, o) => PRODUCT.rasterize(s, c, { ...o, ambient: 0.1 }) }, /^furnace\.ambient/);
mutant('light intensity off by pi', { rasterize: (s, c, o) => PRODUCT.rasterize({ ...s, lights: s.lights.map((l) => ({ ...l, intensityCd: l.intensityCd * Math.PI })) }, c, o) }, /^energy\.lambert-albedo$/);
mutant('light distance not squared (height-proportional)', {
  rasterize: (s, c, o) => PRODUCT.rasterize({ ...s, lights: s.lights.map((l) => ({ ...l, intensityCd: l.intensityCd * l.position[1] })) }, c, o),
}, /^energy\.inverse-square/);
mutant('rasterizer throws', { rasterize: () => { throw new Error('gpu lost'); } }, /^coverage\.rect/);
mutant('collision always accepts', { stepCapsule: (p, m) => ({ x: p.x + m.x, y: p.y, z: p.z + m.z }) }, /^collision\.(wall|too-tall)/);
mutant('collision ignores capsule radius', { stepCapsule: (p, mv, l, m) => PRODUCT.stepCapsule(p, mv, l, { ...m, capsuleRadius: 0 }) }, /^collision\.wall\.dz-1\.6$/);
/** The walk step before the sweep: it looked only at the destination, and at a ramp's full height until the centre was on it. */
const destinationOnly: Product['stepCapsule'] = (p, move, list, m) => {
  const x = p.x + move.x, z = p.z + move.z, r = m.capsuleRadius;
  let ground = 0;
  for (const c of list) {
    if (Math.abs(x - c.position.x) >= c.size.width / 2 + r || Math.abs(z - c.position.z) >= c.size.depth / 2 + r) continue;
    const top = PRODUCT.surfaceHeight(c, x, z) ?? c.position.y + c.size.height / 2;
    if (top - p.y > m.stepHeight + 1e-9) return p;
    ground = Math.max(ground, top);
  }
  return { x, y: ground, z };
};
mutant('only the destination is checked (#657 wall crossing)', { stepCapsule: destinationOnly }, /^collision\.sweep\.thin-1mm$/);
mutant('a ramp counts as full height until the centre is on it', { stepCapsule: destinationOnly }, /^collision\.steps\.ramp-up\.n60$/);
mutant('fixed sub-steps of 0.5 m still cross a thin wall', {
  stepCapsule: (p, mv, l, m) => {
    const n = Math.max(1, Math.ceil(Math.hypot(mv.x, mv.z) / 0.5)); let s = p;
    for (let i = 0; i < n; i++) { const q = destinationOnly(s, { x: mv.x / n, z: mv.z / n }, l, m); if (q === s) return p; s = q; }
    return s;
  },
}, /^collision\.sweep\.thin-1mm-narrow$/);
mutant('step height ignored', { stepCapsule: (p, mv, l, m) => PRODUCT.stepCapsule(p, mv, l, { ...m, stepHeight: 1 }) }, /^collision\.too-tall$/);
mutant('ramp rises the wrong way', { surfaceHeight: (c, x, z) => PRODUCT.surfaceHeight(c, x, -z) }, /^collision\.ramp/);
mutant('display encoded with a plain 2.2 gamma', { displayByte: (l) => Math.round(Math.min(1, Math.max(0, l)) ** (1 / 2.2) * 255) }, /^colour\.display-thresholds$/);
mutant('display truncates instead of rounding', { displayByte: (l) => { const c = Math.min(1, Math.max(0, l)); return Math.floor((c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055) * 255); } }, /^colour\.display-thresholds$/);
mutant('highlights compressed by a tone curve', { displayByte: (l) => PRODUCT.displayByte(l / (1 + Math.max(0, l))) }, /^colour\.display-clamp\.1$/);
mutant('no display encoding', { displayByte: (l) => Math.round(Math.min(1, Math.max(0, l)) * 255) }, /^colour\.average-then-encode$/);
mutant('palette colours used without decoding', { linearColor: (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16) / 255) }, /^colour\.decode-all-codes$/);
mutant('MVR colour swaps red and blue', { hexToCie: (h) => PRODUCT.hexToCie(`#${h.slice(5, 7)}${h.slice(3, 5)}${h.slice(1, 3)}`) }, /^colour\.mvr\.ff0000\.x$/);
mutant('MVR luminance on a 0 to 1 scale', { hexToCie: (h) => { const [x, y, Y] = PRODUCT.hexToCie(h).split(','); return `${x},${y},${Number(Y) / 100}`; } }, /^colour\.mvr\.ffffff\.luminance$/);
mutant('MVR colour written as x, Y, y', { hexToCie: (h) => { const [x, y, Y] = PRODUCT.hexToCie(h).split(','); return `${x},${Y},${y}`; } }, /^colour\.mvr\.ffffff\.y$/);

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

test('time of impact treats the box as open: graze, corner, face stop and touching start are not hits', () => {
  const box = { minX: -1, maxX: 1, minZ: -1, maxZ: 1 };
  assert.equal(refPlanTimeOfImpact({ x: -3, z: 1 }, { x: 6, z: 0 }, box), null, 'along an edge');
  assert.equal(refPlanTimeOfImpact({ x: -2, z: 0 }, { x: 2, z: 2 }, box), null, 'through the corner (-1, 1)');
  assert.equal(refPlanTimeOfImpact({ x: -3, z: 0 }, { x: 2, z: 0 }, box), null, 'stops on the face');
  assert.equal(refPlanTimeOfImpact({ x: -1, z: 0 }, { x: -1, z: 0 }, box), null, 'touching, moving away');
  assert.equal(refPlanTimeOfImpact({ x: -1, z: 0 }, { x: 1, z: 0 }, box), 0, 'touching, moving in');
  assert.equal(refPlanTimeOfImpact({ x: 0, z: 0 }, { x: 0, z: 0 }, box), 0, 'inside, not moving');
});

test('the colour reference reproduces published values', () => {
  const near = (a: number, b: number, tol: number) => assert.ok(Math.abs(a - b) <= tol, `${a} vs ${b}`);
  near(refSrgbDecode(0.5), 0.21404114, 1e-8);
  // Luminance of the Rec.709 primaries, and D65 white.
  near(refXyY([255, 0, 0])[2], 21.26, 0.005); near(refXyY([0, 255, 0])[2], 71.52, 0.005); near(refXyY([0, 0, 255])[2], 7.22, 0.005);
  [0.3127, 0.329, 100].forEach((v, i) => near(refXyY([255, 255, 255])[i], v, 1e-12));
  [0.64, 0.33].forEach((v, i) => near(refXyY([255, 0, 0])[i], v, 1e-12));
});

test('a wrong integrator is caught by its order, and an unmeasurable error is refused', () => {
  const lazy = (s: { x: number; v: number }, dt: number) => ({ x: s.x + dt * s.v, v: s.v }); // ignores force
  for (const T of [1, 2, 3.7]) assert.ok(Math.abs(observedOrder(lazy, oscillator(2), { x: 1, v: 0 }, T, 512).order - 1) > 0.5, String(T));
  const exact = (_: unknown, __: number) => ({ x: Number.NaN, v: 0 });
  assert.throws(() => observedOrder(exact, oscillator(2), { x: 1, v: 0 }, 2, 32), RangeError);
});

test('the reference refuses degenerate cameras, a light on the surface and zero energy', () => {
  const cam = { position: [0, 3, 0], verticalFovDeg: 60, near: 0.1 };
  assert.throws(() => refProject({ ...cam, target: [0, 3, 0] }, 10, 10, [0, 0, 0]), RangeError);
  assert.throws(() => refProject({ ...cam, target: [0, 0, 0] }, 10, 10, [0, 0, 0]), RangeError);
  assert.throws(() => refFloorRadiance({ albedo: 1, ambient: 0, exposure: 1, light: { position: [0, 0, 0], color: 1, intensityCd: 1 }, point: [0, 0, 0] }), RangeError);
  assert.throws(() => energyDrift(INTEGRATORS.rk4, oscillator(2), { x: 0, v: 0 }, 0.1, 2), RangeError);
});

// --- Replay: a well-formed receipt is not evidence until it matches a rebuild ------------------

const SHA = 'a'.repeat(40), CLEAN = { revision: SHA, dirtyFiles: [] as string[] };
// One rebuild is shared; the cases change only copies of it.
const FRESH = buildOracleReceipt(CLEAN);
const evidence = (): any => JSON.parse(JSON.stringify(FRESH));
const replayCodes = (r: unknown, sha = SHA, state = CLEAN) => verifyReceipt(r, sha, state, { ...FRESH, ...state }).map((p) => p.code);

test('replay: a receipt from the trusted clean commit is verified', () => assert.deepEqual(replayCodes(evidence()), []));

test('replay: one invented case that agrees with itself is well formed but refused', () => {
  const r = evidence();
  r.measurements = [{ ...r.measurements[0], id: 'made.up', expected: 7, actual: 7, verdict: 'pass' }];
  r.summary = { total: 1, passed: 1, failed: 0 };
  assert.deepEqual(validateOracleReceipt(r), [], 'the closed check alone cannot see this');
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

test('replay: dropped findings are refused', () => { const r = evidence(); r.findings = []; assert.ok(replayCodes(r).includes('replay-mismatch')); });
