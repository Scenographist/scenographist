import { describe, expect, it } from 'vitest';
import { enterAr, HitReader } from '../../shared/xr/ar-session';
import {
  baselineOrientationErrorDeg, checkpoint, confidenceText, declareTolerance, driftReport, judge, onTracking, place, realign, solveCalibration,
  unfilledDeviceRecord, type CheckpointResult, type SurveyedReference,
} from '../../shared/xr/calibration';
import { canonicalJson, sha256 } from '../../shared/playback/targets';
import { round, roundVec, vec } from '../../shared/xr/space';
import { deepFreeze, scoredSnapshot } from '../../tests/fixtures/playback/three-room';
import { MockXr } from '../../tests/fixtures/xr/mock-xr';

const surveyed = { method: 'total-station' as const, by: 'fixture surveyor', at: '2026-12-11T09:00:00Z' };
const ref = (id: string, take: [number, number, number], site: [number, number, number], extra: Partial<SurveyedReference> = {}): SurveyedReference =>
  ({ id, take: vec(...take), site: vec(...site), unit: 'm', provenance: surveyed, verified: true, ...extra });
// #385 fixture: A=(0,0,0), B=(1,0,0), C=(0,0,1); yaw 0, translation (2,0,3).
const A = ref('A', [0, 0, 0], [2, 0, 3]);
const B = ref('B', [1, 0, 0], [3, 0, 3]);
const solve = (references: SurveyedReference[], more: object = {}) => solveCalibration({ takeId: 'take-a', id: 'cal-1', observedAt: '2026-12-11T09:05:00Z', references, ...more });
const ok = (r: ReturnType<typeof solve>) => { if (!r.ok) throw new Error(r.error); return r.calibration; };

