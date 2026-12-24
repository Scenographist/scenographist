import { describe, expect, it } from "vitest";
import type { Scene, SceneObject } from "@shared/scene";
import { EXPERIENCE_KEY, newExperience } from "@shared/lens/experience/saved";
import { canvasNames, freePlaces, MAX_NAMES, nameAndSize, planCaption, stopPoints } from "./canvas-names";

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
    expect(canvasNames(scene([object("One"), object("Two")]), ["Two"], false, true).map((n) => n.text)).toEqual(["Two"]);
    expect(canvasNames(scene(Array.from({ length: 200 }, (_, i) => object(`o${i}`))), ["o199"], false)).toHaveLength(MAX_NAMES);
  });
  it("names rooms, numbers stops where the route is in their room, and counts them, in plan only", () => {
    const live = scene([], plan(["a", "b", "c"], [{ x: -8, z: 1 }, { x: 8, z: 1 }]));
    expect(canvasNames(live, [], true).map((n) => n.text)).toEqual(["1", "2", "3", "Room 1 · Arrival", "Room of light", "Room 3 · Archive", "Visitor route"]);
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
    // The route ends before it comes back: the second visit is in the room, not on top of the first.
    const ended = plan(["a", "b", "a"], [{ x: -8, z: 1 }, { x: 2, z: 1 }]) as { routes: never[] }, places = stopPoints(ended as never, ended.routes[0]);
    expect(places[2]).toEqual({ x: -6, z: 0 });
    expect(places[0]).toEqual({ x: -5.5, z: 1 });
    const missed = plan(["c"], [{ x: -8, z: 0 }, { x: -5, z: 0 }]) as { routes: never[] };
    expect(stopPoints(missed as never, missed.routes[0])).toEqual([{ x: 6, z: 0 }]);
  });
  it("places names by what an object is on screen, a tilted pole and a concave room too", () => {
    const [pole] = canvasNames(scene([object("Pole", { size: { width: 0.2, height: 6, depth: 0.2 }, position: { x: 0, y: 0.1, z: 0 }, rotation: { x: 0, y: 0, z: 90 } })]), [], false);
    expect(pole.at.y).toBeCloseTo(0.2, 6);
    const rooms = plan([], [{ x: 0, z: 0 }, { x: 1, z: 0 }]) as { zones: { name: string; outline: unknown }[] };
    // An L whose box begins in the room in its notch.
    rooms.zones[0].outline = [{ x: 4, z: 0 }, { x: 8, z: 0 }, { x: 8, z: 8 }, { x: 0, z: 8 }, { x: 0, z: 4 }, { x: 4, z: 4 }];
    expect(canvasNames(scene([], rooms), [], true).find((n) => n.kind === "room")!.at).toEqual({ x: 4, y: 0, z: 0 });
    rooms.zones[1].name = "Room 2";
    expect(canvasNames(scene([], rooms), [], true).filter((n) => n.kind === "room").map((n) => n.text)).toEqual(["Arrival", "Room 2", "Archive"]);
  });
  it("puts a stop on the route in a room inside another, and inside a room of any shape", () => {
    const rect = (x0: number, x1: number, z0: number, z1: number) => [{ x: x0, z: z0 }, { x: x1, z: z0 }, { x: x1, z: z1 }, { x: x0, z: z1 }];
    const nested = plan(["a", "b"], [{ x: -1, z: 2 }, { x: 11, z: 2 }]) as { zones: { outline: unknown }[]; routes: never[] };
    nested.zones[0].outline = rect(0, 10, 0, 8); nested.zones[1].outline = rect(2, 4, 0, 8);
    expect(stopPoints(nested as never, nested.routes[0])[1]).toEqual({ x: 3, z: 2 });
    const missed = plan(["a"], [{ x: -8, z: 20 }, { x: -5, z: 20 }]) as { zones: { outline: unknown }[]; routes: never[] };
    missed.zones[0].outline = [{ x: 0, z: 0 }, { x: 2, z: 0 }, { x: 2, z: 8 }, { x: 8, z: 8 }, { x: 8, z: 0 }, { x: 10, z: 0 }, { x: 10, z: 10 }, { x: 0, z: 10 }];
    const [p] = stopPoints(missed as never, missed.routes[0]);
    expect((p.x <= 2 || p.x >= 8 || p.z >= 8) && p.x >= 0 && p.x <= 10).toBe(true);
  });
  it("writes no more than a plan can show, and keeps a name apart from its size", () => {
    const big = plan([], [{ x: 0, z: 0 }, { x: 1, z: 0 }]) as { zones: { id: string }[]; routes: { zoneIds: string[]; stopIds: string[] }[] };
    big.zones = Array.from({ length: 200 }, (_, i) => ({ ...big.zones[0], id: `z${i}` }));
    big.routes[0].zoneIds = Array.from({ length: 200 }, (_, i) => `z${i}`); big.routes[0].stopIds = big.routes[0].zoneIds.map((z) => `s${z}`);
    expect(canvasNames(scene([], big), [], true).length).toBeLessThanOrEqual(201);
    expect(nameAndSize("a".repeat(60), "1.0 m")).toBe(`\u2068${"a".repeat(31)}…\u2069 · 1.0 m`);
  });
  it("leaves out what would lie over another or off the canvas, after trying its other place", () => {
    const at = (x: number, y: number) => ({ x, y, w: 40, h: 10 });
    expect(freePlaces([[at(0, 0)], [at(20, 0), at(20, 30)], [at(10, 5)], [at(80, 0)]], 100, 100, [])).toEqual([at(0, 0), at(20, 30), null, null]);
    expect(freePlaces([[at(0, 0)]], 100, 100, [at(0, 5)])).toEqual([null]);
  });
});
