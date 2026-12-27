import { describe, expect, it } from 'vitest';
import { enterAr } from '../../shared/xr/ar-session';
import { ArCalibrationFlow, basisIssues, floorCheck, formatM, placementBoundM, type Candidate } from '../../shared/xr/ar-flow';
import { CALIBRATION_FORMAT } from '../../shared/xr/calibration';
import { canonicalJson, sha256 } from '../../shared/playback/targets';
import { type Vec3, round, vec } from '../../shared/xr/space';
import { deepFreeze, scoredSnapshot } from '../../tests/fixtures/playback/three-room';
import { MockXr } from '../../tests/fixtures/xr/mock-xr';

// #385 continuation fixture. Take references A, B, near-B, and checkpoint C; the site is the take
// shifted by (2, 0, 3) with no rotation. Total-station points declared to ±2 mm; the take spans 10 × 8 m.
const prov = { method: 'total-station' as const, by: 'fixture surveyor', at: '2026-12-11T09:00:00Z' };
const cand = (id: string, label: string, take: [number, number, number], extra: Partial<Candidate> = {}): Candidate => {
  const t = vec(...take);
  return { id, label, take: t, site: vec(t.x + 2, t.y, t.z + 3), unit: 'm', provenance: prov, verified: true, accuracy: 0.002, ...extra };
};
const A = cand('A', 'Stage-left pin', [0, 0, 0]);
const B = cand('B', 'Stage-right pin', [6, 0, 0]);
const NEAR = cand('N', 'Centre pin', [1, 0, 0]);
const EXTENT = [vec(0, 0, 0), vec(10, 0, 0), vec(10, 0, 8), vec(0, 0, 8)];
const UP = vec(0, 1, 0);
const flow = (cands: Candidate[] = [A, B, NEAR]) => new ArCalibrationFlow('take-a', cands, EXTENT);
const aligned = () => {
  const f = flow();
  f.select(['A', 'B']);
  f.declare('setting-out', '2026-12-11T09:01:00Z');
  const r = f.solve({ floorNormal: UP, observedAt: '2026-12-11T09:05:00Z', id: 'cal-1' });
  if (!r.ok) throw new Error(r.error);
  f.commit();
  return f;
};
const C = (err = 0) => ({ id: 'C', take: vec(0, 0, 4), site: vec(2 + err, 0, 7), unit: 'm' as const, accuracy: 0.002 });

