import { describe, expect, it } from "vitest";
import type { Scene, SceneObject } from "@shared/scene";
import { EXPERIENCE_KEY, newExperience } from "@shared/lens/experience/saved";
import { canvasNames, freePlaces, MAX_NAMES, planCaption, stopPoints } from "./canvas-names";

const bounds = { width: 20, height: 6, depth: 12 };
const object = (id: string, over: Partial<SceneObject> = {}) => ({ id, name: id, kind: "box", position: { x: 0, y: 0.5, z: 0 }, rotation: { x: 0, y: 0, z: 0 }, size: { width: 1, height: 1, depth: 1 }, visible: true, ...over }) as SceneObject;
const square = (x: number) => [{ x: x - 3, z: -3 }, { x: x + 3, z: -3 }, { x: x + 3, z: 3 }, { x: x - 3, z: 3 }];
const plan = (visits: string[], points: { x: number; z: number }[]) => ({ ...newExperience({ bounds }, "exhibition-event"),
  zones: [["a", "Arrival", -6], ["b", "Room of light", 0], ["c", "Archive", 6]].map(([id, name, x]) => ({ id, name, kind: "experience", outline: square(x as number), objectIds: [], notes: "" })),
  routes: [{ id: "r", name: "Visitor route", points, targetWidthM: 1, assumedSpeedMps: null, waypointIds: points.map((_, i) => `w${i}`), segmentIds: points.slice(1).map((_, i) => `s${i}`), zoneIds: visits, stopIds: visits.map((_, i) => `stop${i}`) }] }) as never;
const scene = (objects: SceneObject[], experience?: unknown) => ({ objects, bounds, settings: experience ? { [EXPERIENCE_KEY]: experience } : {} }) as unknown as Scene;

describe("names on the canvas", () => {
  it("gives the selection its size and first place, then objects from the largest, without hidden ones or worlds", () => {
    const list = canvasNames(scene([object("Small"), object("Big", { size: { width: 5, height: 2, depth: 3 } }), object("Chosen"), object("Gone", { visible: false }), object("World", { kind: "world" })]), ["Chosen"], false);
    expect(list.map((n) => `${n.kind} ${n.text}`)).toEqual(["selected Chosen", "object Big", "object Small"]);
    expect(list[0].size).toBe("1.0 m × 1.0 m × 1.0 m");
    expect(canvasNames(scene([object("One"), object("Two")]), ["Two"], false, true).map((n) => n.text)).toEqual(["Two"]);
    expect(canvasNames(scene(Array.from({ length: 200 }, (_, i) => object(`o${i}`))), ["o199"], false)).toHaveLength(MAX_NAMES);
  });
  it("names rooms, numbers stops where the route is in their room, and counts them, in plan only", () => {
    const live = scene([], plan(["a", "b", "c"], [{ x: -8, z: 1 }, { x: 8, z: 1 }]));
    expect(canvasNames(live, [], true).map((n) => n.text)).toEqual(["Room 1 · Arrival", "Room of light", "Room 3 · Archive", "1", "2", "3", "Visitor route"]);
    expect(canvasNames(live, [], false)).toEqual([]);
    expect(planCaption(live)).toBe("3 rooms · 1 route · 3 stops");
    expect(planCaption(scene([]))).toBe("");
    expect(planCaption(scene([], { broken: true }))).toBe("");
  });
  it("puts a second visit to a room at the second pass, and a stop off the route in its room", () => {
    const there = plan(["a", "b", "a"], [{ x: -6, z: -1 }, { x: 0, z: -1 }, { x: 0, z: 1 }, { x: -6, z: 1 }]) as { routes: never[] };
    const points = stopPoints(there as never, there.routes[0]);
    expect(points.map((p) => p.x < -3)).toEqual([true, false, true]);
    expect(points[0].z).toBe(-1); expect(points[2].z).toBe(1);
    const missed = plan(["c"], [{ x: -8, z: 0 }, { x: -5, z: 0 }]) as { routes: never[] };
    expect(stopPoints(missed as never, missed.routes[0])).toEqual([{ x: 6, z: 0 }]);
  });
  it("leaves out what would lie over another or off the canvas, after trying its other place", () => {
    const at = (x: number, y: number) => ({ x, y, w: 40, h: 10 });
    expect(freePlaces([[at(0, 0)], [at(20, 0), at(20, 30)], [at(10, 5)], [at(80, 0)]], 100, 100, [])).toEqual([at(0, 0), at(20, 30), null, null]);
    expect(freePlaces([[at(0, 0)]], 100, 100, [at(0, 5)])).toEqual([null]);
  });
});
