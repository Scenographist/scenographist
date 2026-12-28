/**
 * Checks a filled headset or AR run (#384, #385) before an owner reads it. It says
 * whether the record is complete and inside limits declared beforehand. It never
 * accepts a run: `accepted` is always false, because that is the owner's decision.
 */
import { z } from "zod";
import { MAX_FLOOR_TILT_DEG, TOLERANCES, type Use } from "./calibration";

const text = z.string().trim().min(2).max(500).refine(v => !/^(unknown|none|n\/?a|tbd|todo|test|example|other)$/i.test(v.trim()), "Name it");
/** A named physical thing. Emulators, mocks and headless browsers are not one. */
const real = text.refine(v => !/fixture|mock|synthetic|headless|emulat|simulat|swiftshader|devtools/i.test(v), "This names a simulation, not a device");
const when = z.string().datetime({ offset: true });
const sha = z.string().regex(/^[a-f0-9]{40}$/);
const digest = z.string().regex(/^(?:sha256:)?[a-f0-9]{64}$/);
const amount = z.number().finite().nonnegative();
const limit = z.number().finite().positive();
const count = z.number().int().nonnegative();
const take = z.object({ id: text, digestBefore: digest, digestAfter: digest }).strict();
const run = { schema: z.literal("scenographist.xr-run/1"), commit: sha, deployedAt: when, take };
/** Metres read in the headset between the first and second, and second and third, landmarks. */
const distances = z.tuple([amount, amount]);
export const LANDMARK_DISTANCES_M = [2, 3] as const;

const headsetRun = z.object({
  ...run, kind: z.literal("headset"),
  declared: z.object({ at: when, p95FrameMs: limit, droppedFrames: count, distanceErrorM: limit }).strict(),
  distances_m: z.object({ seated: distances, standing: distances }).strict(),
  record: z.object({
    status: z.literal("observed"), headset: real, runtimeBuild: real, browser: real, refreshHz: z.number().min(30).max(240), workload: text,
    medianFrameMs: limit, p95FrameMs: limit, droppedFrames: count, trackingLossEvents: count, reentry: text, seatedCompleted: z.boolean(),
    landmarks: z.object({ seated: z.boolean(), standing: z.boolean() }).strict(), assetBudget: text, operator: real, observedAt: when, captureRef: text,
  }).strict(),
}).strict();
const arRun = z.object({
  ...run, kind: z.literal("ar"),
  declared: z.object({ at: when, driftM: limit, orientationDeg: limit }).strict(),
  receipt: z.object({
    format: z.literal("scenographist.ar-receipt/2"), kind: z.literal("device"), takeId: text, calibrationId: text, supersedes: z.string().nullable(),
    references: z.array(z.object({ id: z.string().min(1).max(200), method: text, unit: z.string().min(1), accuracyM: amount }).strict()).length(2),
    use: z.enum(Object.keys(TOLERANCES) as [Use, ...Use[]]), toleranceM: limit, declaredAt: when, floorTiltDeg: amount, initialCheckpointM: amount, afterWalkCheckpointM: amount,
    marks: z.object({ distanceErrorM: amount, heightErrorM: amount, pointingM: limit }).strict(), surveyFit: z.object({ distanceErrorM: amount, heightErrorM: amount }).strict(),
    initialHeightErrorM: amount, afterWalkHeightErrorM: amount, initialSurveyErrorM: amount, afterWalkSurveyErrorM: amount, driftM: amount,
    orientationErrorDeg: z.number().finite(), uncertaintyM: amount, verdict: z.enum(["pass", "fail", "inconclusive"]), trackingLossEvents: count, realignments: count,
    device: real, browser: real, operator: real, observedAt: when, captureRef: text,
  }).strict(),
}).strict();

export interface RunCheck { complete: boolean; withinLimits: boolean; missing: string[]; findings: string[]; accepted: false }