describe('#385 AR interaction (tasks 61–70; fixtures, mocked XR)', () => {
  it('61: solves into #407\'s calibration result shape, unchanged', () => {
    const cal = aligned().calibration!;
    expect(cal).toMatchObject({ format: CALIBRATION_FORMAT, takeId: 'take-a', frame: 'site-floor/y-up/m', mode: '1:1', id: 'cal-1', supersedes: null });
    expect(cal.references.map((r) => r.id)).toEqual(['A', 'B']);
    expect(round(cal.transform.yaw)).toBe(0);
    expect(cal.transform.translation).toEqual(vec(2, 0, 3));
  });

  it('62/63: a flow is scoped to one take and offers only that take\'s references, two at a time', () => {
    const f = flow();
    expect(f.select(['A', 'Z'])).toEqual([{ id: 'Z', message: 'Z is not a reference point in take take-a' }]);
    expect(f.select(['A', 'A'])).toEqual([{ id: 'A', message: 'Pick two different reference points' }]);
    expect(f.select(['A'])).toEqual([{ id: '', message: 'Pick 1 more reference point' }]);
    expect(f.select(['A', 'B'])).toEqual([]);
    expect(f.selected).toEqual(['A', 'B']);
  });

  it('64: names each missing measurement basis instead of defaulting it', () => {
    const bare: Candidate = { id: 'X', label: 'Door jamb', take: vec(3, 0, 0) };
    expect(basisIssues(bare).map((i) => i.message)).toEqual([
      'Door jamb: no site measurement yet',
      'Door jamb: no unit declared for the site measurement',
      'Door jamb: no record of how or when it was measured',
      'Door jamb: no measurement accuracy declared, so its error cannot be bounded',
      'Door jamb: not yet verified against the survey',
    ]);
    expect(basisIssues({ ...A, provenance: { ...prov, method: 'hit-test' } }).map((i) => i.message)).toEqual(['Stage-left pin: only a hit-test pose, which is not a survey']);
    const f = flow([A, B, { ...B, id: 'B2', accuracy: null }]);
    f.select(['A', 'B2']);
    expect(f.solve({ floorNormal: UP, observedAt: '2026-12-11T09:05:00Z', id: 'c' })).toEqual({ ok: false, error: 'Stage-right pin: no measurement accuracy declared, so its error cannot be bounded' });
  });

  it('65: shows the floor up direction and the declared site units', () => {
    expect(floorCheck(null, 'm')).toEqual({ ok: false, tiltDeg: null, text: 'No floor detected yet; point the device at the floor' });
    expect(floorCheck(UP, 'mm')).toEqual({ ok: true, tiltDeg: 0, text: 'Floor up direction 0.0° from vertical · site units mm, shown in metres' });
    const t = (3 * Math.PI) / 180;
    expect(floorCheck(vec(0, Math.cos(t), Math.sin(t)), null).text).toBe('Floor up direction 3.0° from vertical · site units not declared');
    expect(floorCheck(vec(0, 1, 0.5), 'm').text).toBe('Floor up direction is 26.6° from vertical (limit 10°); find a level floor area · site units m, shown in metres');
    expect(floorCheck(vec(0, -1, 0), 'm').text).toBe('The detected surface faces down; scan the floor, not the ceiling');
    // Millimetre references solve to the same transform; displayed values stay in metres.
    const mm = (c: Candidate): Candidate => ({ ...c, site: vec(c.site!.x * 1000, 0, c.site!.z * 1000), unit: 'mm', accuracy: 2 });
    const f = flow([mm(A), mm(B)]);
    f.select(['A', 'B']);
    const r = f.solve({ floorNormal: UP, observedAt: '2026-12-11T09:05:00Z', id: 'c' });
    expect(r.ok && r.calibration.transform.translation).toEqual(vec(2, 0, 3));
    expect(f.sigmaM()).toBe(0.002);
  });

  it('66: warns before measuring when the anchors are too close for the declared tolerance', () => {
    // Bound at the far corner (10, 0, 8): σ(1 + 2d/L). A–B: L = 6, d = √113 → 0.00909 m. A–N: L = 1, d = √218.25 → 0.0517 m.
    expect(round(placementBoundM(A.take, B.take, 0.002, vec(10, 0, 8)), 5)).toBe(round(0.002 * (1 + (2 * Math.sqrt(113)) / 6), 5));
    const f = flow();
    f.select(['A', 'N']);
    f.declare('setting-out', '2026-12-11T09:01:00Z');
    expect(f.spacingWarning()).toBe('These references are 1.000 m apart. With ±0.002 m measurements the farthest part of the take could be off by about 0.052 m, more than the 0.01 m tolerance for setting-out. Pick references farther apart or measure them more accurately.');
    f.declare('visual-review', '2026-12-11T09:01:00Z');
    expect(f.spacingWarning()).toBeNull();
    f.select(['A', 'B']);
    f.declare('setting-out', '2026-12-11T09:01:00Z');
    expect(f.spacingWarning()).toBeNull();
  });

  it('67/68: absent support or denied tracking opens the 2D plan; nothing is requested until asked', async () => {
    const denied = new MockXr({ refuse: true });
    const f = flow();
    expect(denied.requests).toBe(0); // constructing and using the flow never asks for AR
    f.select(['A', 'B']);
    expect(denied.requests).toBe(0);
    expect(await enterAr(denied)).toEqual({ mode: 'plan', reason: 'AR was not allowed or was cancelled; showing the 2D plan' });
    expect(denied.requests).toBe(1);
    expect(await enterAr(new MockXr({ supported: false }))).toEqual({ mode: 'plan', reason: 'This device does not support AR; showing the 2D plan' });
    expect(f.statusText()).toBe('Not aligned: the 2D plan and take are shown without site placement');
  });

  it('69: reset forgets the device alignment only; the frozen take bytes are unchanged', async () => {
    const take = deepFreeze(scoredSnapshot());
    const before = await sha256(canonicalJson(take));
    const f = aligned();
    expect(f.reset()).toEqual({ kind: 'idle' });
    expect(f.calibration).toBeNull();
    expect(f.selected).toEqual(['A', 'B']); // the chosen references stay; only placement is forgotten
    expect(await sha256(canonicalJson(take))).toBe(before);
  });

  it('70: displayed values carry no more precision than the inputs', () => {
    expect(formatM(0.0123456, 0.002)).toBe('0.012 m ±0.002');
    expect(formatM(0.0123456, 0.01)).toBe('0.01 m ±0.01');
    expect(formatM(0.0123456, 0.05)).toBe('0.01 m ±0.05');
    expect(formatM(0.0123456, null)).toBe('0.01 m (accuracy unknown)');
    // Tape at ±1 cm: the checkpoint is shown to the centimetre.
    const tape = (c: Candidate): Candidate => ({ ...c, provenance: { ...prov, method: 'tape' }, unit: 'cm', site: vec(c.site!.x * 100, 0, c.site!.z * 100), accuracy: 1 });
    const f = flow([tape(A), tape(B)]);
    f.select(['A', 'B']);
    f.declare('visual-review', '2026-12-11T09:01:00Z');
    const r = f.solve({ floorNormal: UP, observedAt: '2026-12-11T09:05:00Z', id: 'c' });
    expect(r.ok).toBe(true);
    f.commit();
    const v = f.measure({ id: 'C', take: vec(0, 0, 4), site: vec(203, 0, 700), unit: 'cm', accuracy: 1 }, 'initial', '2026-12-11T09:06:00Z');
    expect('text' in v && v.text).toBe('Checkpoint: 0.03 m ±0.03, height 0.00 m ±0.03 — within the 0.1 m tolerance');
  });
});

