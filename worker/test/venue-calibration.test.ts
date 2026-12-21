import { describe, expect, it } from "vitest";
import { applyOps, type Scene } from "../../shared/scene";
import { calibrateVenue, measureCalibratedVenue, venueCalibrationOf, venueCalibrationOp, type VenueCalibrationInput } from "../../shared/lens/experience/venue-calibration";
import { json, registerUser, requestAs, resetDatabase } from "./helpers";

function box(x1: number, z1: number, x2: number, z2: number) {
  return [{ x: x1, z: z1 }, { x: x2, z: z1 }, { x: x2, z: z2 }, { x: x1, z: z2 }];
}
const point = (x: number, z: number) => ({ x, z });
function fixture(): VenueCalibrationInput {
  return {
    source: { id: "venue-scan", revision: 7, sha256: "a".repeat(64), surveyedOn: "2026-12-20" },
    purpose: "installation-dimensions", toleranceM: 0.125, visuallyAccepted: false, siteUnit: "cm",
    controls: [
      { id: "origin", plan: point(0, 0), site: point(100, 200) },
      { id: "wall-end", plan: point(4, 0), site: point(100, 1000) },
    ],
    holdout: { id: "west-control", plan: point(0, 3), site: point(-500, 200) },
    regions: [
      { id: "surveyed", confidence: "measured", outline: box(0, 0, 4, 4), observationIds: ["origin", "wall-end", "west-control"] },
      { id: "approximate", confidence: "inferred", outline: box(4, 0, 5, 4) },
      { id: "occluded", confidence: "unobserved", outline: box(5, 0, 6, 4) },
    ],
  };
}
const measurement = { purpose: "installation-dimensions", from: point(0.5, 0.5), to: point(3.5, 0.5) };

