/**
 * #385 AR interaction and re-alignment, on #407's calibration result shape.
 *
 * One flow per take. It reads the take's known reference points, never writes
 * the take, and keeps each calibration as a separate observation. Accuracy is
 * carried from the inputs: a reference without a declared measurement accuracy
 * has no basis, and every displayed distance is rounded to what the inputs can
 * support. Pure state and maths: no camera, location or device access.
 */
import {
  baselineOrientationErrorDeg, checkpoint, confidenceText, declareTolerance, finitePoint, onTracking, realign as markRealigned, solveCalibration, surveyFit, surveyed, toMetres,
  TOLERANCES, type Alignment, type Calibration, type CheckpointResult, type Confidence, type Declared, type SurveyedReference, type Unit, type Use,
} from "./calibration";
import { horizontal, length, vec, type Vec3 } from "./space";

/** A known reference point offered for calibration. `accuracy` is ± in `unit`, as declared by whoever measured it. */
export interface Candidate extends Partial<Omit<SurveyedReference, "id" | "take">> { id: string; label: string; take: Vec3; accuracy?: number | null }

export interface BasisIssue { id: string; message: string }
/** What stops a candidate from being a measured reference. Missing data is named, never defaulted. */
export function basisIssues(c: Candidate): BasisIssue[] {
  const out: BasisIssue[] = [];
  const say = (message: string) => out.push({ id: c.id, message: `${c.label}: ${message}` });
  if (!c.site) say("no site measurement yet");
  if (!c.unit) say("no unit declared for the site measurement");
  if (!c.provenance) say("no record of how or when it was measured");
  else if (c.provenance.method === "hit-test") say("only a hit-test pose, which is not a survey");
  if (c.accuracy == null || !Number.isFinite(c.accuracy) || !(c.accuracy > 0)) say("no measurement accuracy declared, so its error cannot be bounded");
  if (c.verified !== true) say("not yet verified against the survey");
  return out;
}
/** A length given in `unit`, in metres. */
const inMetres = (v: number, unit: Unit) => toMetres(vec(v, 0, 0), unit).x;
const accuracyM = (c: Candidate) => (c.accuracy && c.unit ? inMetres(c.accuracy, c.unit) : null);

/** Decimal places supported by an accuracy in metres: 0.01 → 2, 0.002 → 3, 0.05 → 2. */
export function placesFor(accM: number) { return Math.max(0, Math.min(4, Math.ceil(-Math.log10(accM) - 1e-9))); }
/** A distance shown no more precisely than its inputs. */
export function formatM(valueM: number, accM: number | null) {
  if (accM == null) return `${valueM.toFixed(2)} m (accuracy unknown)`;
  const p = placesFor(accM);
  return `${valueM.toFixed(p)} m ±${accM.toFixed(p)}`;
}

/**
 * First-order bound on the placement error at `p` from two references measured to ±σ
 * over a horizontal baseline L: σ for the translation plus the heading error (≈2σ/L)
 * swung over the distance from the baseline midpoint.
 */
export function placementBoundM(a: Vec3, b: Vec3, sigmaM: number, p: Vec3) {
  const L = horizontal(a, b), mid = vec((a.x + b.x) / 2, 0, (a.z + b.z) / 2);
  return sigmaM * (1 + (2 * horizontal(mid, p)) / L);
}

export type Verdict = "pass" | "fail" | "inconclusive";
export interface CheckpointView extends CheckpointResult { phase: "initial" | "after-walk"; uncertaintyM: number; verdict: Verdict; text: string; /** From the mark's own surveyed position, the worse of floor and height. Null without one. */ surveyM: number | null }

export type FloorCheck = { ok: true; tiltDeg: number; text: string } | { ok: false; tiltDeg: number | null; text: string };
export function floorCheck(normal: Vec3 | null | undefined, unit: Unit | null): FloorCheck {
  if (!normal || !finitePoint(normal) || !Number.isFinite(length(normal)) || length(normal) <= 1e-12) {
    return { ok: false, tiltDeg: null, text: "No floor detected yet; point the device at the floor" };
  }
  const n = vec(normal.x / length(normal), normal.y / length(normal), normal.z / length(normal));
  const tilt = (Math.acos(Math.min(1, Math.abs(n.y))) * 180) / Math.PI;
  if (n.y <= 0) return { ok: false, tiltDeg: tilt, text: "The detected surface faces down; scan the floor, not the ceiling" };
  const units = unit ? `site units ${unit}, shown in metres` : "site units not declared";
  if (tilt > 10) return { ok: false, tiltDeg: tilt, text: `Floor up direction is ${tilt.toFixed(1)}° from vertical (limit 10°); find a level floor area · ${units}` };
  return { ok: true, tiltDeg: tilt, text: `Floor up direction ${tilt.toFixed(1)}° from vertical · ${units}` };
}