describe('#385 re-alignment (tasks 71–80; fixtures, mocked tracking)', () => {
  it('71/72: initial and post-walk residuals, with orientation recorded apart from translation', () => {
    const f = aligned();
    const i = f.measure(C(0.002), 'initial', '2026-12-11T09:06:00Z');
    const w = f.measure(C(0.004), 'after-walk', '2026-12-11T09:20:00Z');
    expect(['horizontalM' in i && round(i.horizontalM, 6), 'horizontalM' in w && round(w.horizontalM, 6)]).toEqual([0.002, 0.004]);
    expect(round(f.drift()!.driftM, 6)).toBe(0.002);
    // A re-measured baseline turned 1° about A: translation residual is untouched, orientation is its own field.
    const t = Math.PI / 180;
    expect(round(f.measureOrientation(vec(2, 0, 3), vec(2 + 6 * Math.cos(t), 0, 3 + 6 * Math.sin(t)), 'm').deg as number, 9)).toBe(1);
    const rec = f.receipt();
    expect([round(rec.initialCheckpointM!, 6), round(rec.afterWalkCheckpointM!, 6), round(rec.driftM!, 6), round(rec.orientationErrorDeg!, 9)]).toEqual([0.002, 0.004, 0.002, 1]);
  });

  it('73: noisy observations near the threshold are inconclusive, not passed or failed', () => {
    // Uncertainty at C: hypot(0.002 · (1 + 2·5/6), 0.002) = 0.005696 m against the 0.01 m setting-out tolerance.
    const u = Math.hypot(0.002 * (1 + 10 / 6), 0.002);
    const f = aligned();
    const at = (n: number) => `2026-12-11T09:${String(10 + n).padStart(2, '0')}:00Z`;
    const v = [0.004, 0.006, 0.016].map((e, n) => f.measure(C(e), 'initial', at(n)));
    expect(v.map((x) => 'verdict' in x && x.verdict)).toEqual(['pass', 'inconclusive', 'fail']);
    expect(v.map((x) => 'uncertaintyM' in x && round(x.uncertaintyM, 6))).toEqual([round(u, 6), round(u, 6), round(u, 6)]);
    expect('text' in v[1] && v[1].text).toBe('Checkpoint: 0.006 m ±0.006, height 0.000 m ±0.006 — too close to call against the 0.01 m tolerance; measure more accurately to decide');
    expect(f.measure({ ...C(0.004), accuracy: null }, 'initial', at(5))).toEqual({ error: 'The checkpoint or a reference has no declared accuracy, so its result cannot be judged' });
  });

  it('a check never answers for a use declared after it', () => {
    const f = flow();
    f.select(['A', 'B']);
    f.declare('visual-review', '2026-12-11T09:01:00Z');
    f.solve({ floorNormal: UP, observedAt: '2026-12-11T09:05:00Z', id: 'cal-1' });
    f.commit();
    expect(f.measure(C(0.05), 'initial', '2026-12-11T09:06:00Z')).toMatchObject({ verdict: 'pass' });
    f.declare('setting-out', '2026-12-11T09:07:00Z');
    expect(f.receipt()).toMatchObject({ use: 'setting-out', toleranceM: 0.01, initialCheckpointM: null, verdict: null });
    expect(f.measure(C(0.05), 'initial', '2026-12-11T09:08:00Z')).toMatchObject({ verdict: 'fail' });
  });

  it('a checkpoint at the wrong height fails, and the record says by how much', () => {
    const f = aligned(), high = C(0.001);
    const v = f.measure({ ...high, site: vec(high.site.x, 0.375, high.site.z) }, 'initial', '2026-12-11T09:06:00Z');
    expect(v).toMatchObject({ verdict: 'fail', text: expect.stringContaining('height 0.375 m') });
    expect(f.receipt()).toMatchObject({ initialHeightErrorM: 0.375, verdict: 'fail' });
  });

  it('refuses a survey that does not fit the take, in distance or height, and again under a tighter use', () => {
    const typed = (by: Vec3) => {
      const b = { ...B, site: vec(B.site!.x + by.x, B.site!.y + by.y, B.site!.z + by.z) };
      const f = flow([A, b]);
      f.select(['A', 'B']);
      f.declare('visual-review', '2026-12-11T09:01:00Z');
      return { f, r: f.solve({ floorNormal: UP, observedAt: '2026-12-11T09:05:00Z', id: 'cal-1' }) };
    };
    expect(typed(vec(0.5, 0, 0)).r).toEqual({ ok: false, error: expect.stringContaining('6.500 m apart in the survey and 6.000 m apart in the take') });
    expect(typed(vec(0, 0.4, 0)).r).toEqual({ ok: false, error: expect.stringContaining('0.400 m in the survey and 0.000 m in the take') });
    const { f, r } = typed(vec(0, 0.05, 0));
    expect(r.ok).toBe(true);
    f.commit();
    expect(f.receipt().surveyFit).toEqual({ distanceErrorM: 0, heightErrorM: expect.closeTo(0.05, 9) });
    f.declare('setting-out', '2026-12-11T09:06:00Z');
    expect(f.surveyProblem()).toContain('0.050 m in the survey');
    expect(f.measure(C(0), 'initial', '2026-12-11T09:07:00Z')).toEqual({ error: f.surveyProblem() });
  });

  it('allows the survey its own accuracy, and no more', () => {
    // The limit is 0.1 m for visual review plus twice the 0.002 m survey accuracy.
    const fits = (by: number) => {
      const f = flow([A, { ...B, site: vec(B.site!.x + by, B.site!.y, B.site!.z) }]);
      f.select(['A', 'B']);
      f.declare('visual-review', '2026-12-11T09:01:00Z');
      return f.solve({ floorNormal: UP, observedAt: '2026-12-11T09:05:00Z', id: 'cal-1' }).ok;
    };
    expect([fits(0.103), fits(0.105)]).toEqual([true, false]);
  });

  it('will not check with a mark surveyed at the wrong place or height', () => {
    const N = cand('N', 'Centre pin', [1, 0, 0]);
    const f = (site: Vec3) => {
      const it = flow([A, B, { ...N, site }]);
      it.select(['A', 'B']);
      it.declare('visual-review', '2026-12-11T09:01:00Z');
      it.solve({ floorNormal: UP, observedAt: '2026-12-11T09:05:00Z', id: 'cal-1' });
      it.commit();
      return it.checkProblem('N');
    };
    const at = N.site!;
    expect(f(at)).toBeNull();
    expect(f(vec(at.x + 1, at.y, at.z))).toContain('1.000 m from its place');
    expect(f(vec(at.x, at.y + 0.5, at.z))).toContain('0.500 m from its place');
  });

  it('judges a check mark from its own surveyed position too', () => {
    const f = aligned(), p = C(0);
    const v = f.measure({ ...p, survey: { site: vec(p.site.x, p.site.y, p.site.z + 0.05), unit: 'm' } }, 'initial', '2026-12-11T09:06:00Z');
    expect(v).toMatchObject({ verdict: 'fail', surveyM: expect.closeTo(0.05, 9), text: expect.stringContaining('from its surveyed position 0.05') });
    expect(f.receipt()).toMatchObject({ initialCheckpointM: expect.closeTo(0, 9), initialSurveyErrorM: expect.closeTo(0.05, 9), verdict: 'fail' });
  });

  it('drift is how far the check moved, also to the other side of the mark and in height', () => {
    const f = aligned(), side = C(-0.04);
    f.measure(C(0.04), 'initial', '2026-12-11T09:06:00Z');
    f.measure({ ...side, site: vec(side.site.x, 0.06, side.site.z) }, 'after-walk', '2026-12-11T09:20:00Z');
    expect(f.receipt().driftM).toBeCloseTo(0.1, 9);
  });

  it('records the floor tilt that was read, for the alignment in use', () => {
    const f = aligned(), tilted = vec(Math.sin(8 * Math.PI / 180), Math.cos(8 * Math.PI / 180), 0);
    const again = (id: string) => f.solve({ floorNormal: UP, measuredFloor: tilted, observedAt: '2026-12-11T09:06:00Z', id });
    again('cal-2'); f.cancel();
    f.checkFloor(tilted);
    expect(f.receipt().floorTiltDeg).toBe(0);
    again('cal-3'); f.commit();
    expect(f.receipt().floorTiltDeg).toBeCloseTo(8, 9);
    expect(f.solve({ floorNormal: UP, measuredFloor: vec(1, 1, 0), observedAt: '2026-12-11T09:07:00Z', id: 'cal-4' })).toMatchObject({ ok: false });
  });

  it('74: confidence is unavailable until a checkpoint is measured', () => {
    const f = aligned();
    expect(f.confidence()).toEqual({ kind: 'unknown' });
    expect(f.confidenceText()).toBe('Accuracy unknown: measure a checkpoint before relying on positions');
    expect(f.receipt()).toMatchObject({ initialCheckpointM: null, uncertaintyM: null, verdict: null });
  });

  it('75/76/77: tracking loss during alignment is detected, the last state is kept as stale, and recovery asks for realignment', () => {
    const f = flow();
    f.select(['A', 'B']);
    f.declare('layout-check', '2026-12-11T09:01:00Z');
    f.tracking('lost'); // lost while still choosing and solving
    expect(f.solve({ floorNormal: UP, observedAt: '2026-12-11T09:05:00Z', id: 'cal-1' })).toEqual({ ok: false, error: 'Tracking is lost; wait for it to return before calibrating' });
    f.tracking('restored');
    expect(f.solve({ floorNormal: UP, observedAt: '2026-12-11T09:05:00Z', id: 'cal-1' }).ok).toBe(true);
    f.tracking('lost'); // lost between solving and using the draft
    expect(() => f.commit()).toThrow('Tracking is lost; wait for it to return before using the alignment');
    f.tracking('restored');
    f.commit();
    f.tracking('lost'); // lost after alignment
    expect(f.status()).toEqual({ kind: 'stale', lastCalibrationId: 'cal-1', reason: 'Tracking was lost', tracking: 'lost' });
    expect(f.statusText()).toBe('Stale: Tracking was lost. Last alignment cal-1 is shown for reference only.');
    expect(f.measure(C(), 'after-walk', '2026-12-11T09:20:00Z')).toEqual({ error: 'Align before measuring a checkpoint' });
    f.tracking('restored');
    expect(f.status().kind).toBe('stale'); // recovery alone never re-validates
    expect(f.statusText()).toBe('Stale: Tracking was lost. Tracking is back; realign before relying on positions (last alignment cal-1).');
    const again = f.solve({ floorNormal: UP, observedAt: '2026-12-11T09:25:00Z', id: 'cal-2' });
    expect(again.ok && again.calibration.supersedes).toBe('cal-1');
    expect(f.commit()).toEqual({ kind: 'aligned', calibrationId: 'cal-2' });
    expect(f.receipt()).toMatchObject({ calibrationId: 'cal-2', supersedes: 'cal-1', trackingLossEvents: 3, realignments: 1 });
  });

  it('78: cancel drops the draft; the committed calibration and the frozen take are unchanged', async () => {
    const take = deepFreeze(scoredSnapshot());
    const before = await sha256(canonicalJson(take));
    const f = aligned();
    f.solve({ floorNormal: UP, observedAt: '2026-12-11T09:30:00Z', id: 'cal-draft' });
    expect(f.calibration!.id).toBe('cal-draft');
    expect(f.cancel()).toEqual({ kind: 'aligned', calibrationId: 'cal-1' });
    expect(f.calibration!.id).toBe('cal-1');
    expect(await sha256(canonicalJson(take))).toBe(before);
    const fresh = flow();
    fresh.select(['A', 'B']);
    fresh.solve({ floorNormal: UP, observedAt: '2026-12-11T09:05:00Z', id: 'x' });
    expect(fresh.cancel()).toEqual({ kind: 'idle' });
    expect(fresh.calibration).toBeNull();
  });

  it('79: selecting another take clears the stale calibration and its measurements', () => {
    const f = aligned();
    f.measure(C(0.002), 'initial', '2026-12-11T09:06:00Z');
    f.tracking('lost');
    f.switchTake('take-b', [cand('P', 'Pillar', [0, 0, 0]), cand('Q', 'Wall corner', [5, 0, 0])]);
    expect(f.takeId).toBe('take-b');
    expect([f.status(), f.calibration, f.selected, f.declaration]).toEqual([{ kind: 'idle' }, null, [], null]);
    expect(f.select(['A', 'B'])).toEqual([{ id: 'A', message: 'A is not a reference point in take take-b' }, { id: 'B', message: 'B is not a reference point in take take-b' }]);
    expect(f.receipt()).toMatchObject({ takeId: 'take-b', calibrationId: null, initialCheckpointM: null, trackingLossEvents: 0 });
  });

  it('80: the physical AR receipt fields for S12 stay null and "fixture" until a person observes them', () => {
    const f = aligned();
    f.measure(C(0.002), 'initial', '2026-12-11T09:06:00Z');
    const r = f.receipt();
    expect(Object.keys(r)).toEqual([
      'format', 'kind', 'takeId', 'calibrationId', 'supersedes', 'references', 'use', 'toleranceM', 'declaredAt', 'floorTiltDeg',
      'marks', 'surveyFit', 'initialCheckpointM', 'afterWalkCheckpointM', 'initialHeightErrorM', 'afterWalkHeightErrorM', 'initialSurveyErrorM', 'afterWalkSurveyErrorM', 'driftM', 'orientationErrorDeg', 'uncertaintyM', 'verdict',
      'trackingLossEvents', 'realignments', 'device', 'browser', 'operator', 'observedAt', 'captureRef',
    ]);
    expect(r).toMatchObject({ format: 'scenographist.ar-receipt/2', kind: 'fixture', use: 'setting-out', toleranceM: 0.01, floorTiltDeg: 0, verdict: 'pass', device: null, operator: null, observedAt: null, captureRef: null });
    expect(r.references).toEqual([{ id: 'A', method: 'total-station', unit: 'm', accuracyM: 0.002 }, { id: 'B', method: 'total-station', unit: 'm', accuracyM: 0.002 }]);
    // A device name alone is not an observation; operator and time are required too.
    expect(f.receipt({ device: 'named headset' }).kind).toBe('fixture');
    expect(f.receipt({ device: 'named phone', operator: 'S12', observedAt: '2026-12-12T10:00:00Z' }).kind).toBe('device');
  });
});
