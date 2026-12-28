import { describe, expect, it } from "vitest";
import { filmContinuityScene } from "../../tests/fixtures/exports/film-continuity";
import { filmSettings, type LedWallParams, type Shot } from "../../shared/lens/film/schema";
import { frameShapes, readShot, shotCamera, shotsUsing } from "../../shared/lens/film/shot-review";
import { ledWallCentre } from "../../shared/lens/film/optics";
import type { Scene } from "../../shared/scene";

/** Cameras at the origin looking down -Z, 3 m up; an 8 m wall of 39° centred behind the marks. */
function reviewScene(): Scene {
  const s = filmContinuityScene();
  s.objects.find((o) => o.id === "mark-a")!.position = { x: 0, y: 3, z: -2 };
  s.objects.push({ ...s.objects.find((o) => o.id === "mark-a")!, id: "look-a", name: "Look", position: { x: 2, y: 3, z: 0 } });
  shotOf(s).continuity!.marks.push({ objectId: "look-a", role: "eyeline" });
  return s;
}
const shotOf = (s: Scene, i = 0): Shot => (s.settings["lens-film"] as { shots: Shot[] }).shots[i];
const move = (s: Scene, id: string, position: { x: number; y: number; z: number }) => { s.objects.find((o) => o.id === id)!.position = position; return s; };
const read = (s: Scene) => readShot(s, filmSettings(s).shots[0]);

describe("what a moved mark changes in a shot", () => {
  it("reads the eyeline as an angle from the lens, towards the side the frame shows", () => {
    const s = reviewScene();
    // Performer 2 m in front of the lens, looking at a point 2 m right and level with the camera: 45°.
    expect(read(s).eyeline).toMatchObject({ ok: true, side: "right", angle_deg: expect.closeTo(45, 9) });
    expect(read(move(s, "look-a", { x: -2, y: 3, z: 0 })).eyeline).toMatchObject({ side: "left" });
    // Turned round, the same target is on the other side of the frame.
    s.objects[0].rotation = { x: 0, y: 180, z: 0 };
    move(s, "mark-a", { x: 0, y: 3, z: 2 });
    expect(read(s).eyeline).toMatchObject({ side: "right", angle_deg: expect.closeTo(45, 9) });
  });

  it("reads the focus along the lens axis, against the shot's own focus", () => {
    const s = reviewScene();
    expect(read(s).focus).toEqual({ ok: true, mark_m: expect.closeTo(2, 9), focus_m: 1.25, error_m: expect.closeTo(0.75, 9) });
    // Sideways keeps the distance along the axis; the straight line would be longer.
    expect(read(move(s, "mark-a", { x: 0.4, y: 3, z: -2 })).focus).toMatchObject({ mark_m: expect.closeTo(2, 9) });
    shotOf(s).continuity!.focusOverride_m = null;
    expect(read(s).focus).toMatchObject({ focus_m: 0.5 });
    expect(read(move(s, "mark-a", { x: 0, y: 3, z: 1 })).focus).toEqual({ ok: false, reason: "The mark is behind the camera" });
  });

  it("measures the wall left between the performer and its nearer edge", () => {
    const s = reviewScene(), wall = s.objects.find((o) => o.id === "wall-coverage")!, p = wall.params as LedWallParams;
    // The camera must stand at the centre of curvature for the angles to be the wall's own.
    const centre = ledWallCentre(wall, p);
    expect([centre.x, centre.z]).toEqual([expect.closeTo(0, 9), expect.closeTo(0, 9)]);
    const arc = (deg: number) => (deg * Math.PI * p.radius) / 180;
    const mark = (deg: number) => move(s, "mark-a", { x: 2 * Math.sin((deg * Math.PI) / 180), y: 3, z: -2 * Math.cos((deg * Math.PI) / 180) });
    expect(read(mark(10)).wall).toEqual({ ok: true, margin_m: expect.closeTo(arc(9.5), 9), side: "right" });
    expect(read(mark(-10)).wall).toEqual({ ok: true, margin_m: expect.closeTo(arc(9.5), 9), side: "left" });
    // Past the edge the stage shows behind the performer, so the margin is negative.
    expect(read(mark(25)).wall).toEqual({ ok: true, margin_m: expect.closeTo(-arc(5.5), 9), side: "right" });
    p.arc = 360;
    expect(read(mark(10)).wall).toEqual({ ok: true, margin_m: null, side: null });
  });

  it("says why when a reading cannot be made", () => {
    const s = reviewScene();
    expect(read(move(s, "mark-a", { x: 0, y: 5.9, z: -2 })).wall).toEqual({ ok: false, reason: "The line over the mark passes above the wall" });
    expect(read(move(s, "mark-a", { x: 0, y: 1, z: -2 })).wall).toEqual({ ok: false, reason: "The line through the mark passes below the wall" });
    expect(read(move(s, "mark-a", { x: 0, y: 3, z: -20 })).wall).toEqual({ ok: false, reason: "The wall is not behind the mark" });
    const c = shotOf(s).continuity!;
    c.ledWallId = null;
    expect(read(s).wall).toEqual({ ok: false, reason: "No LED wall chosen" });
    c.ledWallId = "gone";
    expect(read(s).wall).toEqual({ ok: false, reason: "The LED wall is missing from the scene" });
    c.marks = [{ objectId: "mark-a", role: "prop" }];
    expect(read(s)).toMatchObject({ subjectId: "mark-a", eyeline: { ok: false, reason: "No performer mark" }, focus: { ok: true } });
    c.marks = [];
    expect(read(s)).toMatchObject({ subjectId: null, inFrame: null, focus: { ok: false, reason: "No performer or prop mark" } });
    s.objects = s.objects.filter((o) => o.id !== "cam-0");
    expect(read(s).focus).toEqual({ ok: false, reason: "The camera is missing" });
  });

  it("names only the shots that use an object", () => {
    const s = reviewScene();
    expect(shotsUsing(s, "mark-a").map((x) => x.id)).toEqual(["shot-0"]);
    expect(shotsUsing(s, "wall-coverage").map((x) => x.id)).toEqual(["shot-0", "shot-1"]);
    expect(shotsUsing(s, "cam-1").map((x) => x.id)).toEqual(["shot-1"]);
  });
});

