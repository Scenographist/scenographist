import { describe, expect, it } from "vitest";
import { checkXrRun, LANDMARK_DISTANCES_M } from "../../shared/xr/receipt-check";
import { ArCalibrationFlow } from "../../shared/xr/ar-flow";
import { unfilledHeadsetRecord } from "../../shared/xr/vr-session";
import { LANDMARKS } from "../../tests/fixtures/xr/landmarks";

// Invented values that exercise the checker. No headset, phone or person was involved.
const common = { schema: "scenographist.xr-run/1", commit: "a".repeat(40), deployedAt: "2027-01-10T09:00:00Z", take: { id: "take-7", digestBefore: "b".repeat(64), digestAfter: "b".repeat(64) } };
const headset = () => structuredClone({
  ...common, kind: "headset", declared: { at: "2027-01-11T08:00:00Z", p95FrameMs: 14, droppedFrames: 20, distanceErrorM: 0.05 },
  distances_m: { seated: [2.02, 2.97], standing: [2, 3.05] },
  record: { ...unfilledHeadsetRecord(), status: "observed", headset: "Vendor Model 3", runtimeBuild: "71.0.0.1", browser: "Browser 41", refreshHz: 90, workload: "Landmark take, 5 minutes",
    medianFrameMs: 11.1, p95FrameMs: 13, droppedFrames: 12, trackingLossEvents: 1, reentry: "Re-entered at the same stop", seatedCompleted: true, landmarks: { seated: true, standing: true },
    assetBudget: "200k triangles", operator: "Lighting associate", observedAt: "2027-01-11T10:00:00+01:00", captureRef: "run-0001" },
});
const ar = () => structuredClone({
  ...common, kind: "ar", declared: { at: "2027-01-11T08:00:00Z", driftM: 0.03, orientationDeg: 1 },
  receipt: { ...new ArCalibrationFlow("take-7", []).receipt(), kind: "device", calibrationId: "cal-1", references: [{ id: "A", method: "Total station", unit: "m", accuracyM: 0.002 }, { id: "B", method: "Total station", unit: "m", accuracyM: 0.002 }],
    use: "layout-check", toleranceM: 0.05, declaredAt: "2027-01-11T08:00:00Z", floorTiltDeg: 0.4, initialCheckpointM: 0.02, afterWalkCheckpointM: 0.03, marks: { distanceErrorM: 0.01, heightErrorM: 0, pointingM: 0.005 }, surveyFit: { distanceErrorM: 0.004, heightErrorM: 0.002 }, initialSurveyErrorM: 0.02, afterWalkSurveyErrorM: 0.03, initialHeightErrorM: 0.01, afterWalkHeightErrorM: 0.02, driftM: 0.028, orientationErrorDeg: -0.5, uncertaintyM: 0.01, verdict: "pass",
    trackingLossEvents: 1, realignments: 1, device: "Vendor Phone 12", browser: "Browser 141", operator: "Site surveyor", observedAt: "2027-01-11T10:00:00Z", captureRef: "run-0002" },
});
type Edit<T> = (run: T) => void;
const after = <T>(make: () => T, edit: Edit<T>) => { const run = make(); edit(run); return checkXrRun(run); };

