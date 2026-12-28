import { describe, expect, it } from "vitest";
import "../../shared/registrations";
import { placeEquipment } from "../../shared/equipment/catalogue";
import { segmentHitsObject } from "../../shared/lens/geometry";
import { MOST_PEOPLE, audienceBlocker, deriveStanding, sampleScreen, sightlines, standingLayout, summaryLine, type Seat } from "../../shared/lens/stage/sightlines";
import { applyOps, validateScene, type Scene, type SceneObject } from "../../shared/scene";
import { obj } from "./lens-helpers";

const area = (over: Partial<SceneObject> = {}, density = 1) => obj("crowd", { kind: "standing_area", name: "Crowd", position: { x: 0, y: 0.875, z: 6 }, size: { width: 8, height: 1.75, depth: 4 }, params: { version: 1, section: "GA", density, eyeHeight: 1.6 }, ...over });
const screen = (over: Partial<SceneObject> = {}) => obj("led", { kind: "led_screen", name: "Screen", group: "set", position: { x: 0, y: 3, z: -4 }, size: { width: 4, height: 2, depth: 0.1 }, params: { version: 1, cabinetWidth: 0.5, cabinetHeight: 0.5, pixelsWide: null, pixelsHigh: null, figures: { basis: "generic", reference: "" } }, ...over });
const settings = { actingArea: [{ x: -3, z: -3 }, { x: 3, z: -3 }, { x: 3, z: 0 }, { x: -3, z: 0 }], targetHeight: 1 };
const person = (id: number, x: number, z: number, floor = 0): Seat => ({ blockId: "c", section: "GA", row: "A", number: id, eye: { x, y: floor + 1.6, z }, floor, standing: true });

