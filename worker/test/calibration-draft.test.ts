import { describe, expect, it } from "vitest";
import {
  buildCalibration, calibrationDraftOf, emptyCalibrationDraft, measureOnPlan, recheckDraft, rectangle, redeclareDraft, sameCalibration,
  type CalibrationDraft,
} from "../../shared/lens/experience/calibration-draft";

/** A 0.01 m-per-pixel synthetic plan with an off-axis checkpoint. */
function draft(over: Partial<CalibrationDraft> = {}): CalibrationDraft {
  return {
    ...emptyCalibrationDraft(), source: { id: "hall.svg", revision: 1, sha256: "a".repeat(64), surveyedOn: "2026-12-20" },
    purpose: "Wall panels", toleranceMm: "20",
    references: [
      { id: "Reference A", planX: "100", planZ: "100", siteX: "0", siteZ: "0" },
      { id: "Reference B", planX: "500", planZ: "100", siteX: "4", siteZ: "0" },
      { id: "Checkpoint", planX: "100", planZ: "300", siteX: "0", siteZ: "2" },
    ],
    regions: [{ id: "Area 1", confidence: "measured", outline: rectangle({ x: 50, z: 50 }, { x: 550, z: 350 }) }],
    ...over,
  };
}
const withCheckpoint = (siteZ: string) => {
  const base = draft();
  base.references[2].siteZ = siteZ;
  return base;
};
function build(input: CalibrationDraft) {
  const built = buildCalibration(input);
  if (!built.input) throw new Error(built.error);
  return built;
}

describe("plan calibration form", () => {
  it("accepts a true plan and rejects a stretched one against the stated error", () => {
    expect(build(draft()).result).toMatchObject({ registration: "within-tolerance", toleranceM: 0.02 });
    const stretched = build(withCheckpoint("2.3")).result;
    expect(stretched.registration).toBe("rejected");
    expect(stretched.checkpoint.errorM).toBeCloseTo(0.3, 12);
  });

  it("names the first missing entry", () => {
    const error = (over: Partial<CalibrationDraft>) => buildCalibration(draft(over)).error;
    expect(error({ source: null })).toBe("Choose the plan file first.");
    expect(error({ source: { ...draft().source!, surveyedOn: "" } })).toBe("Enter the survey date.");
    expect(error({ purpose: " " })).toBe("Say what the measurements are for.");
    for (const toleranceMm of ["", "0", "-1", "ten", "Infinity"]) expect(error({ toleranceMm })).toMatch(/^Enter the largest error/);
    expect(error({ references: emptyCalibrationDraft().references })).toBe("Mark Reference A on the plan.");
    expect(buildCalibration(withCheckpoint("")).error).toBe("Enter where Checkpoint was measured on site.");
  });

  it("explains a checkpoint on the reference line and repeated references", () => {
    const flat = draft(), repeated = draft();
    flat.references[2].planX = "300"; flat.references[2].planZ = "100";
    repeated.references[1].planX = "100";
    expect(buildCalibration(flat).error).toMatch(/off the line/);
    expect(buildCalibration(repeated).error).toMatch(/two different positions/);
  });

  it("only calls an area measured when a mark lies inside it", () => {
    const outside = { id: "Area 2", confidence: "measured" as const, outline: rectangle({ x: 560, z: 50 }, { x: 590, z: 90 }) };
    expect(buildCalibration(draft({ regions: [outside] })).error).toMatch(/^Area 2 has no reference/);
    expect(build(draft({ regions: [{ ...outside, confidence: "unobserved" }] })).input.regions).toEqual([{ ...outside, confidence: "unobserved" }]);
  });

  it("measures inside the surveyed area and says why it can't elsewhere", () => {
    const { input, result } = build(draft());
    const from = { x: 100, z: 200 };
    expect(measureOnPlan(result, input.source, from, { x: 400, z: 200 }).metres).toBeCloseTo(3, 12);
    expect(measureOnPlan(result, input.source, from, { x: 580, z: 200 }).reason).toMatch(/leaves the measured area/);
    expect(measureOnPlan(result, { ...input.source, sha256: "b".repeat(64) }, from, { x: 400, z: 200 }).reason).toMatch(/scan changed/);
    expect(measureOnPlan(build(withCheckpoint("2.3")).result, input.source, from, { x: 400, z: 200 }).reason).toMatch(/rejected/);
    expect(measureOnPlan(result, input.source, from, from).reason).toMatch(/two different points/);
  });

  it("carries no mark or area from an earlier scan to a new one", () => {
    const next = recheckDraft(draft({ declared: true, visuallyAccepted: true }), { id: "hall-2.svg", sha256: "b".repeat(64) });
    expect(next.source).toEqual({ id: "hall-2.svg", sha256: "b".repeat(64), revision: 2, surveyedOn: "" });
    expect(next).toMatchObject({ regions: [], visuallyAccepted: false, declared: false, purpose: "Wall panels", toleranceMm: "20" });
    expect(next.references.every(row => !row.planX && !row.planZ && !row.siteX && !row.siteZ)).toBe(true);
  });

  it("asks for a new checkpoint reading when the purpose or limit changes", () => {
    const next = redeclareDraft(draft({ declared: true }));
    expect(next.declared).toBe(false);
    expect(next.references[2]).toMatchObject({ planX: "100", siteX: "", siteZ: "" });
    expect(next.references[0]).toEqual(draft().references[0]);
  });

  it("reopens a saved calibration unchanged, so it reads as saved", () => {
    const { input, result } = build(draft({ toleranceMm: "12.5" }));
    expect(build(calibrationDraftOf(result)).input).toEqual(input);
    expect(sameCalibration(result, input)).toBe(true);
    expect(sameCalibration(result, build(draft()).input)).toBe(false);
    const reordered = Object.fromEntries(Object.entries(input).reverse()) as typeof input;
    expect(sameCalibration(result, reordered)).toBe(true);
    expect(sameCalibration(null, input)).toBe(false);
  });
});
