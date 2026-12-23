import { describe, expect, it } from "vitest";
import "../../shared/registrations";
import { orbit, pathPose, pathReport, type Dolly } from "../../shared/lens/film/path-preview";
import { rotate } from "../../shared/lens/geometry";
import { shotBoard } from "../../shared/lens/film/shot-board";
import { TICKS_PER_SECOND } from "../../shared/playback/ticks";
import type { Scene, SceneObject } from "../../shared/scene";

const object = (id: string, kind: string, x: number, y: number, z: number, params = {}): SceneObject => ({
  id, kind, name: id, parentId: null, group: kind === "camera" ? "cameras" : "set", role: "", params, position: { x, y, z }, rotation: { x: 0, y: 0, z: 0 },
  size: { width: 1, height: 1, depth: 1 }, status: "blockout", asset: null, material: null, notes: null, visible: true, locked: false, provenance: "exact",
});
const optics = { sensorFormat: "Full frame", sensorWidth: 36, sensorHeight: 24, focalLength: 35, focusDistance: 4, aperture: 2.8, aspect: "16:9" };
const start = { position: { x: 0, y: 1.6, z: 4 }, rotation: { x: 0, y: 0, z: 0 } };
const pivot = { x: 0, y: 1, z: 0 };
const turn = (sweep: number, from = start): Dolly => {
  const result = orbit(from, pivot, sweep);
  if (!result.ok) throw new Error(result.reason);
  return result.dolly;
};
const cue = (id: string, order: number, trigger: object) => ({ id, order, stopId: "stop-2", trigger, changes: [] });
function scene(over: { range?: object | null; cues?: object[]; rate?: object; dolly?: Dolly | null } = {}): Scene {
  const { range = { firstFrame: 24, frameCount: 97, rate: { num: 24, den: 1 } }, cues = [], rate = { num: 24, den: 1 }, dolly = null } = over;
  return {
    id: "s", projectId: "p", title: "Orbit", discipline: "film", revision: 7, bounds: { width: 20, depth: 20, height: 8 },
    objects: [object("cam", "camera", 0, 1.6, 4, optics), object("plinth", "box", 0, 1, 0), object("lamp", "box", 0, 1.6, -4)],
    settings: {
      "lens-film": { shots: [{ id: "shot", number: 1, cameraId: "cam", size: "WS", lens: 35, cameraHeight: 1.6, movement: "", notes: "", thumbnail: null, dolly,
        continuity: { marks: [{ objectId: "plinth", role: "prop" }, { objectId: "lamp", role: "eyeline" }, { objectId: "gone", role: "performer" }], ledWallId: null, range, focusOverride_m: null, framingNotes: "" } }] },
      "playback-score": { version: 1, frameRate: rate, durationTicks: 60 * TICKS_PER_SECOND, loop: null, tracks: [], cues },
    },
  };
}
const near = (a: { x: number; y: number; z: number }, x: number, y: number, z: number) => {
  expect(a.x).toBeCloseTo(x, 6); expect(a.y).toBeCloseTo(y, 6); expect(a.z).toBeCloseTo(z, 6);
};

describe("orbit", () => {
  it("turns the camera counter-clockwise from above and keeps it aimed at the pivot", () => {
    const quarter = turn(90);
    near(quarter.end.position, 4, 1.6, 0);
    near(rotate({ x: 0, y: 0, z: -1 }, quarter.end.rotation), -1, 0, 0);
    near(turn(-90).end.position, -4, 1.6, 0);
  });
  it("stays on the circle and aimed at every point, also when the camera is tilted", () => {
    const tilted = turn(300, { ...start, rotation: { x: -15, y: 0, z: 0 } });
    for (let i = 0; i <= 90; i++) {
      const pose = pathPose(tilted, i / 90), radius = Math.hypot(pose.position.x, pose.position.z), aim = rotate({ x: 0, y: 0, z: -1 }, pose.rotation);
      // 2 degree chords fall short of a 4 m circle by at most 0.61 mm.
      expect(radius).toBeLessThanOrEqual(4 + 1e-9);
      expect(radius).toBeGreaterThan(4 - 0.00062);
      expect(Math.hypot(aim.x + (pose.position.x / radius) * Math.cos(Math.PI / 12), aim.z + (pose.position.z / radius) * Math.cos(Math.PI / 12))).toBeLessThan(1e-3);
      expect(aim.y).toBeCloseTo(-Math.sin(Math.PI / 12), 9);
    }
  });
  it("fits the saved shot format at a full turn", () => {
    expect(turn(360).path).toHaveLength(181);
    expect(turn(0.5).path).toHaveLength(2);
  });
  it.each([[0], [361], [NaN]])("refuses a turn of %s", sweep => expect(orbit(start, pivot, sweep).ok).toBe(false));
  it("refuses a rolled camera and a pivot under the camera", () => {
    expect(orbit({ ...start, rotation: { x: 0, y: 0, z: 5 } }, pivot, 90)).toMatchObject({ ok: false, reason: expect.stringContaining("rolled") });
    expect(orbit(start, { x: 0, y: 0, z: 4 }, 90)).toMatchObject({ ok: false, reason: expect.stringContaining("pivot") });
  });
  it("plays an older straight dolly as before, and ignores points that do not join its ends", () => {
    const end = { position: { x: 4, y: 1.6, z: 4 }, rotation: { x: 0, y: 20, z: 0 } };
    for (const path of [[], [{ x: 9, y: 9, z: 9 }, end.position], [start.position, { x: 2, y: 1.6, z: 4 }, end.position]]) {
      const pose = pathPose({ start, end, path }, 0.25);
      near(pose.position, 1, 1.6, 4);
      expect(pose.rotation.y).toBe(5);
    }
  });
});