describe("manual venue calibration", () => {
  it("recovers the analytic scale, rotation and translation without the holdout", () => {
    const source = fixture(), result = calibrateVenue(source);
    expect(result.transform).toEqual({ a: 0, b: 2, scaleMPerPlanUnit: 2, translateM: point(1, 2) });
    expect(result.controlResiduals).toEqual([{ id: "origin", errorM: 0 }, { id: "wall-end", errorM: 0 }]);
    expect(result.checkpoint).toEqual({ id: "west-control", predictedM: point(-5, 2), observedM: point(-5, 2), errorM: 0 });
    expect(result.visuallyAccepted).toBe(false);
    expect(measureCalibratedVenue(result, source.source, measurement)).toMatchObject({ eligible: true, metres: 6, regionId: "surveyed" });
  });

  it("detects a transverse distortion without replacing the fitted transform", () => {
    for (const [cm, expected] of [[-487.5, "within-tolerance"], [-487.499, "rejected"]] as const) {
      const source = fixture();
      source.holdout.site.x = cm;
      source.visuallyAccepted = true;
      const calibration = calibrateVenue(source);
      expect(calibration.visuallyAccepted).toBe(true);
      expect(calibration.registration).toBe(expected);
      expect(calibration.transform.scaleMPerPlanUnit).toBe(2);
      expect(calibration.checkpoint.errorM).toBeCloseTo((cm + 500) / 100, 12);
      expect(measureCalibratedVenue(calibration, source.source, measurement).eligible).toBe(expected === "within-tolerance");
    }
  });

  it("keeps the old calibration usable only against its own exact capture", () => {
    const original = fixture(), replacement = fixture(), other = fixture();
    const a = calibrateVenue(original);
    replacement.source.revision++;
    replacement.source.sha256 = "b".repeat(64);
    replacement.regions[0] = { id: "surveyed", confidence: "unobserved", outline: replacement.regions[0].outline };
    other.source.id = "other-room";
    const otherCalibration = calibrateVenue(other), b = calibrateVenue(replacement);
    expect(measureCalibratedVenue(a, replacement.source, measurement)).toEqual({ eligible: false, metres: null, reason: "source-changed" });
    expect(measureCalibratedVenue(a, { ...original.source, sha256: replacement.source.sha256 }, measurement).reason).toBe("source-changed");
    expect(measureCalibratedVenue(b, replacement.source, measurement).reason).toBe("unmeasured-region");
    expect(measureCalibratedVenue(a, original.source, measurement).metres).toBe(6);
    expect(measureCalibratedVenue(otherCalibration, other.source, measurement).metres).toBe(6);
  });

  it("keeps observations in ordinary scene history without changing existing scenes", () => {
    const legacy: Scene = {
      id: "venue", projectId: "project", title: "Manual survey", discipline: "stage",
      revision: 1, bounds: { width: 20, depth: 20, height: 8 }, objects: [], settings: {},
    };
    expect(venueCalibrationOf(legacy)).toBeNull();
    const input = fixture();
    const a = structuredClone(applyOps(legacy, [venueCalibrationOp(input)]));
    const revised = fixture();
    revised.source = { ...input.source, revision: 8, sha256: "b".repeat(64) };
    revised.holdout.site.x = -450;
    const b = applyOps(a, [venueCalibrationOp(revised)]);
    expect(venueCalibrationOf(b)?.registration).toBe("rejected");
    expect(venueCalibrationOf(a)?.registration).toBe("within-tolerance");
    expect(venueCalibrationOf(applyOps(b, [venueCalibrationOp(null)]))).toBeNull();
  });

  it("reads the original calibration from its authorized frozen take after a capture revision changes", async () => {
    await resetDatabase();
    const owner = await registerUser("venue-owner@example.invalid");
    const stranger = await registerUser("venue-stranger@example.invalid");
    const projectResponse = await requestAs(owner, "/api/projects", json("POST", {
      title: "Survey fixture", category: "stage-design", chatType: "concept",
    }));
    expect(projectResponse.status).toBe(201);
    const { id: projectId } = await projectResponse.json() as { id: string };
    const created = await requestAs(owner, `/api/projects/${projectId}/scenes`, json("POST", { title: "Synthetic venue" }));
    expect(created.status).toBe(201);
    let scene = await created.json() as Scene;
    const path = `/api/scenes/${scene.id}`;
    const save = async (input: VenueCalibrationInput) => {
      const response = await requestAs(owner, `${path}/ops`, json("POST", {
        baseRevision: scene.revision, ops: [venueCalibrationOp(input)],
      }));
      expect(response.status).toBe(200);
      scene = await response.json() as Scene;
    };
    const a = fixture();
    await save(a);
    const frozen = await requestAs(owner, `${path}/takes`, json("POST", { name: "Original capture A" }));
    expect(frozen.status).toBe(201);
    const { id } = await frozen.json() as { id: string };
    const current = await requestAs(owner, path);
    expect(current.status).toBe(200);
    scene = await current.json() as Scene;
    const b = fixture();
    b.source = { ...b.source, revision: b.source.revision + 1, sha256: "b".repeat(64) };
    b.holdout.site.x = -450;
    await save(b);
    expect(venueCalibrationOf(scene)?.registration).toBe("rejected");
    const response = await requestAs(owner, `/api/takes/${id}`);
    expect(response.status).toBe(200);
    const { snapshot } = await response.json() as { snapshot: Scene };
    const prior = venueCalibrationOf(snapshot)!;
    expect(measureCalibratedVenue(prior, a.source, measurement).metres).toBe(6);
    expect(measureCalibratedVenue(prior, b.source, measurement).reason).toBe("source-changed");
    expect((await requestAs(stranger, `/api/takes/${id}`)).status).toBe(404);
  });

  it("leaves unobserved and inferred dimensions unknown, including lines crossing a boundary", () => {
    const raw = fixture(), calibration = calibrateVenue(raw);
    for (const to of [point(4.01, 0.5), point(5.5, 0.5), point(7, 0.5)]) {
      expect(measureCalibratedVenue(calibration, raw.source, { ...measurement, to })).toEqual({ eligible: false, metres: null, reason: "unmeasured-region" });
    }
    expect(measureCalibratedVenue(calibration, raw.source, { ...measurement, purpose: "draw-only" }).reason).toBe("purpose-mismatch");
    raw.regions[2].outline = box(2, 0, 3, 1);
    expect(measureCalibratedVenue(calibrateVenue(raw), raw.source, measurement).reason).toBe("unmeasured-region");
  });

  it("cannot relabel an unobserved region measured using out-of-region or unknown evidence", () => {
    const raw = fixture();
    raw.regions.push({ id: "false-survey", confidence: "measured", outline: box(5, 0, 6, 4), observationIds: ["origin"] });
    expect(() => calibrateVenue(raw)).toThrow(/observations from this capture within its outline/);
    raw.regions[3] = { id: "false-survey", confidence: "measured", outline: box(0, 0, 4, 4), observationIds: ["other-capture"] };
    expect(() => calibrateVenue(raw)).toThrow(/observations from this capture within its outline/);
  });

  it("refuses missing, repeated or collinear controls, invalid dimensions and intersecting polygon edges", () => {
    const input = fixture();
    expect(() => calibrateVenue({ ...input, controls: [] })).toThrow();
    expect(() => calibrateVenue({ ...input, holdout: { ...input.holdout, id: input.controls[0].id } })).toThrow(/independent/);
    expect(() => calibrateVenue({ ...input, holdout: { ...input.holdout, plan: point(1, 0) } })).toThrow(/away from the control/);
    expect(() => calibrateVenue({ ...input, controls: [input.controls[0], { ...input.controls[1], plan: point(0, 0) }] })).toThrow(/distinct/);
    expect(() => calibrateVenue({ ...input, toleranceM: Infinity })).toThrow();
    const outline = box(0, 0, 4, 4);
    input.regions[0].outline = [outline[0], outline[2], outline[1], outline[3]];
    expect(() => calibrateVenue(input)).toThrow(/simple/);
  });
});
