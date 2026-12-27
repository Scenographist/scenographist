import { describe, expect, it } from "vitest";
import "../../shared/registrations";
import { beamShape, centreLux, fixtureLightWarning, kelvinRgb, peakCandela, planckianXy } from "../../shared/lens/stage/light";
import { fixtureParamsSchema, type FixtureParams } from "../../shared/lens/stage/schema";
import { revisionDelta } from "../../shared/revision-components";
import { obj } from "./lens-helpers";

const old: FixtureParams = { type: "profile", mode: "1ch", channel: 1, universe: 1, address: 1, colour: "#ffffff", purpose: "", positionId: null, offset: 0, focus: { x: 0, y: 0, z: 0 }, beamAngle: 26 };
const ok = (more: Partial<FixtureParams>) => fixtureParamsSchema.safeParse({ ...old, ...more }).success;

describe("fixture light (#1152)", () => {
  it("reads a fixture saved before these settings unchanged, and refuses figures that contradict each other", () => {
    expect(fixtureParamsSchema.parse(old)).toEqual(old);
    expect(ok({ fieldAngle: 26 })).toBe(true);
    expect(ok({ fieldAngle: 25 })).toBe(false);
    expect(ok({ zoomMin: 10, zoomMax: 40 })).toBe(true);
    expect(ok({ zoomMin: 10 })).toBe(false);
    expect(ok({ zoomMin: 30, zoomMax: 40 })).toBe(false);
    expect(ok({ level: 1.01 })).toBe(false);
    expect(ok({ lumens: 0 })).toBe(false);
    expect(ok({ colourTemperature: 1000 })).toBe(false);
    expect(ok({ gobo: "maker 123" as never })).toBe(false);
  });
  it("puts half the peak at the beam angle and a tenth at the field angle", () => {
    const p = { beamAngle: 20, fieldAngle: 36 };
    expect([0, 10, 18].map((a) => Number(beamShape(p, a).toFixed(9)))).toEqual([1, 0.5, 0.1]);
    expect(beamShape(p, -10)).toBe(beamShape(p, 10));
    expect([beamShape({ beamAngle: 20 }, 9.9), beamShape({ beamAngle: 20 }, 10.1)]).toEqual([1, 0]);
  });
  it("gives the closed-form peak of an even cone, and all the lumens back from a soft beam", () => {
    // A 120° cone is π steradians: 2π(1 − cos 60°).
    expect(peakCandela({ beamAngle: 120, lumens: 1000 })).toBeCloseTo(1000 / Math.PI, 9);
    expect(peakCandela({ beamAngle: 26 })).toBeNull();
    // An independent sum over solid angle, by midpoints on u = cos θ instead of θ.
    const p = { beamAngle: 20, fieldAngle: 36, lumens: 10000 }, peak = peakCandela(p)!, n = 200000;
    let lumens = 0;
    for (let i = 0; i < n; i++) lumens += (2 * Math.PI * peak * beamShape(p, (Math.acos((i + 0.5) / n) * 180) / Math.PI)) / n;
    expect(lumens).toBeCloseTo(10000, 0);
  });
  it("falls to a quarter at twice the distance and follows the level", () => {
    const p = { beamAngle: 120, lumens: Math.PI * 800 };
    expect(centreLux(p, 2)).toBeCloseTo(200, 9);
    expect(centreLux(p, 4)).toBeCloseTo(50, 9);
    expect(centreLux({ ...p, level: 0.5 }, 2)).toBeCloseTo(100, 9);
    expect(centreLux({ beamAngle: 26 }, 2)).toBeNull();
    expect(centreLux(p, 0)).toBeNull();
  });
  it("matches published black-body points and runs from amber to blue", () => {
    // CIE illuminant A, 2856 K, and the 6500 K point of the Planckian locus.
    for (const [kelvin, x, y] of [[2856, 0.4476, 0.4074], [6500, 0.3135, 0.3237], [4000, 0.3805, 0.3768], [2000, 0.5267, 0.4133]]) {
      const at = planckianXy(kelvin);
      expect(Math.abs(at.x - x), `${kelvin} x`).toBeLessThan(0.0015);
      expect(Math.abs(at.y - y), `${kelvin} y`).toBeLessThan(0.0015);
    }
    const [warm, neutral, cold] = [kelvinRgb(2700), kelvinRgb(6500), kelvinRgb(12000)];
    expect(warm[0]).toBe(1); expect(warm[2]).toBeLessThan(0.25);
    expect(Math.min(...neutral)).toBeGreaterThan(0.93);
    expect(cold[2]).toBe(1); expect(cold[0]).toBeLessThan(0.75);
  });
  it("says in a pack what the lighting files leave out, and shows the change between takes", () => {
    const light = (params: FixtureParams, over = {}) => obj("f", { kind: "fixture", name: "Key", params, ...over });
    expect(fixtureLightWarning([light(old)])).toBeNull();
    expect(fixtureLightWarning([light({ ...old, gobo: "window" }, { visible: false })])).toBeNull();
    expect(fixtureLightWarning([light({ ...old, gobo: "window" })])).toMatch(/^Key: .*gobo are kept only as Scenographist data/);
    const scene = (params: FixtureParams) => ({ id: "s", projectId: "p", title: "L", discipline: "stage" as const, revision: 1, settings: {}, bounds: { width: 10, depth: 10, height: 6 }, objects: [light(params)] });
    expect(JSON.stringify(revisionDelta({ takeId: "A", scene: scene(old) }, { takeId: "B", scene: scene({ ...old, lumens: 9000, gobo: "dots" }) }))).toMatch(/9000|9,000/);
  });
});
