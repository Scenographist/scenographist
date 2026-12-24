import "../../shared/registrations";
import { describe, expect, it } from "vitest";
import type { Scene, SceneObject } from "../../shared/scene";
import { EXPERIENCE_KEY, newExperience } from "../../shared/lens/experience/saved";
import { WALKER, walkerFor, walkSolids, walkStart, walkStep } from "../../shared/lens/games/walk";

const bounds = { width: 20, depth: 12, height: 6 };
const object = (over: Partial<SceneObject> & Pick<SceneObject, "id" | "kind">): SceneObject => ({ parentId: null, name: over.id, group: "set", role: "", params: {}, position: { x: 0, y: 0.5, z: 0 },
  size: { width: 1, height: 1, depth: 1 }, rotation: { x: 0, y: 0, z: 0 }, status: "blockout", asset: null, material: null, notes: null, visible: true, locked: false, provenance: "exact", ...over }) as SceneObject;
/** Walks towards a point in 5 cm steps; where it ends. */
function walk(objects: SceneObject[], from: [number, number], to: [number, number]) {
  const list = walkSolids(objects);
  let p = { x: from[0], y: 0, z: from[1] };
  for (let i = 0; i < 1000; i++) {
    const dx = to[0] - p.x, dz = to[1] - p.z, d = Math.hypot(dx, dz);
    if (d < 0.01) break;
    const s = Math.min(0.05, d) / d, next = walkStep(p, { x: dx * s, z: dz * s }, list, WALKER, bounds);
    if (next === p) break;
    p = next;
  }
  return p;
}
const wall = (over: Partial<SceneObject> = {}) => object({ id: "wall", kind: "wall", position: { x: 0, y: 1.5, z: 0 }, size: { width: 8, height: 3, depth: 0.2 }, ...over });
const door = (over: Partial<SceneObject> = {}) => object({ id: "door", kind: "opening", params: { type: "door" }, position: { x: 1, y: 1.05, z: 0 }, size: { width: 1, height: 2.1, depth: 0.2 }, ...over });