export function checkXrRun(raw: unknown): RunCheck {
  const parsed = z.discriminatedUnion("kind", [headsetRun, arRun]).safeParse(raw);
  if (!parsed.success)
    return { complete: false, withinLimits: false, missing: parsed.error.issues.map(i => `${i.path.join(".") || "run"}: ${i.message}`), findings: [], accepted: false };
  const r = parsed.data, missing: string[] = [], findings: string[] = [];
  const need = (ok: boolean, message: string) => { if (!ok) missing.push(message); };
  const expect = (ok: boolean, message: string) => { if (!ok) findings.push(message); };
  const observed = Date.parse(r.kind === "ar" ? r.receipt.observedAt : r.record.observedAt);
  need(observed >= Date.parse(r.deployedAt), "The run is older than the build it names");
  need(Date.parse(r.declared.at) < observed, "Limits must be declared before the run");
  expect(r.take.digestBefore === r.take.digestAfter, "The take changed during the run");
  if (r.kind === "headset") {
    const { record: h, declared: d } = r;
    need(h.medianFrameMs <= h.p95FrameMs, "The median frame time is above the p95");
    expect(h.p95FrameMs <= d.p95FrameMs, `p95 frame time ${h.p95FrameMs} ms is above the declared ${d.p95FrameMs} ms`);
    expect(h.droppedFrames <= d.droppedFrames, `${h.droppedFrames} dropped frames is above the declared ${d.droppedFrames}`);
    expect(h.seatedCompleted, "The seated user did not finish");
    for (const pose of ["seated", "standing"] as const) {
      expect(h.landmarks[pose], `Not every landmark was reached ${pose}`);
      LANDMARK_DISTANCES_M.forEach((m, i) => expect(Math.abs(r.distances_m[pose][i] - m) <= d.distanceErrorM + 1e-9, `${pose}: ${r.distances_m[pose][i]} m read for a ${m} m distance`));
    }
  } else {
    const { receipt: a, declared: d } = r;
    need(Date.parse(a.declaredAt) < observed, "The checkpoint tolerance must be declared before the run");
    need(a.takeId === r.take.id, "The receipt names another take");
    need(a.references[0].id !== a.references[1].id, "Two different surveyed references are needed");
    // The verdict is worked out again, so an edited one does not count.
    expect(Math.max(a.initialCheckpointM, a.initialHeightErrorM, a.initialSurveyErrorM) + a.uncertaintyM <= a.toleranceM, "The first checkpoint is not inside tolerance once its uncertainty is added");
    expect(Math.max(a.afterWalkCheckpointM, a.afterWalkHeightErrorM, a.afterWalkSurveyErrorM) + a.uncertaintyM <= a.toleranceM, "The checkpoint after the walk is not inside tolerance once its uncertainty is added");
    expect(a.toleranceM === TOLERANCES[a.use], `The tolerance for ${a.use} is ${TOLERANCES[a.use]} m, not ${a.toleranceM} m`);
    const worst = (e: { distanceErrorM: number; heightErrorM: number }) => Math.max(e.distanceErrorM, e.heightErrorM), slack = 1e-9;
    // The limits below grow with both accuracies, so neither may be larger than the uncertainty it is part of.
    const surveyM = Math.max(...a.references.map(x => x.accuracyM));
    expect(Math.hypot(surveyM, a.marks.pointingM) <= a.uncertaintyM + slack, "The survey and pointing accuracies are larger than the uncertainty that includes them");
    expect(a.floorTiltDeg <= MAX_FLOOR_TILT_DEG, `A floor tilted ${a.floorTiltDeg}° can't be calibrated on`);
    expect(worst(a.marks) <= a.toleranceM + 2 * a.marks.pointingM + slack, "The pointed marks don't agree with the survey");
    expect(worst(a.surveyFit) <= a.toleranceM + 2 * surveyM + slack, "The survey doesn't agree with the take");
    // The errors are measured from one place, so they bound how far the check can have moved.
    const least = Math.max(Math.abs(a.afterWalkSurveyErrorM - a.initialSurveyErrorM), Math.hypot(a.afterWalkCheckpointM - a.initialCheckpointM, a.afterWalkHeightErrorM - a.initialHeightErrorM)), most = Math.hypot(a.afterWalkCheckpointM + a.initialCheckpointM, a.afterWalkHeightErrorM + a.initialHeightErrorM);
    expect(a.driftM >= least - slack && a.driftM <= most + slack, `A movement of ${a.driftM} m contradicts the two checks`);
    expect(a.verdict === "pass", `The recorded verdict is ${a.verdict}`);
    expect(a.driftM <= d.driftM, `Drift ${a.driftM} m is above the declared ${d.driftM} m`);
    expect(Math.abs(a.orientationErrorDeg) <= d.orientationDeg, `Heading error ${a.orientationErrorDeg}° is above the declared ${d.orientationDeg}°`);
  }
  return { complete: missing.length === 0, withinLimits: missing.length === 0 && findings.length === 0, missing, findings, accepted: false };
}