export type Status =
  | { kind: "idle" }
  | { kind: "aligned"; calibrationId: string }
  /** The last calibration is kept for reference but labelled stale; nothing is placed from it. */
  | { kind: "stale"; lastCalibrationId: string; reason: string; tracking: "lost" | "restored" };

export interface ArReceipt {
  format: "scenographist.ar-receipt/2";
  kind: "fixture" | "device";
  takeId: string;
  calibrationId: string | null;
  supersedes: string | null;
  references: { id: string; method: string | null; unit: Unit | null; accuracyM: number | null }[];
  use: Use | null; toleranceM: number | null; declaredAt: string | null;
  floorTiltDeg: number | null;
  /** How well the two pointed marks agree with the survey, or null when they were not pointed at. */
  marks: { distanceErrorM: number; heightErrorM: number; /** How closely the ring could be held on a mark. */ pointingM: number } | null;
  /** How far the survey and the take disagree about those two marks. */
  surveyFit: { distanceErrorM: number; heightErrorM: number } | null;
  /** Translation error at the independent checkpoint, before and after the walk. */
  initialCheckpointM: number | null; afterWalkCheckpointM: number | null;
  initialHeightErrorM: number | null; afterWalkHeightErrorM: number | null;
  /** From the check mark's own surveyed position. */
  initialSurveyErrorM: number | null; afterWalkSurveyErrorM: number | null;
  /** How far the checkpoint moved between the two checks, in any direction. */
  driftM: number | null;
  /** Heading error of the re-measured baseline, recorded separately from translation. */
  orientationErrorDeg: number | null;
  uncertaintyM: number | null; verdict: Verdict | null;
  trackingLossEvents: number; realignments: number;
  device: string | null; browser: string | null; operator: string | null; observedAt: string | null; captureRef: string | null;
}

export class ArCalibrationFlow {
  private picked: string[] = [];
  private declared: Declared | null = null;
  private cal: Calibration | null = null;
  private committed: Calibration | null = null;
  private alignment: Alignment = { state: "unaligned" };
  private trackingNow: "tracking" | "lost" = "tracking";
  private checkpoints: Partial<Record<"initial" | "after-walk", CheckpointView>> = {};
  private orientationDeg: number | null = null;
  /** Where the checkpoint was measured, in site metres. */
  private at: Partial<Record<"initial" | "after-walk", Vec3>> = {};
  /** Tilt read when the draft was solved, and the one the alignment in use was made from. */
  private draftTilt: number | null = null;
  private floorTilt: number | null = null;
  private losses = 0;
  private realignments = 0;

  constructor(private take: string, private candidates: Candidate[], private extent: Vec3[] = []) {}

  get takeId() { return this.take; }
  get selected() { return [...this.picked]; }
  get calibration() { return this.cal; }
  get draft() { return this.cal === this.committed ? null : this.cal; }
  get committedCalibration() { return this.committed; }
  get declaration() { return this.declared; }

  /** Switch to another take: everything measured for the previous take is dropped. */
  switchTake(takeId: string, candidates: Candidate[], extent: Vec3[] = []) {
    Object.assign(this, new ArCalibrationFlow(takeId, candidates, extent));
  }

  /** Choose exactly two known references. Returns the reasons they cannot be used yet. */
  select(ids: string[]): BasisIssue[] {
    const unknown = ids.filter((id) => !this.candidates.some((c) => c.id === id));
    if (unknown.length) return unknown.map((id) => ({ id, message: `${id} is not a reference point in take ${this.take}` }));
    if (new Set(ids).size !== ids.length) return [{ id: ids[0], message: "Pick two different reference points" }];
    this.picked = ids.slice(0, 2);
    return this.issues();
  }
  issues(): BasisIssue[] {
    const out = this.picked.flatMap((id) => basisIssues(this.candidate(id)));
    if (this.picked.length < 2) out.push({ id: "", message: `Pick ${2 - this.picked.length} more reference point${this.picked.length === 1 ? "" : "s"}` });
    return out;
  }
  private candidate(id: string) { return this.candidates.find((c) => c.id === id)!; }
  /** The worse of the two references' declared accuracies, in metres. */
  sigmaM(ids = this.picked): number | null {
    if (ids.length < 2) return null;
    const s = ids.map((id) => accuracyM(this.candidate(id)));
    return s.some((x) => x == null) ? null : Math.max(...(s as number[]));
  }

