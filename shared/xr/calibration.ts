/**
 * X2 (#385): calibrated on-site AR for a frozen take.
 *
 * A calibration is a separate observation tied to a take ID. It never edits
 * the take. Two surveyed references with units and provenance fix a 1:1
 * floor transform: up comes from the floor normal, and the reference baseline
 * projected onto the floor gives yaw and translation. An independent third
 * checkpoint gives the residual. Until a checkpoint is measured, confidence is
 * "unknown", which is shown differently from a measured error. Pure maths and
 * records only: no camera, location or device access.
 */
import { horizontal, length, rotateY, sub, vec, wrapAngle, type Vec3 } from "./space";

export const CALIBRATION_FORMAT = "scenographist.ar-calibration/1" as const;
export type Unit = "m" | "cm" | "mm" | "ft" | "in";
const PER_METRE: Record<Unit, number> = { m: 1, cm: 100, mm: 1000, ft: 1 / 0.3048, in: 1 / 0.0254 };
export const toMetres = (v: Vec3, unit: Unit): Vec3 => vec(v.x / PER_METRE[unit], v.y / PER_METRE[unit], v.z / PER_METRE[unit]);

/** How a site point was measured. A hit-test pose alone is not a survey. */
export type Method = "total-station" | "laser-measure" | "tape" | "drawing" | "hit-test";
export interface Provenance { method: Method; by: string | null; at: string; note?: string }
export interface SurveyedReference {
  id: string;
  /** The point in the take, metres. */
  take: Vec3;
  /** The same point as measured on site, in `unit`, in the device's floor frame. */
  site: Vec3;
  unit: Unit;
  provenance: Provenance;
  /** A person confirmed the site point against the survey. */
  verified: boolean;
}

export interface Calibration {
  format: typeof CALIBRATION_FORMAT;
  takeId: string;
  /** Floor frame: origin on the floor, +Y along the measured floor normal, metres. */
  frame: "site-floor/y-up/m";
  mode: "1:1";
  transform: { yaw: number; translation: Vec3 };
  references: SurveyedReference[];
  residuals: { baselineLengthM: number };
  floorNormal: Vec3;
  observedAt: string;
  /** Superseded calibrations stay on record; the take is never rewritten. */
  supersedes: string | null;
  id: string;
}

export type Solve = { ok: true; calibration: Calibration } | { ok: false; error: string };

const MIN_BASELINE_M = 0.5;
export const MAX_FLOOR_TILT_DEG = 10;
const MAX_BASELINE_SLOPE_DEG = 30;
const deg = (r: number) => (r * 180) / Math.PI;

/** Remove the component along `n`, keeping a vector in the floor plane. */
function onFloor(v: Vec3, n: Vec3): Vec3 {
  const d = v.x * n.x + v.y * n.y + v.z * n.z;
  return vec(v.x - d * n.x, v.y - d * n.y, v.z - d * n.z);
}
const unit = (v: Vec3) => { const l = length(v); return vec(v.x / l, v.y / l, v.z / l); };
export const finitePoint = (p: Vec3) => [p.x, p.y, p.z].every(Number.isFinite);
const knownUnit = (unit: Unit) => Object.prototype.hasOwnProperty.call(PER_METRE, unit);

function baselineProblem(a: Vec3, b: Vec3, where: string): string | null {
  const d = sub(b, a), run = Math.hypot(d.x, d.z);
  if (length(d) < MIN_BASELINE_M) return `The two ${where} references are too close together (under ${MIN_BASELINE_M} m). Pick points at least ${MIN_BASELINE_M} m apart and measure again.`;
  if (deg(Math.atan2(Math.abs(d.y), run)) > MAX_BASELINE_SLOPE_DEG) return `The ${where} baseline is nearly vertical, so it cannot set the floor heading. Pick two points at similar heights and measure again.`;
  return null;
}

/**
 * Fix the floor transform from exactly two surveyed references. Refuses
 * unverified or hit-test-only anchors, coincident points, near-vertical
 * baselines and a tilted floor, each with a retry instruction.
 */
