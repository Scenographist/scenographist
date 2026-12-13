import { describe, it, expect } from "vitest";
import {
  inspectAv,
  type AvInspectorInput,
} from "../../shared/lens/experience/av-inspector";

// #135 fixture: a 4 m × 2.25 m screen with a known throw ratio (1.5–2.0),
// one missing lens and one assumed ceiling height. Expected numbers below are
// worked by hand (and in a separate Python check), not taken from the code.
const measured = <T>(value: T) =>
  ({
    state: "measured",
    value,
    source: "survey",
    reference: "site survey 1",
  }) as const;
const assumed = <T>(value: T) =>
  ({
    state: "assumed",
    value,
    source: "estimate",
    reference: "typical venue",
  }) as const;
const missing = { state: "missing" } as const;

const base: AvInspectorInput = {
  screenWidthM: measured(4),
  screenHeightM: measured(2.25),
  screenPlacement: measured({
    position: { x: 0, y: 2, z: 0 },
    rotationDegrees: { x: 0, y: 0, z: 0 },
  }),
  lensThrowRatio: missing,
  lensPosition: missing,
  viewerEye: measured({ x: 0, y: 1.2, z: 6 }),
  ceilingHeightM: assumed(3.2),
};
const TOL_M = 3; // toBeCloseTo digits: 0.5 mm
const TOL_DEG = 2; // 0.005 degrees
const byId = (r: ReturnType<typeof inspectAv>) =>
  Object.fromEntries(r.results.map((x) => [x.id, x]));