describe("path report", () => {
  it("measures the path and the jump at the loop seam", () => {
    const quarter = pathReport(scene(), "shot", turn(90))!;
    expect(quarter.length_m).toBeCloseTo(2 * Math.PI, 2);
    expect(quarter.seam.gap_m).toBeCloseTo(4 * Math.SQRT2, 6);
    expect(quarter.seam.aim_deg).toBeCloseTo(90, 6);
    expect(quarter.seam.meets).toBe(false);
    expect(pathReport(scene(), "shot", turn(360))!.seam).toMatchObject({ meets: true });
  });
  it("reports each mark without moving it, and says when the saved shot kept it in frame", () => {
    const before = scene(), copy = structuredClone(before);
    const [plinth, lamp, gone] = pathReport(before, "shot", turn(180))!.marks;
    expect(plinth).toMatchObject({ objectId: "plinth", inFrame: 1, newlyLost: false });
    expect(plinth.nearest_m).toBeCloseTo(Math.hypot(4, 0.6), 2);
    // The lamp is on the circle opposite the start, so the camera ends on it.
    expect(lamp.newlyLost).toBe(true);
    expect(lamp.inFrame).toBeLessThan(1);
    expect(lamp.nearest_m).toBeCloseTo(0, 6);
    expect(gone).toMatchObject({ position_m: null, inFrame: null, newlyLost: false });
    expect(before).toEqual(copy);
  });
  it("does not call a mark newly lost when the saved shot already lost it", () => {
    expect(pathReport(scene({ dolly: turn(180) }), "shot", turn(170))!.marks[1]).toMatchObject({ objectId: "lamp", newlyLost: false });
  });
  it("reports a jump when only the position differs at the seam", () => {
    const end = { position: { x: 1, y: 1.6, z: 4 }, rotation: { ...start.rotation } };
    expect(pathReport(scene(), "shot", { start, end, path: [start.position, end.position] })!.seam).toEqual({ gap_m: 1, aim_deg: 0, meets: false });
  });
  it("places timed and manual cues by frame, keeps their IDs and lists what has no place", () => {
    const at = (seconds: number) => seconds * TICKS_PER_SECOND;
    const report = pathReport(scene({ cues: [
      cue("go", 2, { type: "manual", at: at(3) }), cue("fade", 1, { type: "time", at: at(3) }), cue("first", 0, { type: "time", at: at(1) }),
      cue("last", 0, { type: "time", at: at(5) }), cue("early", 0, { type: "time", at: at(0.9) }), cue("late", 0, { type: "time", at: at(5) + at(1) / 24 }),
      cue("door", 0, { type: "zone-entry", zoneId: "z", after: 0, rearm: "once" }),
    ] }), "shot", turn(90))!;
    // The shot runs from frame 24 to 120, so 3 s (frame 72) is halfway: 45 degrees round.
    expect(report.cues.map(c => [c.cueId, c.frame, c.s, c.waitsForGo, c.stopId])).toEqual([
      ["first", 24, 0, false, "stop-2"], ["fade", 72, 0.5, false, "stop-2"], ["go", 72, 0.5, true, "stop-2"], ["last", 120, 1, false, "stop-2"]]);
    // Halfway falls inside a 2 degree chord, so it may sit up to 0.61 mm inside the circle.
    const { x, z } = report.cues[1].position_m;
    expect(Math.hypot(x - Math.SQRT2 * 2, z - Math.SQRT2 * 2)).toBeLessThan(0.00062);
    expect(report.unsupported.join(" ")).toContain("Cue door starts when a visitor enters a zone");
  });
  it("says why cues are missing", () => {
    const cues = [cue("fade", 1, { type: "time", at: TICKS_PER_SECOND })];
    const noRange = pathReport(scene({ range: null, cues }), "shot", turn(90))!, otherRate = pathReport(scene({ rate: { num: 25, den: 1 }, cues }), "shot", turn(90))!;
    expect(noRange.cues).toEqual([]);
    expect(noRange.unsupported.join(" ")).toContain("no frame range");
    expect(otherRate.cues).toEqual([]);
    expect(otherRate.unsupported.join(" ")).toContain("different frame rates");
    expect(pathReport(scene(), "missing", turn(90))).toBeNull();
  });
  it("carries a saved orbit in the shot board with the same shot, camera and mark IDs", async () => {
    const dolly = turn(90), before = (await shotBoard(scene())).shots[0], after = (await shotBoard(scene({ dolly }))).shots[0];
    expect(after).toMatchObject({ id: "shot", dolly, camera: { id: "cam" } });
    expect(after.marks).toEqual(before.marks);
    expect(after.dependencyDigest).not.toBe(before.dependencyDigest);
  });
});