  /** A check is judged against the use declared before it, so a new declaration drops the checks made so far. */
  declare(use: Use, at: string) { this.forgetChecks(); this.declared = declareTolerance(use, at); return this.declared; }

  /** Warn before measuring when the chosen pair cannot hold the declared tolerance across the take. */
  spacingWarning(): string | null {
    const sigma = this.sigmaM();
    if (!this.declared || sigma == null || this.picked.length < 2) return null;
    const [a, b] = this.picked.map((id) => this.candidate(id).take);
    const far = [a, b, ...this.extent].reduce((w, p) => Math.max(w, placementBoundM(a, b, sigma, p)), 0);
    if (far <= this.declared.toleranceM) return null;
    const p = placesFor(sigma), m = (v: number) => `${v.toFixed(p)} m`;
    return `These references are ${m(horizontal(a, b))} apart. With ±${m(sigma)} measurements the farthest part of the take could be off by about ${m(far)}, more than the ${this.declared.toleranceM} m tolerance for ${this.declared.use}. Pick references farther apart or measure them more accurately.`;
  }

  checkFloor(normal: Vec3 | null | undefined) {
    return floorCheck(normal, this.picked.length ? this.candidate(this.picked[0]).unit ?? null : null);
  }

  /**
   * Solve a calibration draft. It is not in use until `commit`. Refused while tracking is lost.
   * `measuredFloor` is the floor as the device read it, when `floorNormal` was levelled from it.
   */
  solve(input: { floorNormal: Vec3; measuredFloor?: Vec3; observedAt: string; id: string }): { ok: true; calibration: Calibration } | { ok: false; error: string } {
    if (this.trackingNow === "lost") return { ok: false, error: "Tracking is lost; wait for it to return before calibrating" };
    const issues = this.issues();
    if (issues.length) return { ok: false, error: issues.map((i) => i.message).join("; ") };
    const floor = this.checkFloor(input.measuredFloor ?? input.floorNormal);
    if (!floor.ok) return { ok: false, error: floor.text };
    const refs = this.picked.map((id) => { const c = this.candidate(id); return { id: c.id, take: c.take, site: c.site!, unit: c.unit!, provenance: c.provenance!, verified: true }; });
    const r = solveCalibration({ takeId: this.take, references: refs, floorNormal: input.floorNormal, observedAt: input.observedAt, id: input.id, supersedes: this.committed?.id ?? null });
    const misfit = r.ok ? this.surveyProblem(r.calibration) : null;
    if (misfit) return { ok: false, error: misfit };
    if (r.ok) { this.cal = r.calibration; this.draftTilt = floor.tiltDeg; }
    return r;
  }

  /**
   * Why the survey does not fit the take, or null. Without this a wrong number in the
   * survey would place the take as if it were right. A tighter use can bring one up later.
   */
  surveyProblem(cal: Calibration | null = this.committed): string | null {
    if (!cal) return null;
    const { between, rise, distanceErrorM, heightErrorM } = surveyFit(cal), m = (v: number) => `${v.toFixed(3)} m`;
    const limit = (this.declared?.toleranceM ?? TOLERANCES["visual-review"]) + 2 * (this.sigmaM(cal.references.map((r) => r.id)) ?? 0) + 1e-9;
    if (distanceErrorM > limit) return `The marks are ${m(between.surveyM)} apart in the survey and ${m(between.takeM)} apart in the take. Check the numbers, or the marks on site.`;
    if (heightErrorM > limit) return `The marks differ in height by ${m(rise.surveyM)} in the survey and ${m(rise.takeM)} in the take. Check the numbers, or the marks on site.`;
    return null;
  }
  /** The same question for a check mark: its surveyed position against its place in the aligned take. */
  checkProblem(id: string): string | null {
    const cal = this.committed, c = this.candidate(id);
    if (!cal || !c.site || !c.unit) return null;
    const r = checkpoint(cal, { id, take: c.take, site: c.site, unit: c.unit });
    if ("error" in r) return r.error;
    const sigma = this.sigmaM([...cal.references.map((x) => x.id), id]) ?? 0, [a, b] = cal.references;
    const limit = (this.declared?.toleranceM ?? TOLERANCES["visual-review"]) + Math.hypot(placementBoundM(a.take, b.take, sigma, c.take), sigma) + 1e-9;
    const off = Math.max(r.horizontalM, r.verticalM);
    return off > limit ? `${c.label} is surveyed ${off.toFixed(3)} m from its place in the take, so it can't check the placement. Check its numbers, or the mark on site.` : null;
  }

