import "../../shared/registrations";
import { describe, expect, it } from "vitest";
import type { Scene, SceneObject } from "../../shared/scene";
import { NATIVE_COMPOSITION_KEY } from "../../shared/native/composition";
import { EXPERIENCE_KEY, newExperience } from "../../shared/lens/experience/saved";
import { stuckIn, WALKER, walkerFor, walkSolids, walkStart, walkStep } from "../../shared/lens/games/walk";

const bounds = { width: 20, depth: 12, height: 6 };
const object = (over: Partial<SceneObject> & Pick<SceneObject, "id" | "kind">): SceneObject => ({ parentId: null, name: over.id, group: "set", role: "", params: {}, position: { x: 0, y: 0.5, z: 0 },
  size: { width: 1, height: 1, depth: 1 }, rotation: { x: 0, y: 0, z: 0 }, status: "blockout", asset: null, material: null, notes: null, visible: true, locked: false, provenance: "exact", ...over }) as SceneObject;
const solids = (objects: SceneObject[], settings: Scene["settings"] = {}) => walkSolids({ objects, settings });
/** Walks towards a point in 5 cm steps; where it ends. */
function walk(objects: SceneObject[], from: [number, number], to: [number, number], who = WALKER) {
  const list = solids(objects);
  let p = { x: from[0], y: 0, z: from[1] };
  for (let i = 0; i < 1000; i++) {
    const dx = to[0] - p.x, dz = to[1] - p.z, d = Math.hypot(dx, dz);
    if (d < 0.01) break;
    const s = Math.min(0.05, d) / d, next = walkStep(p, { x: dx * s, z: dz * s }, list, who, bounds);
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
  it("goes through an ordinary 0.9 m door whichever way its wall is turned, off centre too, and as a game player", () => {
    const player = walkerFor({ discipline: "game", settings: {} });
    for (let y = 0; y < 180; y += 15) for (const off of [-0.15, 0, 0.15]) for (const who of off ? [WALKER] : [WALKER, player]) {
      const a = (y * Math.PI) / 180, side = [Math.cos(a) * off, -Math.sin(a) * off], out = [Math.sin(a) * 3, Math.cos(a) * 3], rotation = { x: 0, y, z: 0 };
      const end = walk([wall({ rotation }), door({ position: { x: 0, y: 1.05, z: 0 }, size: { width: 0.9, height: 2.1, depth: 0.2 }, rotation })], [side[0] + out[0], side[1] + out[1]], [side[0] - out[0], side[1] - out[1]], who);
      expect(Math.hypot(end.x - side[0] + out[0], end.z - side[1] + out[1]), `${y} degrees, ${off} m, radius ${who.capsuleRadius}`).toBeLessThan(0.1);
      expect(walk([wall({ rotation })], [out[0], out[1]], [-out[0], -out[1]], who), `no door at ${y}`).not.toMatchObject({ x: expect.closeTo(-out[0], 0), z: expect.closeTo(-out[1], 0) });
    }
  });
  it("opens the doors of thick, slightly tilted and flipped walls, and those a little proud of their wall, but no window", () => {
    const passes = (w: Partial<SceneObject>, d: Partial<SceneObject>) => walk([wall(w), door({ parentId: "wall", ...d })], [1, 3], [1, -3]).z < -2.9;
    expect(passes({ size: { width: 8, height: 3, depth: 1.2 } }, { size: { width: 1, height: 2.1, depth: 1.2 } })).toBe(true);
    expect(passes({}, { position: { x: 1, y: 1.05, z: 0.11 } })).toBe(true);
    expect(passes({ rotation: { x: 1, y: 0, z: 0 } }, {})).toBe(true);
    expect(passes({ rotation: { x: 180, y: 0, z: 180 } }, {})).toBe(true);
    expect(passes({}, { params: { type: "window" } })).toBe(false);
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
    const list = solids([wall()]), p = { x: 0, y: 0, z: 0.36 };
    const slid = walkStep(p, { x: 0.05, z: -0.05 }, list, WALKER, bounds);
    expect([slid.x, slid.z]).toEqual([expect.closeTo(0.05, 5), expect.closeTo(0.36, 5)]);
  });
  it("walks a raked floor, not a slope past the limit, and is let out of what is put on it", () => {
    // 8 m deep at 5 degrees: about 0.35 m up and down from its middle.
    const rake = object({ id: "rake", kind: "platform", position: { x: 0, y: 0.35, z: 0 }, size: { width: 6, height: 0.1, depth: 8 }, rotation: { x: 5, y: 0, z: 0 } });
    expect(walk([rake], [0, 5], [0, -3]).y + walk([rake], [0, -5], [0, 3]).y).toBeGreaterThan(0.6);
    const steep = object({ id: "steep", kind: "ramp", position: { x: 0, y: 2.5, z: 0 }, size: { width: 2, height: 5, depth: 1 } });
    expect(walk([steep], [0, -3], [0, 0.4]).y).toBe(0);
    const dropped = solids([object({ id: "crate", kind: "box", position: { x: 0.65, y: 1, z: 0 }, size: { width: 1, height: 2, depth: 1 } })]), p = { x: 0, y: 0, z: 0 };
    expect(walkStep(p, { x: 0.05, z: 0 }, dropped, WALKER, bounds)).toBe(p);
    expect(walkStep(p, { x: -0.05, z: 0 }, dropped, WALKER, bounds).x).toBeCloseTo(-0.05, 5);
  });
  describe("somebody covered by things that appear", () => {
    const ways = Array.from({ length: 8 }, (_, k) => ({ x: Math.cos((k * Math.PI) / 4) * 0.05, z: Math.sin((k * Math.PI) / 4) * 0.05 }));
    /** Tries each of eight ways, and the one to its left or right where it stops; how many of them end outside of everything. */
    const escapes = (list: ReturnType<typeof solids>, from: { x: number; z: number }) => ways.filter((_, k) => {
      let p = { x: from.x, y: 0, z: from.z };
      for (let i = 0; i < 400 && stuckIn(p, list, WALKER).length; i++) { const next = [k, k + 1, k + 7].map((w) => walkStep(p, ways[w % 8], list, WALKER, bounds)).find((n) => n !== p); if (!next) return false; p = next; }
      return !stuckIn(p, list, WALKER).length;
    }).length;
    const crate = (id: string, x: number, z: number, width: number, depth: number, turn = 0) => object({ id, kind: "box", position: { x, y: 1, z }, size: { width, height: 2, depth }, rotation: { x: 0, y: turn, z: 0 } });
    it("can walk out from between two that overlap", () => {
      // Each one's nearest way out leads further into the other.
      const list = solids([crate("a", -0.6, 0, 1.6, 3), crate("b", 0.6, 0, 1.6, 3)]);
      expect(stuckIn({ x: 0, y: 0, z: 0 }, list, WALKER)).toHaveLength(2);
      expect(escapes(list, { x: 0, z: 0 })).toBeGreaterThan(1);
    });
    it("can walk out in some way from any two or three, wherever they stand", () => {
      let seed = 7, tried = 0;
      const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647, between = (a: number, b: number) => a + (b - a) * random();
      for (let i = 0; i < 40; i++) {
        const list = solids(Array.from({ length: 2 + (i % 2) }, (_, k) => crate(`c${k}`, between(-0.8, 0.8), between(-0.8, 0.8), between(0.5, 3), between(0.5, 3), between(0, 90))));
        if (stuckIn({ x: 0, y: 0, z: 0 }, list, WALKER).length < 2) continue;
        tried++;
        expect(escapes(list, { x: 0, z: 0 }), `layout ${i}`).toBeGreaterThan(0);
      }
      expect(tried).toBeGreaterThan(30);
    });
    it("is let out beside a wall, never through it", () => {
      const beside = [wall({ size: { width: 20, height: 3, depth: 0.1 } }), crate("c", 0, 0.9, 1.5, 1.6)], list = solids(beside);
      for (const move of ways) {
        let p = { x: 0.1, y: 0, z: 0.35 };
        for (let i = 0; i < 100; i++) p = walkStep(p, move, list, WALKER, bounds);
        expect(p.z).toBeGreaterThan(0.29);
      }
      expect(escapes(list, { x: 0.1, z: 0.35 })).toBeGreaterThan(0);
    });
  });
  it("is stopped by native assets, which are drawn from the composition and not from the objects", () => {
    const settings = { [NATIVE_COMPOSITION_KEY]: { version: 1, units: "m", id: "c", revision: 0, definitions: [{ version: 1, units: "m", id: "d", revision: 0, kind: "panel", name: "Panel", width: 3, height: 2, depth: 0.2 }],
      instances: [{ id: "i", definitionId: "d", parentId: null, position: [2, 0, 1], rotation: [0, 90, 0], locked: false, materialOverrides: {} }] } };
    const list = solids([], settings), go = (x: number) => { let p = { x: 4, y: 0, z: x }; for (let i = 0; i < 80; i++) p = walkStep(p, { x: -0.05, z: 0 }, list, WALKER, bounds); return p.x; };
    // Turned a quarter, it is 3 m long in z, from -0.5 to 2.5.
    expect(go(1)).toBeCloseTo(2.35, 1);
    expect(go(3)).toBeCloseTo(0, 1);
  });
  it("keeps up in a large scene of turned objects", () => {
    const many = solids(Array.from({ length: 1000 }, (_, i) => object({ id: `p${i}`, kind: "platform", position: { x: (i % 40) / 2 - 10, y: 4, z: Math.floor(i / 40) / 2 - 6 }, size: { width: 6, height: 0.2, depth: 6 }, rotation: { x: 0, y: i, z: 0 } })));
    expect(many).toHaveLength(1000);
    expect(walkStep({ x: 0, y: 0, z: 0 }, { x: 0.05, z: 0 }, many, WALKER, bounds).x).toBeCloseTo(0.05, 5);
  });
  it("stays inside the scene", () => {
    expect(walk([], [9, 0], [30, 0]).x).toBe(10);
  });
  it("starts at the front looking in, along the route when there is one, and beside what is in the way", () => {
    const scene = (objects: SceneObject[], settings = {}) => ({ objects, bounds, settings }) as Pick<Scene, "objects" | "bounds" | "settings">;
    const start = (s: ReturnType<typeof scene>) => walkStart(s, walkSolids(s), WALKER);
    expect(start(scene([]))).toEqual({ x: 0, y: 0, z: 5, yaw: 0 });
    const plan = { ...newExperience({ bounds }, "exhibition-event"), routes: [{ id: "r", name: "Route", points: [{ x: -8, z: 3 }, { x: -4, z: 3 }], targetWidthM: 1, assumedSpeedMps: null, waypointIds: ["a", "b"], segmentIds: ["s"], zoneIds: [], stopIds: [] }] };
    expect(start(scene([], { [EXPERIENCE_KEY]: plan }))).toMatchObject({ x: -8, z: 3, yaw: expect.closeTo(-90, 5) });
    const block = object({ id: "block", kind: "box", position: { x: 0, y: 1, z: 5 }, size: { width: 2, height: 2, depth: 1 } });
    const beside = start(scene([block]))!;
    expect(Math.abs(beside.x) > 1.2 || beside.z < 4.3).toBe(true);
    expect(start(scene([object({ id: "full", kind: "box", position: { x: 0, y: 1, z: 0 }, size: { width: 20, height: 2, depth: 12 } })]))).toBeNull();
    // A deck over the whole scene is stood on, also when a strip of floor is left in front of it.
    for (const [height, depth] of [[1, 12], [0.3, 12], [1, 11]])
      expect(start(scene([object({ id: "deck", kind: "platform", position: { x: 0, y: height / 2, z: 0 }, size: { width: 20, height, depth } })]))).toMatchObject({ x: 0, y: height, z: 5 });
  });
  it("starts at a chosen place instead, on the level it was saved from, or at the nearest free one", () => {
    const route = { ...newExperience({ bounds }, "exhibition-event"), routes: [{ id: "r", name: "Route", points: [{ x: -8, z: 3 }, { x: -4, z: 3 }], targetWidthM: 1, assumedSpeedMps: null, waypointIds: ["a", "b"], segmentIds: ["s"], zoneIds: [], stopIds: [] }] };
    const upper = object({ id: "upper", kind: "platform", position: { x: 0, y: 2.9, z: 0 }, size: { width: 6, height: 0.2, depth: 6 } }), crate = object({ id: "crate", kind: "box", position: { x: 6, y: 1, z: 0 }, size: { width: 1, height: 2, depth: 1 } });
    const scene = { objects: [upper, crate], bounds, settings: { [EXPERIENCE_KEY]: route } }, list = walkSolids(scene);
    const at = (place?: Parameters<typeof walkStart>[3]) => walkStart(scene, list, WALKER, place);
    expect(at()).toMatchObject({ x: -8, z: 3 });
    // A plain place is on the floor and looks upstage, not along the route.
    expect(at({ x: 0, z: 0 })).toEqual({ x: 0, y: 0, z: 0, yaw: 0 });
    // Standing, then seated, on the upper floor; under it; and far above, which is the floor again.
    expect(at({ x: 0, z: 0, eye: 4.6, toward: { x: 3, z: 0 } })).toMatchObject({ y: 3, yaw: -90 });
    expect(at({ x: 0, z: 0, eye: 4.2 })).toMatchObject({ y: 3 });
    expect(at({ x: 0, z: 0, eye: 1.6 })).toMatchObject({ y: 0 });
    expect(at({ x: 0, z: 0, eye: 20 })).toMatchObject({ y: 0 });
    const beside = at({ x: 6, z: 0 })!;
    expect(Math.hypot(beside.x - 6, beside.z)).toBeGreaterThan(0.7);
    expect(at({ x: 40, z: 0 })).toMatchObject({ x: 10, z: 0 });
  });
  it("stays beside what fills a chosen place in a large scene too", () => {
    const crate = object({ id: "crate", kind: "box", position: { x: 0, y: 1, z: 0 }, size: { width: 1, height: 2, depth: 1 } }), scene = { objects: [crate], bounds: { width: 100, depth: 100, height: 6 }, settings: {} };
    const at = walkStart(scene, walkSolids(scene), WALKER, { x: 0, z: 0 })!;
    expect(Math.hypot(at.x, at.z)).toBeLessThan(1.6);
  });
  it("uses the game's own player in a game scene", () => {
    expect(walkerFor({ discipline: "stage", settings: {} })).toBe(WALKER);
    expect(walkerFor({ discipline: "game", settings: {} })).toMatchObject({ eyeHeight: 1.65, fast: 6, speed: 3 });
  });
});