describe("AV inspector evidence (#135)", () => {
  it("blocks throw results on a missing lens and names the input", () => {
    const r = byId(inspectAv(base));
    for (const id of ["throwDistanceMinM", "throwDistanceMaxM"]) {
      expect(r[id]).toMatchObject({
        value: null,
        evidence: "blocked",
        missing: ["lensThrowRatio"],
      });
    }
    expect(r.lensWithinThrowRange.missing).toEqual([
      "lensThrowRatio",
      "lensPosition",
    ]);
    const u = inspectAv(base).unresolved;
    expect(u.map((q) => q.input)).toEqual(["lensThrowRatio", "lensPosition"]);
    expect(u[0].blocks).toContain("throwDistanceMinM");
    expect(u[0].question).toBe("Lens throw ratio (ratio) is missing");
  });

  it("matches the hand-checked viewing numbers", () => {
    const r = byId(inspectAv(base));
    // distance = √(0.8² + 6²)
    expect(r.viewerDistanceM.value).toBeCloseTo(6.053098, TOL_M);
    // acos(6 / 6.053098)
    expect(r.viewerIncidenceDeg.value).toBeCloseTo(7.594643, TOL_DEG);
    // 2·atan(2 / 6)
    expect(r.viewerHorizontalSpanDeg.value).toBeCloseTo(36.869898, TOL_DEG);
    // atan(1.925 / 6) + atan(0.325 / 6), eye 0.8 m below the screen centre
    expect(r.viewerVerticalSpanDeg.value).toBeCloseTo(20.888464, TOL_DEG);
    expect(r.viewerSide.value).toBe("front");
    expect(r.viewerDistanceM.evidence).toBe("measured");
  });

  it("carries an assumed input through to the result", () => {
    const r = byId(inspectAv(base));
    // 3.2 − 2 − 2.25 / 2
    expect(r.screenTopCeilingClearanceM.value).toBeCloseTo(0.075, TOL_M);
    expect(r.screenTopCeilingClearanceM.evidence).toBe("assumed");
  });

  it("computes throw once the lens is supplied", () => {
    const r = byId(
      inspectAv({
        ...base,
        lensThrowRatio: {
          state: "measured",
          value: { min: 1.5, max: 2.0 },
          source: "manufacturer",
          reference: "lens datasheet rev B",
        },
        lensPosition: measured({ x: 0, y: 2, z: 7 }),
      }),
    );
    expect(r.throwDistanceMinM).toMatchObject({ evidence: "measured" });
    expect(r.throwDistanceMinM.value).toBeCloseTo(6.0, TOL_M);
    expect(r.throwDistanceMaxM.value).toBeCloseTo(8.0, TOL_M);
    expect(r.lensNormalDistanceM.value).toBeCloseTo(7.0, TOL_M);
    expect(r.lensWithinThrowRange.value).toBe(true);
    expect(r.lensCeilingClearanceM.value).toBeCloseTo(1.2, TOL_M);
    expect(r.lensCeilingClearanceM.evidence).toBe("assumed");
  });

  it("measures viewing against a yawed screen in its own frame", () => {
    // Yaw 90°: the screen faces +X. A viewer 5 m along +X, level with the
    // centre, sees it head-on: span 2·atan(2/5).
    const r = byId(
      inspectAv({
        ...base,
        screenPlacement: measured({
          position: { x: 0, y: 2, z: 0 },
          rotationDegrees: { x: 0, y: 90, z: 0 },
        }),
        viewerEye: measured({ x: 5, y: 2, z: 0 }),
      }),
    );
    expect(r.viewerSide.value).toBe("front");
    expect(r.viewerIncidenceDeg.value).toBeCloseTo(0, TOL_DEG);
    expect(r.viewerHorizontalSpanDeg.value).toBeCloseTo(43.602819, TOL_DEG);
  });

  it("never labels a generated value measured, and never says exact", () => {
    expect(() =>
      inspectAv({
        ...base,
        screenWidthM: {
          state: "measured",
          value: 4,
          source: "generated",
          reference: "reconstructed mesh",
        },
      }),
    ).toThrow(/generated value cannot be labelled measured/);
    const r = inspectAv({
      ...base,
      screenWidthM: {
        state: "assumed",
        value: 4,
        source: "generated",
        reference: "reconstructed mesh",
      },
    });
    expect(byId(r).viewerHorizontalSpanDeg.evidence).toBe("assumed");
    expect(JSON.stringify(r)).not.toMatch(/"exact"/);
    for (const res of r.results)
      expect(["measured", "assumed", "blocked"]).toContain(res.evidence);
  });

  it("rejects a reversed throw-ratio range", () => {
    expect(() =>
      inspectAv({
        ...base,
        lensThrowRatio: {
          state: "measured",
          value: { min: 2, max: 1.5 },
          source: "manufacturer",
          reference: "x",
        },
      }),
    ).toThrow(/reversed/);
  });
});
// Independent fixture (#135): hand values below were worked in Python from the
// equations, not read from the implementation.
describe("AV inspector endpoints, conversions and off-axis viewing (#135)", () => {
  const evidence = { state: "measured", source: "survey", reference: "synthetic endpoint fixture" } as const;
  const on = (widthM: number, ratio: { min: number; max: number }, lensZ: number) =>
    byId(inspectAv({
      ...base,
      screenWidthM: { ...evidence, value: widthM },
      lensThrowRatio: { state: "measured", value: ratio, source: "manufacturer", reference: "synthetic ratio" },
      lensPosition: { ...evidence, value: { x: 0, y: 2, z: lensZ } },
    }));
  it("derives throw bounds for an independent screen and ratio", () => {
    const r = on(3.2, { min: 0.8, max: 1.25 }, 3);
    expect(r.throwDistanceMinM.value).toBeCloseTo(2.56, TOL_M);
    expect(r.throwDistanceMaxM.value).toBeCloseTo(4.0, TOL_M);
    expect(r.lensWithinThrowRange.value).toBe(true);
    expect(on(3.2, { min: 0.8, max: 1.25 }, 2.5).lensWithinThrowRange.value).toBe(false);
    expect(on(3.2, { min: 0.8, max: 1.25 }, 4.01).lensWithinThrowRange.value).toBe(false);
  });
  it("keeps a lens exactly on a decimal ratio endpoint inside the range", () => {
    // 3.3 / 3 = 1.0999999999999999 and 11.73 / 5.1 = 2.3000000000000003 in binary floating point.
    expect(on(3, { min: 1.1, max: 1.6 }, 3.3).lensWithinThrowRange.value).toBe(true);
    expect(on(5.1, { min: 1.2, max: 2.3 }, 11.73).lensWithinThrowRange.value).toBe(true);
    // One tenth of a millimetre outside either endpoint is outside.
    expect(on(3, { min: 1.1, max: 1.6 }, 3.2999).lensWithinThrowRange.value).toBe(false);
    expect(on(5.1, { min: 1.2, max: 2.3 }, 11.7301).lensWithinThrowRange.value).toBe(false);
  });
  it("keeps the upper endpoint after a feet-to-metres conversion", () => {
    // A 10 ft screen with a 2.3 maximum ratio and the lens measured at 23 ft.
    const r = on(10 * 0.3048, { min: 1.5, max: 2.3 }, 23 * 0.3048);
    expect(r.throwDistanceMaxM.value).toBeCloseTo(7.0104, TOL_M);
    expect(r.lensWithinThrowRange.value).toBe(true);
  });
  it("keeps a width near a display rounding boundary unrounded in the result", () => {
    const r = on(2.9995, { min: 1.5, max: 2 }, 5);
    expect(r.throwDistanceMinM.value).toBe(2.9995 * 1.5);
    expect(r.throwDistanceMinM.value).toBeCloseTo(4.49925, 9);
    expect(r.throwDistanceMaxM.value).toBeCloseTo(5.999, 9);
  });
  it("matches hand-checked off-axis viewing numbers", () => {
    // Viewer 3 m right of and 4 m in front of the screen centre, level with it.
    const r = byId(inspectAv({ ...base, viewerEye: { ...evidence, value: { x: 3, y: 2, z: 4 } } }));
    expect(r.viewerDistanceM.value).toBeCloseTo(5, TOL_M);
    expect(r.viewerIncidenceDeg.value).toBeCloseTo(36.869898, TOL_DEG);
    expect(r.viewerHorizontalSpanDeg.value).toBeCloseTo(37.303948, TOL_DEG);
    expect(r.viewerVerticalSpanDeg.value).toBeCloseTo(31.417276, TOL_DEG);
    expect(r.viewerSide.value).toBe("front");
  });
  it("reports a viewer at the screen centre as coplanar with no angles, still evidenced, never blocked", () => {
    const r = byId(inspectAv({ ...base, viewerEye: { ...evidence, value: { x: 0, y: 2, z: 0 } } }));
    expect(r.viewerDistanceM).toMatchObject({ value: 0, evidence: "measured" });
    expect(r.viewerSide.value).toBe("coplanar");
    for (const id of ["viewerIncidenceDeg", "viewerHorizontalSpanDeg", "viewerVerticalSpanDeg"]) expect(r[id]).toMatchObject({ value: null, evidence: "measured", missing: [] });
  });
});