export function solveCalibration(input: { takeId: string; references: SurveyedReference[]; floorNormal?: Vec3; observedAt: string; supersedes?: string | null; id: string }): Solve {
  const refs = input.references;
  if (refs.length !== 2) return { ok: false, error: "Calibration needs exactly two surveyed references; use a third only as a checkpoint" };
  if (refs[0].id === refs[1].id) return { ok: false, error: "Choose two distinct surveyed references" };
  for (const r of refs) {
    if (r.provenance.method === "hit-test") return { ok: false, error: `Reference ${r.id} is only a hit-test pose, which proves no survey accuracy. Measure it with a survey method.` };
    if (!r.verified) return { ok: false, error: `Reference ${r.id} has not been verified against the survey. Confirm it, then calibrate.` };
    if (![r.take, r.site].every(finitePoint) || !knownUnit(r.unit)) return { ok: false, error: `Reference ${r.id} has a missing coordinate or unknown unit` };
  }
  const normal = input.floorNormal ?? vec(0, 1, 0);
  const normalLength = length(normal);
  if (!finitePoint(normal) || !Number.isFinite(normalLength) || normalLength <= 1e-12) {
    return { ok: false, error: "No usable floor normal; find a level floor area and scan again" };
  }
  const n = unit(normal);
  const tilt = deg(Math.acos(Math.min(1, Math.abs(n.y))));
  if (n.y <= 0 || tilt > MAX_FLOOR_TILT_DEG) return { ok: false, error: `The detected floor is tilted ${tilt.toFixed(1)}°; find a level floor area and scan again` };
  const [a, b] = refs;
  const sa = toMetres(a.site, a.unit), sb = toMetres(b.site, b.unit);
  // Express the site baseline in a level frame (rotate the measured normal onto +Y), then solve the yaw.
  const level = levelFrame(n);
  const la = level(sa), lb = level(sb);
  const problem = baselineProblem(a.take, b.take, "take") ?? baselineProblem(la, lb, "site");
  if (problem) return { ok: false, error: problem };
  const takeDir = onFloor(sub(b.take, a.take), vec(0, 1, 0)), siteDir = onFloor(sub(lb, la), vec(0, 1, 0));
  const yaw = wrapAngle(Math.atan2(-siteDir.x, -siteDir.z) - Math.atan2(-takeDir.x, -takeDir.z));
  const r = rotateY(a.take, yaw);
  const translation = vec(la.x - r.x, la.y - r.y, la.z - r.z);
  return { ok: true, calibration: {
    format: CALIBRATION_FORMAT, id: input.id, takeId: input.takeId, frame: "site-floor/y-up/m", mode: "1:1", transform: { yaw, translation },
    references: refs.map((x) => ({ ...x, take: { ...x.take }, site: { ...x.site }, provenance: { ...x.provenance } })),
    residuals: { baselineLengthM: Math.abs(horizontal(lb, la) - horizontal(b.take, a.take)) },
    floorNormal: n, observedAt: input.observedAt, supersedes: input.supersedes ?? null,
  } };
}

/** Rotation taking unit normal n onto +Y (Rodrigues), as a point map. */
function levelFrame(n: Vec3) {
  const axis = vec(-n.z, 0, n.x); // n × +Y
  const s = length(axis), c = n.y;
  if (s < 1e-12) return (p: Vec3) => p;
  const k = vec(axis.x / s, 0, axis.z / s);
  return (p: Vec3) => {
    const dot = k.x * p.x + k.z * p.z;
    const cross = vec(k.y * p.z - k.z * p.y, k.z * p.x - k.x * p.z, k.x * p.y - k.y * p.x);
    return vec(p.x * c + cross.x * s + k.x * dot * (1 - c), p.y * c + cross.y * s + k.y * dot * (1 - c), p.z * c + cross.z * s + k.z * dot * (1 - c));
  };
}

/** A surveyed site point in the calibration's frame (metres, level floor frame). */
export const surveyed = (cal: Calibration, point: { site: Vec3; unit: Unit }): Vec3 => levelFrame(cal.floorNormal)(toMetres(point.site, point.unit));

/** How far the survey and the take disagree about the two references, in distance and in height. */
export function surveyFit(cal: Calibration) {
  const [a, b] = cal.references, [sa, sb] = cal.references.map((r) => surveyed(cal, r));
  const between = { surveyM: horizontal(sa, sb), takeM: horizontal(a.take, b.take) }, rise = { surveyM: sb.y - sa.y, takeM: b.take.y - a.take.y };
  return { between, rise, distanceErrorM: Math.abs(between.surveyM - between.takeM), heightErrorM: Math.abs(rise.surveyM - rise.takeM) };
}

/** A take point placed on site by the calibration (metres, level floor frame). */
export function place(cal: Calibration, take: Vec3): Vec3 {
  const r = rotateY(take, cal.transform.yaw);
  return vec(r.x + cal.transform.translation.x, r.y + cal.transform.translation.y, r.z + cal.transform.translation.z);
}