describe('#385 calibrated AR (fixture maths; no device)', () => {
  it('falls back to the 2D plan without WebXR, without AR support, or when refused', async () => {
    expect(await enterAr(null)).toEqual({ mode: 'plan', reason: 'This browser has no WebXR; showing the 2D plan' });
    expect(await enterAr(new MockXr({ supported: false }))).toEqual({ mode: 'plan', reason: 'This device does not support AR; showing the 2D plan' });
    expect(await enterAr(new MockXr({ refuse: true }))).toEqual({ mode: 'plan', reason: 'AR was not allowed or was cancelled; showing the 2D plan' });
    expect((await enterAr(new MockXr())).mode).toBe('ar');
  });

  it('records two surveyed references with units and provenance, and solves the fixture transform', () => {
    const cal = ok(solve([A, B]));
    expect(cal).toMatchObject({ format: 'scenographist.ar-calibration/1', takeId: 'take-a', frame: 'site-floor/y-up/m', mode: '1:1', observedAt: '2026-12-11T09:05:00Z' });
    expect(cal.references.map((r) => [r.id, r.unit, r.provenance.method])).toEqual([['A', 'm', 'total-station'], ['B', 'm', 'total-station']]);
    expect(round(cal.transform.yaw)).toBe(0);
    expect(roundVec(cal.transform.translation)).toEqual(vec(2, 0, 3));
    expect([A, B, ref('C', [0, 0, 1], [0, 0, 0])].map((r) => roundVec(place(cal, r.take)))).toEqual([vec(2, 0, 3), vec(3, 0, 3), vec(2, 0, 4)]);
    // Millimetre survey units give the same transform.
    const mm = ok(solve([ref('A', [0, 0, 0], [2000, 0, 3000], { unit: 'mm' }), ref('B', [1, 0, 0], [3000, 0, 3000], { unit: 'mm' })]));
    expect(roundVec(mm.transform.translation)).toEqual(vec(2, 0, 3));
  });

  it('rejects coincident, near-vertical, unverified and hit-test-only anchors with a retry instruction', () => {
    expect(solve([A, ref('B', [0.1, 0, 0], [2.1, 0, 3])])).toEqual({ ok: false, error: 'The two take references are too close together (under 0.5 m). Pick points at least 0.5 m apart and measure again.' });
    expect(solve([A, ref('B', [0, 2, 0.1], [2, 2, 3.1])])).toEqual({ ok: false, error: 'The take baseline is nearly vertical, so it cannot set the floor heading. Pick two points at similar heights and measure again.' });
    expect(solve([A, { ...B, verified: false }])).toEqual({ ok: false, error: 'Reference B has not been verified against the survey. Confirm it, then calibrate.' });
    expect(solve([A, { ...B, provenance: { ...surveyed, method: 'hit-test' } }])).toEqual({ ok: false, error: 'Reference B is only a hit-test pose, which proves no survey accuracy. Measure it with a survey method.' });
    expect(solve([A])).toEqual({ ok: false, error: 'Calibration needs exactly two surveyed references; use a third only as a checkpoint' });
  });

  it('takes up from the floor normal and the heading from the baseline projected onto the floor', () => {
    // Site rotated 90° (B measured along -Z) and the floor normal tilted 3° about X.
    const t = (3 * Math.PI) / 180;
    const n = vec(0, Math.cos(t), Math.sin(t));
    const cal = ok(solve([ref('A', [0, 0, 0], [0, 0, 0]), ref('B', [1, 0, 0], [0, Math.sin(t), -Math.cos(t)])], { floorNormal: n }));
    expect(round(cal.transform.yaw, 9)).toBe(round(Math.PI / 2, 9));
    expect(round(cal.residuals.baselineLengthM, 9)).toBe(0);
    expect(solve([A, B], { floorNormal: vec(0, 1, 0.5) })).toEqual({ ok: false, error: 'The detected floor is tilted 26.6°; find a level floor area and scan again' });
  });

  it('levels the checkpoints and re-measured baselines in the same coordinate frame', () => {
    const t = 8 * Math.PI / 180;
    const raw = (x: number, z: number): [number, number, number] => [x, -z * Math.sin(t), z * Math.cos(t)];
    const a = raw(2, 3), b = raw(3, 4);
    const cal = ok(solve([ref("A", [0, 0, 0], a), ref("B", [1, 0, 1], b)], {
      floorNormal: vec(0, Math.cos(t), Math.sin(t)),
    }));
    const measured = checkpoint(cal, { id: "C", take: vec(0, 0, 1), site: vec(...raw(2, 4)), unit: "m" });
    expect(measured).toMatchObject({ horizontalM: expect.closeTo(0, 10), verticalM: expect.closeTo(0, 10) });
    expect(baselineOrientationErrorDeg(cal, vec(...a), vec(...b))).toBeCloseTo(0, 10);
  });

  it('refuses unusable normals, re-labelled controls and invalid observations', () => {
    for (const floorNormal of [vec(0, 0, 0), vec(NaN, 1, 0), vec(0, Infinity, 0)]) {
      expect(solve([A, B], { floorNormal })).toEqual({ ok: false, error: expect.stringMatching(/floor normal/) });
    }
    const cal = ok(solve([A, B]));
    expect(checkpoint(cal, { id: "renamed-A", take: A.take, site: A.site, unit: "m" })).toHaveProperty("error");
    expect(checkpoint(cal, { id: "C", take: vec(0, 0, 1), site: vec(0, NaN, 1), unit: "m" })).toHaveProperty("error");
    expect(judge(declareTolerance("layout-check", "invalid"), { id: "C", horizontalM: 0, verticalM: 0 }, "also invalid")).toHaveProperty("error");
  });

  it('checks the 1 m fixture: baseline length residual and the independent checkpoint residual', () => {
    const cal = ok(solve([A, ref('B', [1, 0, 0], [3.004, 0, 3])]));
    expect(round(cal.residuals.baselineLengthM, 6)).toBe(0.004);
    const exact = checkpoint(ok(solve([A, B])), { id: 'C', take: vec(0, 0, 1), site: vec(2.03, 0, 4.04), unit: 'm' }) as CheckpointResult;
    expect(round(exact.horizontalM, 9)).toBe(0.05);
    expect(checkpoint(cal, { id: 'A', take: A.take, site: A.site, unit: 'm' })).toEqual({ error: 'A checkpoint must be independent of the two calibration references' });
  });

  it('shows unknown confidence differently from a measured error', () => {
    expect(confidenceText({ kind: 'unknown' })).toBe('Accuracy unknown: measure a checkpoint before relying on positions');
    expect(confidenceText({ kind: 'measured', checkpointM: 0.05, at: '09:10' })).toBe('Measured 50 mm at the checkpoint (09:10)');
    expect(confidenceText({ kind: 'measured', checkpointM: 0, at: '09:10' })).not.toMatch(/unknown/i);
  });

  it('reports initial and post-walk errors, drift and baseline orientation error', () => {
    const cal = ok(solve([A, B]));
    const at = (site: [number, number, number]) => checkpoint(cal, { id: 'C', take: vec(0, 0, 1), site: vec(...site), unit: 'm' }) as CheckpointResult;
    const d = driftReport(at([2.03, 0, 4.04]), at([2.06, 0, 4.08]));
    expect([round(d.initialM, 9), round(d.afterWalkM, 9), round(d.driftM, 9)]).toEqual([0.05, 0.1, 0.05]);
    expect(round(baselineOrientationErrorDeg(cal, vec(2, 0, 3), vec(3, 0, 3 + Math.tan(Math.PI / 180))), 6)).toBe(1);
  });

  it('needs realignment after tracking loss or restart; restored tracking alone is not enough', () => {
    const cal = ok(solve([A, B]));
    let a = realign({ state: 'unaligned' }, cal);
    a = onTracking(a, 'lost');
    expect(a).toEqual({ state: 'needs-realignment', lastCalibrationId: 'cal-1', reason: 'Tracking was lost' });
    expect(onTracking(a, 'restored')).toBe(a);
    expect(onTracking(realign(a, cal), 'restarted')).toEqual({ state: 'needs-realignment', lastCalibrationId: 'cal-1', reason: 'The device restarted the session' });
  });

  it('recalibration is a new observation and never mutates the take', async () => {
    const take = deepFreeze(scoredSnapshot());
    const before = await sha256(canonicalJson(take));
    const first = ok(solve([A, B]));
    const second = ok(solveCalibration({ takeId: 'take-a', id: 'cal-2', supersedes: first.id, observedAt: '2026-12-11T10:00:00Z', references: [A, ref('B', [1, 0, 0], [3, 0, 3.02])] }));
    expect(second.supersedes).toBe('cal-1');
    expect(first.transform.yaw).toBe(0); // the earlier record is untouched
    expect(await sha256(canonicalJson(take))).toBe(before);
    // Hit results are read only inside a frame; empty results ask for manual placement.
    const reader = new HitReader('src', 'space');
    expect(reader.placement()).toEqual({ kind: 'manual', reason: 'No active XR frame: hit results are not available outside a frame' });
    reader.begin({ getHitTestResults: () => [] });
    expect(reader.placement()).toEqual({ kind: 'manual', reason: 'No floor found here: place the origin manually' });
    reader.begin({ getHitTestResults: () => [{ getPose: () => ({ transform: { position: { x: 1, y: 0, z: 2 } } }) }] });
    expect(reader.placement()).toEqual({ kind: 'hit', position: { x: 1, y: 0, z: 2 } });
    reader.end();
    expect(reader.placement().kind).toBe('manual');
  });

  it('judges against a tolerance declared before measuring, and leaves named-device results pending', () => {
    const declared = declareTolerance('layout-check', '2026-12-11T08:00:00Z');
    expect(declared.toleranceM).toBe(0.05);
    const c: CheckpointResult = { id: 'C', horizontalM: 0.05, verticalM: 0 };
    expect(judge(declared, c, '2026-12-11T09:10:00Z')).toEqual({ pass: true });
    expect(judge(declareTolerance('setting-out', '2026-12-11T08:00:00Z'), c, '2026-12-11T09:10:00Z')).toEqual({ pass: false });
    expect(judge(declareTolerance('visual-review', '2026-12-11T09:30:00Z'), c, '2026-12-11T09:10:00Z')).toEqual({ error: 'Declare the tolerance before measuring' });
    const rec = unfilledDeviceRecord();
    expect(rec.status).toBe('pending');
    expect(Object.entries(rec).filter(([k]) => k !== 'status').every(([, v]) => v === null)).toBe(true);
  });
});
