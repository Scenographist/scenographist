import { describe, expect, it } from "vitest";
import "../../shared/registrations";
import { aimAt, floorMap, inPattern, linkSourceOp, patternDirection, pointSources } from "../../shared/equipment/coverage";
import { facing } from "../../shared/equipment/geometry";
import { applyOps, validateScene, type Scene, type SceneObject } from "../../shared/scene";
import { DEFAULT_DISTANCE, emptySoundLayout, placeEmitters, soundLayoutOf } from "../../shared/sound/layout";
import { obj } from "./lens-helpers";

const speaker = (id: string, over: Partial<SceneObject> = {}, params: object = {}) => obj(id, {
  kind: "loudspeaker", name: id, size: { width: 0.4, height: 0.4, depth: 0.4 }, position: { x: 0, y: 4.2, z: 0 }, rotation: { x: 90, y: 0, z: 0 },
  params: { version: 1, type: "point source", horizontalAngle: 90, verticalAngle: 90, figures: { basis: "generic", reference: "" }, ...params }, ...over,
});
const scene = (...objects: SceneObject[]): Scene => ({ id: "s", projectId: "p", title: "S", discipline: "stage", revision: 1, settings: {}, bounds: { width: 20, depth: 20, height: 10 }, objects });
const stem = { assetId: "a", version: 1, sha256: "0".repeat(64) };
const withSound = (s: Scene): Scene => ({ ...s, settings: { sound: { ...emptySoundLayout(), emitters: [
  { kind: "point", id: "e1", name: "Rain", stem, anchorObjectId: null, position: { x: 1, y: 2, z: 3 }, gainDb: 0, muted: false, distance: DEFAULT_DISTANCE },
  { kind: "ambient", id: "bed", name: "Bed", stem, gainDb: 0, muted: false },
] } } });

