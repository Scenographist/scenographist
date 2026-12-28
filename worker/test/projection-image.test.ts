import { describe, expect, it } from "vitest";
import "../../shared/registrations";
import { FLOOR, imageOn, reaches, sceneThrows, solidsOf, surfaceCover, throwImage } from "../../shared/equipment/projection";
import { projectionFacts, surfaceFacts } from "../../shared/equipment/projection-facts";
import { projectionGeometry } from "../../shared/lens/experience/audiovisual";
import type { Scene, SceneObject } from "../../shared/scene";
import { obj } from "./lens-helpers";

const figures = { basis: "generic", reference: "" };
/** Faces -Z from the audience side; its lens is at z = `lens`. */
const projector = (id: string, lens: number, params: object = {}, over: Partial<SceneObject> = {}) => obj(id, {
  kind: "projector", name: id, size: { width: 0.5, height: 0.2, depth: 0.6 }, position: { x: 0, y: 3, z: lens + 0.3 }, rotation: { x: 0, y: 180, z: 0 },
  params: { version: 1, throwMin: 1, throwMax: 3, throwRatio: 1.5, shiftX: 0, shiftY: 0, pixelsWide: 1920, pixelsHigh: 1080, lumens: 9000, figures, ...params }, ...over,
});
/** Front face at z = 0.  4 × 2.25 m is the whole image from 6 m at 1.5. */
const screen = (id: string, over: Partial<SceneObject> = {}, params: object = {}) => obj(id, {
  kind: "projection_surface", name: id, size: { width: 4, height: 2.25, depth: 0.02 }, position: { x: 0, y: 3, z: -0.01 }, rotation: { x: 0, y: 0, z: 0 }, params: { version: 1, type: "screen", projection: "front", ...params }, ...over,
});
const scene = (...objects: SceneObject[]): Scene => ({ id: "s", projectId: "p", title: "P", discipline: "stage", revision: 1, settings: {}, bounds: { width: 30, depth: 30, height: 10 }, objects });
const on = (s: Scene, p = "p", target = "screen") => imageOn(sceneThrows(s).get(p)!, s.objects.find((o) => o.id === p)!, s.objects.find((o) => o.id === target)!)!;
const share = (s: Scene, id: string, p = "p") => sceneThrows(s).get(p)!.shares.get(id) ?? 0;