describe("headset and AR run checks", () => {
  it("uses the landmark fixture's own distances", () => {
    const between = (i: number) => Math.hypot(LANDMARKS[i + 1].x - LANDMARKS[i].x, LANDMARKS[i + 1].y - LANDMARKS[i].y, LANDMARKS[i + 1].z - LANDMARKS[i].z);
    expect([between(0), between(1)]).toEqual([...LANDMARK_DISTANCES_M]);
  });
  it("passes complete runs on for a decision, and never accepts them itself", () => {
    for (const run of [headset(), ar()]) expect(checkXrRun(run)).toEqual({ complete: true, withinLimits: true, missing: [], findings: [], accepted: false });
  });
  it("refuses the blank records the app creates", () => {
    expect(checkXrRun({ ...headset(), record: unfilledHeadsetRecord() }).complete).toBe(false);
    expect(checkXrRun({ ...ar(), receipt: new ArCalibrationFlow("take-7", []).receipt() }).complete).toBe(false);
    expect(checkXrRun(null)).toMatchObject({ complete: false, withinLimits: false });
  });
  it.each<[string, Edit<ReturnType<typeof headset>>, string]>([
    ["an emulator", r => { r.record.headset = "Immersive Web Emulator"; }, "record.headset"], ["a placeholder name", r => { r.record.operator = "TBD"; }, "record.operator"],
    ["a run before the build", r => { r.deployedAt = "2027-01-12T00:00:00Z"; }, "older than the build"], ["limits chosen after the run", r => { r.declared.at = "2027-01-11T09:00:00Z"; }, "before the run"],
    ["an impossible frame spread", r => { r.record.medianFrameMs = 13.5; }, "median"], ["a missing standing reading", r => { delete (r.distances_m as { standing?: unknown }).standing; }, "distances_m.standing"],
  ])("treats %s as incomplete", (_, edit, why) =>
    expect(after(headset, edit)).toMatchObject({ complete: false, withinLimits: false, missing: [expect.stringContaining(why)] }));
  it.each<[string, Edit<ReturnType<typeof headset>>]>([
    ["p95", r => { r.record.p95FrameMs = 14.1; }], ["dropped", r => { r.record.droppedFrames = 21; }], ["seated user", r => { r.record.seatedCompleted = false; }],
    ["reached standing", r => { r.record.landmarks.standing = false; }], ["2.06 m", r => { r.distances_m.seated[0] = 2.06; }], ["take changed", r => { r.take.digestAfter = "c".repeat(64); }],
  ])("reports a complete headset run outside its limits: %s", (message, edit) => {
    const check = after(headset, edit);
    expect(check).toMatchObject({ complete: true, withinLimits: false });
    expect(check.findings).toEqual([expect.stringContaining(message)]);
  });
  it.each<[string, Edit<ReturnType<typeof ar>>, string]>([
    ["an older format", r => { (r.receipt as { format: string }).format = "scenographist.ar-receipt/1"; }, "receipt.format"], ["a fixture receipt", r => { r.receipt.kind = "fixture"; }, "receipt.kind"], ["no walk", r => { (r.receipt as { afterWalkCheckpointM: number | null }).afterWalkCheckpointM = null; }, "receipt.afterWalkCheckpointM"], ["another take", r => { r.receipt.takeId = "take-8"; }, "another take"],
    ["one reference used twice", r => { r.receipt.references[1].id = "A"; }, "Two different"], ["a tolerance set afterwards", r => { r.receipt.declaredAt = "2027-01-11T11:00:00Z"; }, "tolerance must be declared"],
  ])("treats %s as incomplete", (_, edit, why) =>
    expect(after(ar, edit)).toMatchObject({ complete: false, withinLimits: false, missing: [expect.stringContaining(why)] }));
  it.each<[string, Edit<ReturnType<typeof ar>>]>([
    ["after the walk", r => { r.receipt.afterWalkCheckpointM = 0.045; }], ["first checkpoint", r => { r.receipt.initialCheckpointM = 0.045; }], ["Drift", r => { r.receipt.driftM = 0.04; }],
    ["Heading", r => { r.receipt.orientationErrorDeg = -1.2; }], ["inconclusive", r => { r.receipt.verdict = "inconclusive"; }],
    ["first checkpoint", r => { r.receipt.initialHeightErrorM = 0.041; }], ["after the walk", r => { r.receipt.afterWalkHeightErrorM = 0.0405; r.receipt.initialHeightErrorM = 0.02; }],
    ["first checkpoint", r => { r.receipt.initialSurveyErrorM = 0.045; }], ["after the walk", r => { r.receipt.afterWalkSurveyErrorM = 0.045; }],
    ["contradicts the two checks", r => { r.receipt.driftM = 0; }],
    ["contradicts the two checks", r => { Object.assign(r.receipt, { initialCheckpointM: 0, afterWalkCheckpointM: 0, initialHeightErrorM: 0, afterWalkHeightErrorM: 0 }); }],
    ["pointed marks", r => { r.receipt.marks.distanceErrorM = 5; }], ["pointed marks", r => { r.receipt.marks.heightErrorM = 5; }],
    ["agree with the take", r => { r.receipt.surveyFit.distanceErrorM = 0.4; }], ["agree with the take", r => { r.receipt.surveyFit.heightErrorM = 0.4; }],
    ["larger than the uncertainty", r => { r.receipt.marks.pointingM = 3; }],
    ["larger than the uncertainty", r => { r.receipt.references[1].accuracyM = 5; r.receipt.surveyFit.distanceErrorM = 4; }], ["floor tilted 45", r => { r.receipt.floorTiltDeg = 45; }],
    ["contradicts the two checks", r => { Object.assign(r.receipt, { initialCheckpointM: 0, afterWalkCheckpointM: 0, initialHeightErrorM: 0, afterWalkHeightErrorM: 0, initialSurveyErrorM: 0, afterWalkSurveyErrorM: 0.04, driftM: 0 }); }], ["tolerance for setting-out", r => { (r.receipt as { use: string }).use = "setting-out"; }],
  ])("reports a complete AR run outside its limits, whatever verdict it carries: %s", (message, edit) => {
    const check = after(ar, edit);
    expect(check).toMatchObject({ complete: true, withinLimits: false });
    expect(check.findings).toEqual([expect.stringContaining(message)]);
  });
});