export interface CheckpointResult { id: string; horizontalM: number; verticalM: number }
/** Error at an independent checkpoint (not one of the two references). */
export function checkpoint(cal: Calibration, point: { id: string; take: Vec3; site: Vec3; unit: Unit }): CheckpointResult | { error: string } {
  if (!finitePoint(point.take) || !finitePoint(point.site) || !knownUnit(point.unit)) return { error: "Checkpoint coordinates and units must be known" };
  if (cal.references.some((r) => r.id === point.id || length(sub(r.take, point.take)) <= 1e-9)) {
    return { error: "A checkpoint must be independent of the two calibration references" };
  }
  const expected = place(cal, point.take), measured = levelFrame(cal.floorNormal)(toMetres(point.site, point.unit));
  return { id: point.id, horizontalM: horizontal(expected, measured), verticalM: Math.abs(expected.y - measured.y) };
}

/** Heading error of the placed baseline against a re-measured baseline, in degrees. */
export function baselineOrientationErrorDeg(cal: Calibration, a: Vec3, b: Vec3) {
  const [ra, rb] = cal.references;
  const pa = place(cal, ra.take), pb = place(cal, rb.take);
  const level = levelFrame(cal.floorNormal), la = level(a), lb = level(b);
  const want = Math.atan2(pb.z - pa.z, pb.x - pa.x), got = Math.atan2(lb.z - la.z, lb.x - la.x);
  return Math.abs(deg(wrapAngle(got - want)));
}

/** Confidence as shown: "unknown" until a checkpoint is measured, never presented as a small error. */
export type Confidence = { kind: "unknown" } | { kind: "measured"; checkpointM: number; at: string };
export function confidenceText(c: Confidence) {
  return c.kind === "unknown" ? "Accuracy unknown: measure a checkpoint before relying on positions"
    : `Measured ${Math.round(c.checkpointM * 1000)} mm at the checkpoint (${c.at})`;
}

/** Initial and post-walk errors at the same checkpoint: drift is the change. */
export function driftReport(initial: CheckpointResult, afterWalk: CheckpointResult) {
  return { initialM: initial.horizontalM, afterWalkM: afterWalk.horizontalM, driftM: afterWalk.horizontalM - initial.horizontalM };
}

/** Alignment through tracking: a loss invalidates the placement until it is realigned. */
export type Alignment = { state: "unaligned" } | { state: "aligned"; calibrationId: string } | { state: "needs-realignment"; lastCalibrationId: string; reason: string };
export function onTracking(a: Alignment, event: "lost" | "restored" | "restarted"): Alignment {
  if (a.state === "aligned" && event !== "restored") return { state: "needs-realignment", lastCalibrationId: a.calibrationId, reason: event === "lost" ? "Tracking was lost" : "The device restarted the session" };
  return a; // restoring tracking alone never re-validates an old alignment
}
export function realign(a: Alignment, cal: Calibration): Alignment { return { state: "aligned", calibrationId: cal.id }; }

/** Tolerances for the intended use, declared before measuring. */
export const TOLERANCES = { "visual-review": 0.10, "layout-check": 0.05, "setting-out": 0.01 } as const;
export type Use = keyof typeof TOLERANCES;
export interface Declared { use: Use; toleranceM: number; declaredAt: string }
export function declareTolerance(use: Use, declaredAt: string): Declared { return { use, toleranceM: TOLERANCES[use], declaredAt }; }
export function judge(d: Declared, result: CheckpointResult, measuredAt: string): { pass: boolean } | { error: string } {
  if (!(Date.parse(measuredAt) > Date.parse(d.declaredAt))) return { error: "Declare the tolerance before measuring" };
  if (!Number.isFinite(result.horizontalM) || result.horizontalM < 0) return { error: "Checkpoint error must be a finite distance" };
  return { pass: result.horizontalM <= d.toleranceM + 1e-9 };
}

/** What a run on a named AR device must record; pending, with null fields, until observed. */
export interface DeviceRecord {
  status: "pending" | "observed"; device: string | null; browser: string | null; use: Use | null; toleranceM: number | null;
  checkpointErrorM: number | null; baselineOrientationErrorDeg: number | null; postWalkDriftM: number | null; trackingLossEvents: number | null; recalibrated: boolean | null;
}
export function unfilledDeviceRecord(): DeviceRecord {
  return { status: "pending", device: null, browser: null, use: null, toleranceM: null, checkpointErrorM: null, baselineOrientationErrorDeg: null, postWalkDriftM: null, trackingLossEvents: null, recalibrated: null };
}