describe("the outline of a frame", () => {
  const shapes = (s: Scene) => { const c = shotCamera(s, shotOf(s))!; return frameShapes(s, c.camera, c.optics); };
  it("puts a box where the lens does, larger as it comes nearer", () => {
    const s = reviewScene();
    s.objects = s.objects.filter((o) => o.kind === "camera" || o.id === "mark-a");
    Object.assign(s.objects.at(-1)!, { size: { width: 0.2, height: 0.2, depth: 0.2 }, rotation: { x: 0, y: 0, z: 0 } });
    // Front face at 1.9 m: 0.1 m off the axis, over half the 36 mm gate at 50 mm, is u = 0.1 / 1.9 * 100 / 36.
    expect(Math.max(...shapes(s)[0].points.map((p) => p.u))).toBeCloseTo((0.1 / 1.9) * (100 / 36), 9);
    expect(Math.max(...shapes(s)[0].points.map((p) => p.v))).toBeCloseTo((0.1 / 1.9) * (100 / 20.25), 9);
    expect(shapes(move(s, "mark-a", { x: 0, y: 3, z: 2 }))).toEqual([]);
    expect(shapes(move(s, "mark-a", { x: 9, y: 3, z: -2 }))).toEqual([]);
  });
  it("draws furthest first, leaves out hidden objects and cameras, and keeps a floor that runs under the camera", () => {
    const s = reviewScene();
    s.objects.push({ ...s.objects.find((o) => o.id === "mark-a")!, id: "floor", position: { x: 0, y: 2.5, z: 0 }, size: { width: 20, height: 0.1, depth: 20 } });
    const seen = shapes(s).map((x) => x.id);
    expect(seen).toContain("floor");
    expect(seen.at(-1)).toBe("mark-a");
    expect(seen.some((id) => id.startsWith("cam-"))).toBe(false);
    expect(shapes(s).every((x) => x.points.every((p) => Number.isFinite(p.u) && Number.isFinite(p.v)))).toBe(true);
    s.objects.find((o) => o.id === "mark-a")!.visible = false;
    expect(shapes(s).map((x) => x.id)).not.toContain("mark-a");
  });
});