describe("standing audience (#1153)", () => {
  it("draws the set density exactly, inside the area, without two people in one place", () => {
    for (const [width, depth, density] of [[8, 4, 1], [3, 9, 2.5], [10, 0.6, 0.5], [0.4, 0.4, 1], [7.3, 5.1, 4]]) {
      const o = area({ size: { width, height: 1.75, depth } }, density), people = deriveStanding(o);
      expect(people).toHaveLength(Math.max(1, Math.round(width * depth * density)));
      for (const p of people) { expect(Math.abs(p.eye.x)).toBeLessThan(width / 2); expect(Math.abs(p.eye.z - 6)).toBeLessThan(depth / 2); expect(p.eye.y).toBeCloseTo(1.6, 9); }
      if (people.length > 1 && depth > 1) {
        const near = Math.min(...people.flatMap((a, i) => people.slice(i + 1).map((b) => Math.hypot(a.eye.x - b.eye.x, a.eye.z - b.eye.z))));
        expect(near, `${width} × ${depth} at ${density}`).toBeGreaterThan(0.6 / Math.sqrt(density));
      }
    }
  });
  it("turns and rises with its box, and thins a crowd too large to draw", () => {
    const raised = deriveStanding(area({ position: { x: 1, y: 1.875, z: 6 }, rotation: { x: 0, y: 90, z: 0 } }));
    expect(raised.every((p) => p.floor === 1 && Math.abs(p.eye.x - 1) < 2 && Math.abs(p.eye.z - 6) < 4)).toBe(true);
    // Turned 90° about Y, its front (local −Z) faces −X: the first row has the lowest X.
    expect(raised[0].eye.x).toBeLessThan(raised.at(-1)!.eye.x);
    const huge = area({ size: { width: 100, height: 1.75, depth: 100 } }, 3);
    expect(standingLayout(huge)).toMatchObject({ asked: 30000, count: MOST_PEOPLE });
    expect(deriveStanding(huge)).toHaveLength(MOST_PEOPLE);
  });
  it("is placed in front of the stage, in a valid scene", () => {
    const scene: Scene = { id: "s", projectId: "p", title: "S", discipline: "stage", revision: 1, settings: {}, bounds: { width: 10, depth: 8, height: 6 }, objects: [] };
    const next = applyOps(scene, [{ type: "add", object: placeEquipment(scene, "standing-area", "a") }]);
    expect(validateScene(next)).toEqual([]);
    expect(next.objects[0].position).toMatchObject({ x: 0, z: 7 });
  });
});
describe("sightlines to screens (#1153)", () => {
  it("spreads points over the picture, and the front is the side that shows", () => {
    const points = sampleScreen(screen({ rotation: { x: 0, y: 90, z: 0 }, position: { x: 1, y: 3, z: 2 } }));
    expect(points).toHaveLength(40);
    for (const p of points) { expect(p.at.x).toBeCloseTo(1.05, 9); expect(p.normal!.x).toBeCloseTo(1, 9); }
    expect(points.reduce((s, p) => s + p.at.y, 0) / 40).toBeCloseTo(3, 9);
  });
  it("sees all of a clear screen, none from behind, and half past a wall", () => {
    const seen = (...objects: SceneObject[]) => sightlines(objects, settings, { targetId: "led" }).seats.map((s) => s.visible);
    expect(new Set(seen(area(), screen()))).toEqual(new Set([1]));
    expect(new Set(seen(area({ position: { x: 0, y: 0.875, z: -10 } }), screen()))).toEqual(new Set([0]));
    // One person at (0, 1.6, 6). A wall from the centre line rightwards hides the right half: 4 of 8 columns.
    const one = area({ size: { width: 0.4, height: 1.75, depth: 0.4 } }), wall = obj("wall", { kind: "wall", name: "Wall", group: "set", position: { x: 5, y: 5, z: -3 }, size: { width: 10, height: 10, depth: 0.2 } });
    const x = deriveStanding(one)[0].eye.x;
    expect(seen(one, screen({ position: { x, y: 3, z: -4 } }), { ...wall, position: { ...wall.position, x: 5 + x } })).toEqual([0.5]);
    const r = sightlines([area(), screen()], settings, { targetId: "led" });
    expect(summaryLine(r, "all of Screen", "people")).toBe("100% of people see all of Screen.");
  });
  it("shows a curved wall from its hollow side, and a two-way gauze from both", () => {
    const led = obj("led", { kind: "led_wall", name: "Wall", position: { x: 0, y: 2, z: -4 }, size: { width: 6, height: 3, depth: 1 }, params: { radius: 6, arc: 60, height: 3, bottom: 0.5 } });
    const from = (z: number, o: SceneObject) => sightlines([area({ position: { x: 0, y: 0.875, z } }), o], settings, { targetId: o.id }).fullView;
    expect([from(6, led), from(-14, led)]).toEqual([1, 0]);
    const gauze = obj("g", { kind: "projection_surface", name: "Gauze", position: { x: 0, y: 3, z: -4 }, size: { width: 4, height: 2, depth: 0.01 }, params: { version: 1, type: "gauze", projection: "both" } });
    expect([from(6, gauze), from(-14, gauze)]).toEqual([1, 1]);
  });
});
describe("people and rig in the way (#1153)", () => {
  it("agrees with a brute-force check over a random crowd", () => {
    let seed = 7; const rand = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
    const crowd = Array.from({ length: 120 }, (_, i) => person(i, rand() * 12 - 6, rand() * 12 - 6, rand() < 0.3 ? 0.4 : 0)), blocked = audienceBlocker(crowd);
    let hits = 0;
    for (let n = 0; n < 300; n++) {
      const from = Math.floor(rand() * 120), to = { x: rand() * 20 - 10, y: rand() * 4, z: rand() * 20 - 10 }, a = crowd[from].eye;
      // Independent: walk the line in 4 mm steps, and ignore lines that only just touch.
      const steps = Math.ceil(Math.hypot(to.x - a.x, to.y - a.y, to.z - a.z) / 0.004), within = (grow: number) => crowd.some((s, i) => {
        if (i === from) return false;
        // Nobody outside the line's own box in plan can touch it; the walk below is slow.
        if (s.eye.x < Math.min(a.x, to.x) - 0.3 || s.eye.x > Math.max(a.x, to.x) + 0.3 || s.eye.z < Math.min(a.z, to.z) - 0.3 || s.eye.z > Math.max(a.z, to.z) + 0.3) return false;
        for (let k = 0; k <= steps; k++) { const t = k / steps, y = a.y + (to.y - a.y) * t; if (Math.hypot(a.x + (to.x - a.x) * t - s.eye.x, a.z + (to.z - a.z) * t - s.eye.z) < 0.2 + grow && y < s.eye.y + 0.12 + grow && y > s.floor - grow) return true; }
        return false;
      });
      const inside = within(-0.006), near = within(0.006);
      if (inside !== near) continue;
      expect(blocked(from, to), `line ${n}`).toBe(inside);
      if (inside) hits++;
    }
    expect(hits).toBeGreaterThan(50);
  });
  it("changes the result on a fixture scene for each switch, and never without one", () => {
    const low = screen({ position: { x: 0, y: 1.5, z: -4 } });
    const truss = obj("t", { kind: "lighting_position", name: "Truss", position: { x: 0, y: 1.6, z: 0 }, size: { width: 10, height: 0.3, depth: 0.3 }, params: { type: "truss", label: "T", length: 10, height: 1.6 } });
    const run = (o: object) => { const r = sightlines([area({}, 2), low, truss], settings, { targetId: "led", ...o }); return r.seats.reduce((s, x) => s + x.visible, 0) / r.seats.length; };
    const [clear, people, rig, both] = [run({}), run({ audience: true }), run({ rig: true }), run({ rig: true, audience: true })];
    expect(clear).toBe(1);
    expect(people).toBeLessThan(0.8);
    expect(rig).toBeLessThan(0.95);
    expect(both).toBeLessThanOrEqual(Math.min(people, rig));
    const r = sightlines([area({}, 2), low], settings, { targetId: "led", audience: true });
    // The front row has nobody ahead of it.
    expect(r.seats.filter((s) => s.seat.row === "A").every((s) => s.visible === 1 && !s.people)).toBe(true);
    expect(r.seats.some((s) => s.people)).toBe(true);
    expect(segmentHitsObject({ x: 0, y: 1.6, z: 6 }, { x: 0, y: 1.6, z: -4 }, truss)).not.toBeNull();
  });
  it("checks the largest crowd in reasonable time", () => {
    const start = Date.now(), r = sightlines([area({ size: { width: 60, height: 1.75, depth: 40 }, position: { x: 0, y: 0.875, z: 24 } }, 3), screen()], settings, { targetId: "led", audience: true });
    expect(r.seats).toHaveLength(MOST_PEOPLE);
    console.log(`3000 people: ${Date.now() - start} ms`);
  }, 60_000);
});
