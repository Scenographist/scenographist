import { describe, expect, it } from "vitest";
import { deviceToSite, levelFloor, registerSite, siteToDevice, takeToDevice } from "../../shared/xr/ar-register";
import { place, solveCalibration, type SurveyedReference } from "../../shared/xr/calibration";
import { add, rotateY, vec, type Vec3 } from "../../shared/xr/space";

const provenance = { method: "total-station" as const, by: "fixture", at: "2026-12-27T08:00:00Z" };
/** The site is turned 90 degrees from the take and starts elsewhere. */
const site = (take: Vec3) => add(rotateY(take, Math.PI / 2), vec(20, 0.5, -7));
const ref = (id: string, take: Vec3): SurveyedReference => ({ id, take, site: site(take), unit: "m", provenance, verified: true });
const A = vec(0, 0, 0), B = vec(6, 0, 2), C = vec(3, 0, -4);
const solved = solveCalibration({ takeId: "take", references: [ref("A", A), ref("B", B)], floorNormal: vec(0, 1, 0), observedAt: provenance.at, id: "cal" });
if (!solved.ok) throw new Error(solved.error);
const cal = solved.calibration;
/** And the session started at some third place, facing another way. */
const device = (at: Vec3) => add(rotateY(at, -1.1), vec(-3, -1.2, 4));
const near = (got: Vec3, want: Vec3, within = 1e-9) => { for (const k of ["x", "y", "z"] as const) expect(Math.abs(got[k] - want[k])).toBeLessThan(within); };

describe("tying an AR session to the survey (#385)", () => {
  it("places the whole take from two marks, and reads a third back in site coordinates", () => {
    const r = registerSite(cal, [device(site(A)), device(site(B))], 0.1);
    if (!r.ok) throw new Error(r.error);
    expect(r.registration.mismatchM).toBeLessThan(1e-9);
    const turn = takeToDevice(cal, r.registration);
    for (const p of [A, B, C, vec(1, 2.5, 9)]) {
      near(add(rotateY(p, turn.yaw), turn.translation), device(site(p)));
      near(deviceToSite(r.registration, device(site(p))), place(cal, p));
      near(siteToDevice(r.registration, deviceToSite(r.registration, p)), p);
    }
  });
  it("shares a small pointing error between the marks and reports it", () => {
    const long = device(site(vec(6.06, 0, 2.02)));
    const r = registerSite(cal, [device(site(A)), long], 0.1);
    if (!r.ok) throw new Error(r.error);
    expect(r.registration.mismatchM).toBeCloseTo(Math.hypot(6.06, 2.02) - Math.hypot(6, 2), 9);
    expect(Math.hypot(...Object.values(deviceToSite(r.registration, long)).map((v, i) => v - Object.values(site(B))[i]))).toBeCloseTo(r.registration.mismatchM / 2, 9);
  });
  it("compares with the survey as typed, not with the take", () => {
    const high = { ...ref("B", B), site: add(site(B), vec(0, 0.4, 0)) };
    const typed = solveCalibration({ takeId: "take", references: [ref("A", A), high], floorNormal: vec(0, 1, 0), observedAt: provenance.at, id: "typed" });
    if (!typed.ok) throw new Error(typed.error);
    const r = registerSite(typed.calibration, [device(site(A)), device(high.site)], 0.1);
    if (!r.ok) throw new Error(r.error);
    expect(r.registration.heightMismatchM).toBeLessThan(1e-9);
    near(deviceToSite(r.registration, device(high.site)), high.site);
    expect(registerSite(typed.calibration, [device(site(A)), device(site(B))], 0.1)).toMatchObject({ ok: false, error: expect.stringContaining("0.00 m here and 0.40 m in the survey") });
  });
  it("refuses marks at the wrong height, and reports a small difference", () => {
    const raised = (by: number) => add(device(site(B)), vec(0, by, 0));
    expect(registerSite(cal, [device(site(A)), raised(0.75)], 0.1)).toMatchObject({ ok: false, error: expect.stringContaining("differ in height by 0.75 m here and 0.00 m in the survey") });
    const r = registerSite(cal, [device(site(A)), raised(-0.04)], 0.1);
    if (!r.ok) throw new Error(r.error);
    expect(r.registration.heightMismatchM).toBeCloseTo(0.04, 9);
    expect(r.registration.mismatchM).toBeLessThan(1e-9);
  });
  it("refuses the wrong marks, the same mark twice and a missing position", () => {
    expect(registerSite(cal, [device(site(A)), device(site(C))], 0.1)).toMatchObject({ ok: false, error: expect.stringContaining("apart in the survey") });
    expect(registerSite(cal, [device(site(A)), device(site(vec(0.1, 0, 0)))], 9)).toMatchObject({ ok: false, error: expect.stringContaining("same place") });
    expect(registerSite(cal, [device(site(A)), vec(NaN, 0, 0)], 9)).toMatchObject({ ok: false });
  });
  it("reads a nearly level floor as level and passes a steep surface on", () => {
    expect(levelFloor(vec(0.05, 1, 0))).toEqual(vec(0, 1, 0));
    expect(levelFloor(vec(1, 1, 0))).toEqual(vec(1, 1, 0));
    expect(levelFloor(vec(0, -1, 0))).toEqual(vec(0, -1, 0));
    expect(levelFloor(null)).toBeNull();
  });
});