  /** Use the draft. An earlier calibration stays on record through `supersedes`. */
  commit() {
    if (this.trackingNow === "lost") throw new Error("Tracking is lost; wait for it to return before using the alignment");
    const draft = this.draft;
    if (!draft) throw new Error("Calibrate again before using the alignment");
    if (this.alignment.state === "needs-realignment") this.realignments++;
    this.forgetChecks();
    this.committed = draft; this.floorTilt = this.draftTilt;
    this.alignment = markRealigned(this.alignment, draft);
    return this.status();
  }

  /** The marks were pointed at again: checks made from the old placement no longer compare with new ones. */
  forgetChecks() { this.checkpoints = {}; this.at = {}; this.orientationDeg = null; }

  /** Abandon the draft: the committed calibration (or none) and the take are unchanged. */
  cancel() { this.cal = this.committed; return this.status(); }

  /** Forget the alignment on this device. Only placement is reset; the take and earlier records are untouched. */
  reset() {
    this.cal = null; this.committed = null; this.alignment = { state: "unaligned" };
    this.forgetChecks(); this.floorTilt = null;
    return this.status();
  }

  tracking(event: "lost" | "restored" | "restarted") {
    if (event === "restarted") this.cal = this.committed;
    if (event === "lost" || event === "restarted") { if (this.trackingNow !== "lost") this.losses++; this.trackingNow = event === "lost" ? "lost" : "tracking"; }
    else this.trackingNow = "tracking";
    this.alignment = onTracking(this.alignment, event);
    return this.status();
  }

  status(): Status {
    if (this.alignment.state === "aligned") return { kind: "aligned", calibrationId: this.alignment.calibrationId };
    if (this.alignment.state === "needs-realignment") return { kind: "stale", lastCalibrationId: this.alignment.lastCalibrationId, reason: this.alignment.reason, tracking: this.trackingNow === "lost" ? "lost" : "restored" };
    return { kind: "idle" };
  }

  statusText(): string {
    const s = this.status();
    if (s.kind === "idle") return "Not aligned: the 2D plan and take are shown without site placement";
    if (s.kind === "aligned") return `Aligned to take ${this.take} by calibration ${s.calibrationId}`;
    return s.tracking === "lost"
      ? `Stale: ${s.reason}. Last alignment ${s.lastCalibrationId} is shown for reference only.`
      : `Stale: ${s.reason}. Tracking is back; realign before relying on positions (last alignment ${s.lastCalibrationId}).`;
  }

  /** Measure the independent checkpoint and judge it against the declared tolerance with its uncertainty. */
  measure(point: { id: string; take: Vec3; site: Vec3; unit: Unit; accuracy: number | null; /** The mark's own survey, when it has one. */ survey?: { site: Vec3; unit: Unit } }, phase: "initial" | "after-walk", at: string): CheckpointView | { error: string } {
    const cal = this.committed;
    if (!cal || this.status().kind !== "aligned") return { error: "Align before measuring a checkpoint" };
    if (!this.declared) return { error: "Declare the intended use and tolerance before measuring" };
    if (!(Date.parse(at) > Date.parse(this.declared.declaredAt))) return { error: "Declare the tolerance before measuring" };
    const misfit = this.surveyProblem();
    if (misfit) return { error: misfit };
    const r = checkpoint(cal, point);
    if ("error" in r) return r;
    const typed = point.survey ? surveyed(cal, point.survey) : null, pointed = surveyed(cal, point);
    const surveyM = typed ? Math.max(horizontal(pointed, typed), Math.abs(pointed.y - typed.y)) : null;
    const sigma = this.sigmaM(cal.references.map(reference => reference.id));
    const own = point.accuracy != null && point.accuracy > 0 ? inMetres(point.accuracy, point.unit) : null;
    if (sigma == null || own == null || !Number.isFinite(own)) return { error: "The checkpoint or a reference has no declared accuracy, so its result cannot be judged" };
    const [a, b] = cal.references.map(reference => reference.take);
    const u = Math.hypot(placementBoundM(a, b, sigma, point.take), own);
    const tol = this.declared.toleranceM;
    // Height counts as much as the floor position: a take floating above its marks is not in tolerance.
    const worst = Math.max(r.horizontalM, r.verticalM, surveyM ?? 0);
    const verdict: Verdict = worst + u <= tol ? "pass" : worst - u > tol ? "fail" : "inconclusive";
    const said = verdict === "pass" ? "within" : verdict === "fail" ? "outside" : "too close to call against";
    const text = `${phase === "initial" ? "Checkpoint" : "After walking"}: ${formatM(r.horizontalM, u)}, height ${formatM(r.verticalM, u)}${surveyM === null ? "" : `, from its surveyed position ${formatM(surveyM, u)}`} — ${said} the ${tol} m tolerance${verdict === "inconclusive" ? "; measure more accurately to decide" : ""}`;
    const view: CheckpointView = { ...r, phase, uncertaintyM: u, verdict, text, surveyM };
    this.checkpoints[phase] = view;
    this.at[phase] = toMetres(point.site, point.unit);
    return view;
  }