describe("loudspeaker coverage (#1148)", () => {
  it("holds a direction inside the angles and refuses one just outside", () => {
    const p = { horizontalAngle: 90, verticalAngle: 40 };
    for (const [a, e, yes] of [[0, 0, true], [45, 0, true], [-45, 20, true], [45.1, 0, false], [0, 20.1, false], [0, -20, true], [180, 0, false]] as const) expect(inPattern(patternDirection(a, e), p), `${a} ${e}`).toBe(yes);
    expect(inPattern(patternDirection(179, 0), { horizontalAngle: 360, verticalAngle: 40 })).toBe(true);
    expect(inPattern(patternDirection(0, 0), { horizontalAngle: null, verticalAngle: null })).toBe(false);
  });
  it("aims at a place from any side, above and below", () => {
    const o = { position: { x: 1, y: 4, z: 2 } };
    for (const t of [{ x: 5, y: 1, z: 7 }, { x: -3, y: 6, z: -9 }, { x: 1, y: 0, z: 2 }, { x: 1, y: 9, z: 2 }, { x: 1, y: 4, z: -5 }]) {
      const rotation = aimAt(o, t)!, f = facing({ ...o, rotation, size: { width: 1, height: 1, depth: 1 } }), d = { x: t.x - 1, y: t.y - 4, z: t.z - 2 }, n = Math.hypot(d.x, d.y, d.z);
      expect(f.x).toBeCloseTo(d.x / n, 9); expect(f.y).toBeCloseTo(d.y / n, 9); expect(f.z).toBeCloseTo(d.z / n, 9);
    }
    expect(aimAt(o, o.position)).toBeNull();
  });
  it("maps a speaker 4 m up, facing down at 90 by 90, to the floor it covers", () => {
    // Its mouth is at y = 4. Across the pattern: |x| ≤ 4. Up and down, after the turn to face down: |z| ≤ √(x² + 16).
    const map = floorMap(scene(speaker("a")));
    const has = (x: number, z: number) => map.cells.some((c) => Math.abs(c.x - x) < 1e-9 && Math.abs(c.z - z) < 1e-9);
    expect([map.cell.width, map.cell.depth, map.speakers]).toEqual([0.5, 0.5, 1]);
    let expected = 0;
    for (let i = 0; i < 40; i++) for (let j = 0; j < 40; j++) { const x = -9.75 + i / 2, z = -9.75 + j / 2, yes = Math.abs(x) <= 4 && Math.abs(z) <= Math.sqrt(x * x + 16); if (yes) expected++; expect(has(x, z), `${x} ${z}`).toBe(yes); }
    expect(map.reached).toBeCloseTo(expected / 1600, 12);
    expect([map.twice, map.shaded]).toEqual([0, 0]);
  });
  it("follows the aim: turned to the side, the covered floor moves to that side", () => {
    const at = (y: number) => floorMap(scene(speaker("a", { rotation: { x: 30, y, z: 0 } }))).cells;
    const mean = (cells: { x: number; z: number }[], k: "x" | "z") => cells.reduce((s, c) => s + c[k], 0) / cells.length;
    expect(mean(at(0), "z")).toBeGreaterThan(3);
    expect(mean(at(90), "x")).toBeGreaterThan(3);
    expect(mean(at(-90), "x")).toBeLessThan(-3);
    expect(at(90).length).toBe(at(-90).length);
    expect(floorMap(scene(speaker("a", { rotation: { x: -90, y: 0, z: 0 } }))).cells).toEqual([]);
  });
  it("marks floor behind an object as shaded, and counts two speakers", () => {
    // A 2 m plate halfway down shades 4 × 4 m: 8 × 8 cells.
    const plate = obj("plate", { kind: "platform", size: { width: 2, height: 0.001, depth: 2 }, position: { x: 0, y: 2, z: 0 } }), map = floorMap(scene(speaker("a"), plate));
    expect(map.cells.filter((c) => c.blocked).length).toBe(64);
    expect(map.shaded).toBeCloseTo(64 / 1600, 12);
    expect(map.cells.filter((c) => c.blocked).every((c) => Math.abs(c.x) < 2 && Math.abs(c.z) < 2)).toBe(true);
    const two = floorMap(scene(speaker("a"), speaker("b", { position: { x: 0.5, y: 4.2, z: 0 } })));
    expect(two.speakers).toBe(2);
    expect(two.twice).toBeGreaterThan(0);
    expect(two.twice).toBeLessThan(two.reached);
    expect(floorMap(scene(speaker("a", { visible: false }), speaker("sub", {}, { horizontalAngle: null, verticalAngle: null }))).speakers).toBe(0);
  });
  it("links a source to a speaker so it moves with it, and leaves it in place when unlinked", () => {
    const s = withSound(scene(speaker("a", { rotation: { x: 0, y: 90, z: 0 } })));
    expect(pointSources(s).map((e) => e.id)).toEqual(["e1"]);
    const where = (x: Scene) => { const l = soundLayoutOf(x); if (l.state !== "present") throw new Error(l.state); const p = placeEmitters(l.layout, x.objects)[0]; return p.state === "placed" ? p.position : null; };
    const linked = applyOps(s, [linkSourceOp(s, "e1", s.objects[0])]);
    expect(validateScene(linked)).toEqual([]);
    // Turned 90° its front faces +X, 0.2 m from the centre.
    const near = (p: ReturnType<typeof where>, x: number, y: number, z: number) => { expect(p!.x).toBeCloseTo(x, 9); expect(p!.y).toBeCloseTo(y, 9); expect(p!.z).toBeCloseTo(z, 9); };
    near(where(linked), 0.2, 4.2, 0);
    const moved = applyOps(linked, [{ type: "move", id: "a", position: { x: 3, y: 2, z: 1 } }]);
    near(where(moved), 3.2, 2, 1);
    const free = applyOps(moved, [linkSourceOp(moved, "e1", null)]);
    near(where(free), 3.2, 2, 1);
    near(where(applyOps(free, [{ type: "move", id: "a", position: { x: 0, y: 2, z: 0 } }])), 3.2, 2, 1);
    const gone = applyOps(moved, [{ type: "remove", id: "a" }]);
    expect(where(gone)).toBeNull();
    expect(() => linkSourceOp(gone, "e1", null)).toThrow("no place");
  });
  it("maps 12 speakers over 300 objects without a long wait", () => {
    const boxes = Array.from({ length: 300 }, (_, i) => obj(`b${i}`, { kind: "box", size: { width: 0.4, height: 0.4, depth: 0.4 }, position: { x: (i % 20) - 9.5, y: 0.5, z: Math.floor(i / 20) - 7 } }));
    const s = { ...scene(...Array.from({ length: 12 }, (_, i) => speaker(`a${i}`, { position: { x: i - 6, y: 6, z: 0 } })), ...boxes), bounds: { width: 60, depth: 60, height: 10 } }, at = Date.now(), map = floorMap(s), ms = Date.now() - at;
    process.stdout.write(`coverage: ${map.cells.length} cells, ${ms} ms\n`);
    expect(ms).toBeLessThan(5000);
  });
});