describe("walking a scene", () => {
  it("is stopped by a wall and goes through its door, whether or not the door names the wall", () => {
    expect(walk([wall()], [1, 3], [1, -3]).z).toBeGreaterThan(0.3);
    expect(walk([wall(), door({ parentId: "wall" })], [1, 3], [1, -3]).z).toBeCloseTo(-3, 1);
    expect(walk([wall(), door()], [1, 3], [1, -3]).z).toBeCloseTo(-3, 1);
    expect(walk([wall(), door()], [-2, 3], [-2, -3]).z).toBeGreaterThan(0.3);
    expect(walk([wall(), door({ parentId: "other" })], [1, 3], [1, -3]).z).toBeGreaterThan(0.3);
  });
  it("does not go through a window, a door too low or too narrow, or a door that is hidden", () => {
    for (const over of [{ params: { type: "window" }, position: { x: 1, y: 1.6, z: 0 }, size: { width: 1, height: 1, depth: 0.2 } }, { position: { x: 1, y: 0.7, z: 0 }, size: { width: 1, height: 1.4, depth: 0.2 } },
      { size: { width: 0.4, height: 2.1, depth: 0.2 } }, { visible: false }] as Partial<SceneObject>[])
      expect(walk([wall(), door(over)], [1, 3], [1, -3]).z, JSON.stringify(over)).toBeGreaterThan(0.2);
  });
  it("follows a wall at an angle, and its door turns with it", () => {
    const turned = { rotation: { x: 0, y: 45, z: 0 } };
    // 2 m to the side of the turned wall is free: a box round the whole wall would reach 2.9 m.
    expect(walk([wall(turned)], [5, 3], [2.2, 0]).x).toBeCloseTo(2.2, 1);
    expect(walk([wall(turned)], [3, 3], [-3, -3])).toMatchObject({ x: expect.closeTo(0.35, 0) });
    const middle = door({ position: { x: 0, y: 1.05, z: 0 }, size: { width: 1.4, height: 2.1, depth: 0.2 }, ...turned });
    const through = walk([wall(turned), middle], [3, 3], [-3, -3]);
    expect([through.x, through.z].map((v) => Math.round(v))).toEqual([-3, -3]);
  });
  it("climbs stairs and a ramp onto a stage, but not the stage itself, and steps down again", () => {
    const stage = object({ id: "stage", kind: "platform", position: { x: 0, y: 0.5, z: -3 }, size: { width: 6, height: 1, depth: 4 } });
    const stair = object({ id: "stair", kind: "stair", params: { riser: 0.17, going: 0.28 }, position: { x: 0, y: 0.5, z: 0 }, size: { width: 1.5, height: 1, depth: 2 }, rotation: { x: 0, y: 180, z: 0 } });
    expect(walk([stage], [0, 4], [0, -3]).y).toBe(0);
    expect(walk([stage, stair], [0, 4], [0, -3])).toMatchObject({ y: expect.closeTo(1, 5), z: expect.closeTo(-3, 1) });
    const ramp = object({ ...stair, id: "ramp", kind: "ramp", params: {}, size: { width: 1.5, height: 1, depth: 2 } });
    expect(walk([stage, ramp], [0, 4], [0, -3]).y).toBeCloseTo(1, 1);
  });
  it("walks through rooms drawn as volumes, under what is overhead, and along what it brushes", () => {
    const room = object({ id: "room", kind: "volume", size: { width: 6, height: 3, depth: 6 }, position: { x: 0, y: 1.5, z: 0 } });
    const truss = object({ id: "truss", kind: "truss", position: { x: 0, y: 4, z: 0 }, size: { width: 10, height: 0.3, depth: 0.3 } } as never);
    expect(walk([room, truss], [0, 5], [0, -5]).z).toBeCloseTo(-5, 1);
    const list = walkSolids([wall()]), p = { x: 0, y: 0, z: 0.36 };
    const slid = walkStep(p, { x: 0.05, z: -0.05 }, list, WALKER, bounds);
    expect([slid.x, slid.z]).toEqual([0.05, 0.36]);
  });
  it("stays inside the scene", () => {
    expect(walk([], [9, 0], [30, 0]).x).toBe(10);
  });
  it("starts at the front looking in, along the route when there is one, and beside what is in the way", () => {
    const scene = (objects: SceneObject[], settings = {}) => ({ objects, bounds, settings }) as Pick<Scene, "objects" | "bounds" | "settings">;
    const start = (s: ReturnType<typeof scene>) => walkStart(s, walkSolids(s.objects), WALKER);
    expect(start(scene([]))).toEqual({ x: 0, y: 0, z: 5, yaw: 0 });
    const plan = { ...newExperience({ bounds }, "exhibition-event"), routes: [{ id: "r", name: "Route", points: [{ x: -8, z: 3 }, { x: -4, z: 3 }], targetWidthM: 1, assumedSpeedMps: null, waypointIds: ["a", "b"], segmentIds: ["s"], zoneIds: [], stopIds: [] }] };
    expect(start(scene([], { [EXPERIENCE_KEY]: plan }))).toMatchObject({ x: -8, z: 3, yaw: expect.closeTo(-90, 5) });
    const block = object({ id: "block", kind: "box", position: { x: 0, y: 1, z: 5 }, size: { width: 2, height: 2, depth: 1 } });
    const beside = start(scene([block]))!;
    expect(Math.abs(beside.x) > 1.2 || beside.z < 4.3).toBe(true);
    expect(start(scene([object({ id: "full", kind: "box", position: { x: 0, y: 1, z: 0 }, size: { width: 20, height: 2, depth: 12 } })]))).toBeNull();
  });
  it("uses the game's own player in a game scene", () => {
    expect(walkerFor({ discipline: "stage", settings: {} })).toBe(WALKER);
    expect(walkerFor({ discipline: "game", settings: {} })).toMatchObject({ eyeHeight: 1.65, fast: 6, speed: 3 });
  });
});