  /** Heading error from a re-measured baseline (site units), kept apart from the translation residual. */
  measureOrientation(a: Vec3, b: Vec3, unit: Unit) {
    if (!this.committed || this.status().kind !== "aligned") return { error: "Align before measuring orientation" } as const;
    if (!finitePoint(a) || !finitePoint(b) || length(vec(a.x - b.x, a.y - b.y, a.z - b.z)) <= 1e-12) return { error: "Measure two distinct finite baseline points" } as const;
    const orientation = baselineOrientationErrorDeg(this.committed, toMetres(a, unit), toMetres(b, unit));
    if (!Number.isFinite(orientation)) return { error: "The baseline has unknown units or orientation" } as const;
    this.orientationDeg = orientation;
    return { deg: this.orientationDeg } as const;
  }

  confidence(): Confidence {
    if (this.status().kind !== "aligned") return { kind: "unknown" };
    const c = this.checkpoints["after-walk"] ?? this.checkpoints.initial;
    return c ? { kind: "measured", checkpointM: c.horizontalM, at: c.phase } : { kind: "unknown" };
  }
  confidenceText() {
    if (this.status().kind !== "aligned") return confidenceText({ kind: "unknown" });
    const c = this.checkpoints["after-walk"] ?? this.checkpoints.initial;
    return c ? `${c.text}` : confidenceText({ kind: "unknown" });
  }

  drift() {
    const i = this.checkpoints.initial, w = this.checkpoints["after-walk"];
    const from = this.at.initial, to = this.at["after-walk"];
    return i && w && from && to ? { initialM: i.horizontalM, afterWalkM: w.horizontalM, driftM: length(vec(to.x - from.x, to.y - from.y, to.z - from.z)) } : null;
  }

  /** The record S12 attaches to a physical AR receipt. Device fields stay null until a person observes them. */
  receipt(device: Partial<Pick<ArReceipt, "device" | "browser" | "operator" | "observedAt" | "captureRef" | "marks">> = {}): ArReceipt {
    const cal = this.committed;
    const last = this.checkpoints["after-walk"] ?? this.checkpoints.initial ?? null;
    const observed = device.device != null && device.operator != null && device.observedAt != null;
    return {
      format: "scenographist.ar-receipt/2", kind: observed ? "device" : "fixture",
      takeId: this.take, calibrationId: cal?.id ?? null, supersedes: cal?.supersedes ?? null,
      references: (cal?.references.map(reference => reference.id) ?? this.picked).map((id) => {
        const c = this.candidate(id); return { id, method: c.provenance?.method ?? null, unit: c.unit ?? null, accuracyM: accuracyM(c) };
      }),
      use: this.declared?.use ?? null, toleranceM: this.declared?.toleranceM ?? null, declaredAt: this.declared?.declaredAt ?? null,
      floorTiltDeg: this.floorTilt, marks: device.marks ?? null,
      surveyFit: cal && (({ distanceErrorM, heightErrorM }) => ({ distanceErrorM, heightErrorM }))(surveyFit(cal)),
      initialCheckpointM: this.checkpoints.initial?.horizontalM ?? null, afterWalkCheckpointM: this.checkpoints["after-walk"]?.horizontalM ?? null,
      initialHeightErrorM: this.checkpoints.initial?.verticalM ?? null, afterWalkHeightErrorM: this.checkpoints["after-walk"]?.verticalM ?? null,
      initialSurveyErrorM: this.checkpoints.initial?.surveyM ?? null, afterWalkSurveyErrorM: this.checkpoints["after-walk"]?.surveyM ?? null,
      driftM: this.drift()?.driftM ?? null, orientationErrorDeg: this.orientationDeg,
      uncertaintyM: last?.uncertaintyM ?? null, verdict: this.status().kind === "aligned" ? last?.verdict ?? null : null,
      trackingLossEvents: this.losses, realignments: this.realignments,
      device: device.device ?? null, browser: device.browser ?? null, operator: device.operator ?? null, observedAt: device.observedAt ?? null, captureRef: device.captureRef ?? null,
    };
  }
}