describe("projected image (#1149)", () => {
  it("fills a 4.00 by 2.25 m screen from 6 m, as the existing throw calculation says", () => {
    const s = scene(projector("p", 6), screen("screen")), i = on(s);
    const old = projectionGeometry({ surface: { widthM: 4, heightM: 2.25, position: { x: 0, y: 3, z: 0 }, rotationDegrees: { x: 0, y: 0, z: 0 } }, lensPosition: { x: 0, y: 3, z: 6 }, throwRatio: { min: 1.5, max: 1.5, evidence: { kind: "explicit-input", reference: "test" } } });
    expect([old.withinInputRatioRange, old.impliedOnAxisThrowRatio]).toEqual([true, 1.5]);
    expect(i).toMatchObject({ lit: "front", suits: true });
    expect(i.landed).toBeCloseTo(1, 6);
    expect(i.outline!.area).toBeCloseTo(9, 9);
    expect(i.outline!.bottom).toBeCloseTo(4, 9);
    expect(i.outline!.right).toBeCloseTo(2.25, 9);
    // The projector's lower left, seen from behind it, is at -X on the screen.
    [[-2, 1.875], [2, 1.875], [2, 4.125], [-2, 4.125]].forEach(([x, y], k) => { expect(i.outline!.corners[k].x).toBeCloseTo(x, 9); expect(i.outline!.corners[k].y).toBeCloseTo(y, 9); expect(i.outline!.corners[k].z).toBeCloseTo(0, 9); });
    // 4 m over 1920 pixels; 9,000 lumens over 9 m².
    expect(i.pixelMm!.min).toBeCloseTo(2.0833333, 6);
    expect(i.pixelMm!.max).toBeCloseTo(2.0833333, 6);
    expect(i.averageLux).toBeCloseTo(1000, 6);
    expect(surfaceCover(s, s.objects[1])).toEqual({ lit: 1, overlap: 0 });
  });
  it("gives the keystone of a screen turned 30 degrees, from the ray equations", () => {
    // Plane through the origin with normal (1/2, 0, √3/2). A ray (x/3, y, -6) + ... meets it at t = 3√3 / (3√3 - x/2) for image-plane x = ±2 at t = 1.
    const s = scene(projector("p", 6), screen("screen", { rotation: { x: 0, y: 30, z: 0 }, size: { width: 12, height: 6, depth: 1e-4 }, position: { x: 0, y: 3, z: 0 } }));
    const i = on(s), t = (x: number) => (3 * Math.sqrt(3)) / (3 * Math.sqrt(3) - x / 2), near = t(-2), far = t(2);
    expect(i.outline!.left).toBeCloseTo(2.25 * near, 3);
    expect(i.outline!.right).toBeCloseTo(2.25 * far, 3);
    expect(i.keystone!.vertical).toBeCloseTo(far / near, 6);
    expect(i.keystone!.horizontal).toBeCloseTo(1, 9);
    expect(i.averageLux! * i.outline!.area).toBeCloseTo(9000, 6);
    // The mean pixel area over the plane is the outline area over the pixel count, so it lies between the corners.
    const mean = Math.sqrt(i.outline!.area / (1920 * 1080)) * 1000;
    expect(i.pixelMm!.min).toBeLessThan(mean);
    expect(i.pixelMm!.max).toBeGreaterThan(mean);
  });
  it("misses nothing in the way, near the lens, beside it or turned, when only part of the scene is tested for each ray", () => {
    let seed = 11;
    const next = (lo: number, hi: number) => { seed = (seed * 48271) % 2147483647; return lo + (seed / 2147483647) * (hi - lo); };
    const boxes = Array.from({ length: 120 }, (_, i) => obj(`b${i}`, { kind: "prop", position: { x: next(-4, 4), y: next(1, 5), z: next(-4, 7) }, size: { width: next(0.05, 1), height: next(0.05, 1), depth: next(0.05, 1) }, rotation: { x: next(-90, 90), y: next(-180, 180), z: next(-90, 90) } }));
    const s = scene(projector("p", 6, { throwRatio: 0.8, shiftX: 0.2, shiftY: -0.1 }), ...boxes), solids = solidsOf(s), { patches, buried } = throwImage(s, s.objects[0])!;
    expect(buried).toEqual([]);
    expect(new Set(patches.map((q) => q.id)).size).toBeGreaterThan(30);
    for (const { id, at } of patches) {
      const mid = { x: (at[0].x + at[2].x) / 2, y: (at[0].y + at[2].y) / 2, z: (at[0].z + at[2].z) / 2 };
      // Worked backwards from the lit point, against every solid.
      expect(reaches(s.objects[0], solids, mid, id), id).toBe(true);
    }
  });
  it("keeps an image until something in its beam changes", () => {
    const far = (x: number) => obj("far", { kind: "prop", position: { x, y: 1, z: 12 }, size: { width: 1, height: 1, depth: 1 } }), beside = (x: number) => obj("near", { kind: "prop", position: { x, y: 3, z: 3 }, size: { width: 0.5, height: 0.5, depth: 0.5 } });
    const image = (...more: SceneObject[]) => sceneThrows(structuredClone(scene(projector("p", 6), screen("screen"), ...more))).get("p")!;
    expect(image(far(1))).toBe(image(far(5)));
    expect(image(beside(0)).shares.get("near")).toBeGreaterThan(0.01);
    expect(image(beside(0.5)).shares.get("screen")).not.toBe(image(beside(0)).shares.get("screen"));
    expect(sceneThrows(scene(projector("p", 6, { lumens: 1 }), screen("screen"))).get("p")).not.toBe(image());
  });
  it("counts what misses: half on a half-width screen, the rest on the wall behind", () => {
    // The wall's face is 3 m further, where the image is 6 m wide; the screen shades 2 of 4 m.
    const s = scene(projector("p", 6), screen("screen", { size: { width: 2, height: 2.25, depth: 0.02 } }), obj("wall", { kind: "wall", size: { width: 12, height: 8, depth: 0.2 }, position: { x: 0, y: 4, z: -3.1 } }));
    expect(on(s).landed).toBeCloseTo(0.5, 2);
    expect(on(s).spill).toBeCloseTo(0.5, 2);
    expect(share(s, "wall")).toBeCloseTo(0.5, 2);
    expect(share(s, FLOOR)).toBe(0);
  });
  it("is blocked by an object in the beam, and the shadow grows with the throw", () => {
    // Halfway to the screen a 0.5 m cube face shades 1 × 1 m of the 9 m² image.
    const block = obj("block", { kind: "box", size: { width: 0.5, height: 0.5, depth: 0.5 }, position: { x: 0.25, y: 3, z: 2.75 } }), s = scene(projector("p", 6), screen("screen"), block);
    expect(share(s, "block")).toBeCloseTo(1 / 9, 2);
    expect(on(s).landed).toBeCloseTo(8 / 9, 2);
    expect(surfaceCover(s, s.objects[1])!.lit).toBeCloseTo(8 / 9, 1);
    const [p, sc] = s.objects, solids = solidsOf(s);
    // Shadow edges at x = 0 and 1 m, y = 2.5 and 3.5 m.
    for (const [x, y, lit] of [[0.5, 3, false], [0.99, 3.49, false], [1.01, 3, true], [-0.01, 3, true], [0.5, 3.51, true]] as const) expect(reaches(p, solids, { x, y, z: 0 }, sc.id), `${x}, ${y}`).toBe(lit);
    const hidden = scene(projector("p", 6), screen("screen"), { ...block, visible: false });
    expect(on(hidden).landed).toBeCloseTo(1, 6);
  });
  it("passes through a window in a wall and no wider", () => {
    // Wall face 3 m from the lens: the image is 2 × 1.125 m there, and a 1 m wide, full-height window passes half.
    const wall = obj("wall", { kind: "wall", size: { width: 10, height: 6, depth: 0.001 }, position: { x: 0, y: 3, z: 3 } });
    const window = obj("window", { kind: "opening", parentId: "wall", params: { type: "window" }, size: { width: 1, height: 2, depth: 0.001 }, position: { x: 0, y: 3, z: 3 } });
    expect(on(scene(projector("p", 6), screen("screen"), wall, window)).landed).toBeCloseTo(0.5, 2);
    expect(sceneThrows(scene(projector("p", 6), screen("screen"), wall)).get("p")!.shares.get("screen")).toBeUndefined();
  });
  it("lights a gauze and what stands behind it, but not a gauze behind a solid", () => {
    const gauze = screen("gauze", { position: { x: 0, y: 3, z: 3 }, size: { width: 6, height: 4, depth: 0.01 } }, { type: "gauze", projection: "both" }), s = scene(projector("p", 6), screen("screen"), gauze);
    expect(share(s, "gauze")).toBeCloseTo(1, 6);
    expect(share(s, "screen")).toBeCloseTo(1, 6);
    const behind = scene(projector("p", 6), screen("screen"), { ...gauze, position: { x: 0, y: 3, z: -2 } });
    expect(share(behind, "gauze")).toBe(0);
  });
  it("says when a surface is lit from the side it is not set for", () => {
    const back = projector("p", -6, {}, { position: { x: 0, y: 3, z: -6.32 }, rotation: { x: 0, y: 0, z: 0 } });
    expect(on(scene(back, screen("screen")))).toMatchObject({ lit: "rear", suits: false });
    const rear = scene(back, screen("screen", {}, { projection: "rear" }));
    expect(on(rear)).toMatchObject({ lit: "rear", suits: true });
    expect(surfaceCover(rear, rear.objects[1])!.lit).toBe(1);
    expect(surfaceCover(scene(back, screen("screen")), screen("screen"))!.lit).toBe(0);
  });
  it("overlaps two projectors by half when one image is shifted half a width", () => {
    const s = scene(projector("p", 6), projector("q", 6, { shiftX: 0.5 }), screen("screen"));
    expect(surfaceCover(s, s.objects[2])).toEqual({ lit: 1, overlap: 0.5 });
    // The projector's right is +X when it faces -Z, so the shifted image runs from 0 to 4 m.
    expect(on(s, "q").outline!.corners[0].x).toBeCloseTo(0, 9);
    expect(on(s, "q").landed).toBeCloseTo(0.5, 2);
    expect(surfaceFacts(s, s.objects[2]).map((f) => f.text)).toEqual(["100%", "50%"]);
  });
  it("agrees with the backward test on every object, over 40 random rigs", () => {
    let seed = 11; const r = () => (seed = (seed * 48271) % 2147483647) / 2147483647, span = (a: number, b: number) => a + r() * (b - a);
    let checked = 0;
    for (let n = 0; n < 40; n++) {
      const boxes = Array.from({ length: 6 }, (_, i) => obj(`b${i}`, { kind: "box", size: { width: span(0.3, 2), height: span(0.3, 2), depth: span(0.05, 1) }, position: { x: span(-3, 3), y: span(0.5, 5), z: span(-1, 4) }, rotation: { x: span(-40, 40), y: span(-180, 180), z: span(-40, 40) } }));
      const p = projector("p", 7, { shiftX: span(-0.4, 0.4), shiftY: span(-0.4, 0.4), throwRatio: span(1, 3) }, { rotation: { x: span(-15, 15), y: 180 + span(-20, 20), z: span(-10, 10) } });
      const s = scene(p, screen("screen"), ...boxes), solids = solidsOf(s), thrown = throwImage(s, p, solids)!;
      if (thrown.buried.length) continue;
      for (const patch of thrown.patches.filter((_, i) => i % 17 === 0)) {
        const m = patch.at.reduce((a, q) => ({ x: a.x + q.x / 4, y: a.y + q.y / 4, z: a.z + q.z / 4 }), { x: 0, y: 0, z: 0 });
        expect(reaches(p, solids, m, patch.id), `${n} ${patch.id}`).toBe(true);
        checked++;
      }
      expect(Array.from(thrown.shares.values()).reduce((a, b) => a + b, 0)).toBeLessThanOrEqual(1 + 1e-9);
    }
    expect(checked).toBeGreaterThan(1000);
  });
  it("works the image out again when only the size of the scene changes", () => {
    const down = projector("p", 6, {}, { position: { x: 5, y: 3, z: 5 }, rotation: { x: 90, y: 0, z: 0 } }), s = scene(down);
    expect(share(s, FLOOR)).toBeCloseTo(1, 6);
    expect(share({ ...s, bounds: { ...s.bounds, width: 4, depth: 4 } }, FLOOR)).toBe(0);
  });
  it("words every figure as an estimate and names what is wrong", () => {
    const facts = (s: Scene) => projectionFacts(s, s.objects[0], "metric").map((f) => `${f.label}: ${f.text}`);
    expect(facts(scene(projector("p", 6), screen("screen")))).toEqual(["screen, estimate: 100% of the image lands here, 0% misses", "Whole image on its plane: 4.00 m to 4.00 m wide, 2.25 m to 2.25 m high", "Keystone: None", "Pixel size, estimate: 2.08 mm", "Average light, estimate: 1000 lux"]);
    expect(facts(scene(projector("p", 6, { lumens: null }), screen("screen")))).toContain("Average light, estimate: Unknown until lumens are set");
    expect(facts(scene(projector("p", 6, {}, { visible: false })))).toEqual(["Image: Not drawn while the projector is hidden"]);
    expect(facts(scene(projector("p", 6), obj("crate", { kind: "box", name: "Crate", size: { width: 2, height: 2, depth: 2 }, position: { x: 0, y: 3, z: 6 } })))).toEqual(["Image: The lens is inside Crate"]);
  });
  it("follows 6 projectors past 300 objects in well under a second each", () => {
    const boxes = Array.from({ length: 300 }, (_, i) => obj(`b${i}`, { kind: "box", size: { width: 0.4, height: 0.4, depth: 0.4 }, position: { x: (i % 20) - 10, y: 0.5 + Math.floor(i / 60), z: (Math.floor(i / 20) % 3) - 1 } }));
    const s = scene(...Array.from({ length: 6 }, (_, i) => projector(`p${i}`, 6 + i)), screen("screen"), ...boxes), at = Date.now();
    expect(sceneThrows(s).size).toBe(6);
    const ms = Date.now() - at;
    console.log(`projection: 6 projectors, 301 objects, ${ms} ms`);
    expect(ms).toBeLessThan(6000);
  });
});
