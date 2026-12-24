import { describe, expect, it } from "vitest";
import type { SceneObject } from "@shared/scene";
import { gapBetween, measuredBetween, measuredEnds, measuredHow, measuredText, measureEnds, snapPick } from "./measure-model";

const object = (id: string, over: Partial<SceneObject> = {}) => ({ id, name: id, kind: "box", parentId: null, params: {}, position: { x: 0, y: 0.5, z: 0 }, rotation: { x: 0, y: 0, z: 0 }, size: { width: 2, height: 1, depth: 1 }, visible: true, ...over }) as SceneObject;
const close = (x: number, y: number, z: number) => ({ x: expect.closeTo(x, 6), y: expect.closeTo(y, 6), z: expect.closeTo(z, 6) });

describe("Field measurements", () => {
  it("snaps a pick to the edge or corner in reach, and leaves one that is not near any", () => {
    const scene = { objects: [object("Vitrine 4")] };
    // On the front face, 4 cm from its right edge, halfway up.
    expect(snapPick(scene, { x: 0.96, y: 0.5, z: 0.5 }, "Vitrine 4", 0.1, false)).toMatchObject({ ...close(1, 0.5, 0.5), snapped: "edge", objectId: "Vitrine 4" });
    expect(snapPick(scene, { x: 0.95, y: 0.93, z: 0.5 }, "Vitrine 4", 0.1, false)).toMatchObject({ ...close(1, 1, 0.5), snapped: "corner" });
    expect(snapPick(scene, { x: 0.2, y: 0.5, z: 0.5 }, "Vitrine 4", 0.1, false)).toEqual({ x: 0.2, y: 0.5, z: 0.5, objectId: "Vitrine 4" });
  });
  it("prefers a jamb to the wall it is in, and follows a turned object", () => {
    const wall = object("Wall", { kind: "wall", size: { width: 6, height: 3, depth: 0.2 }, position: { x: 0, y: 1.5, z: 0 } });
    const door = object("Opening B", { kind: "opening", parentId: "Wall", size: { width: 1, height: 2, depth: 0.2 }, position: { x: 1, y: 1, z: 0 } });
    expect(snapPick({ objects: [wall, door] }, { x: 1.55, y: 1, z: 0.1 }, "Wall", 0.1, false)).toMatchObject({ ...close(1.5, 1, 0.1), objectId: "Opening B", snapped: "edge" });
    const turned = object("Turned", { rotation: { x: 0, y: 90, z: 0 } });
    // 2 m long in z now.
    expect(snapPick({ objects: [turned] }, { x: 0.5, y: 0.5, z: 0.95 }, "Turned", 0.1, false)).toMatchObject(close(0.5, 0.5, 1));
  });
  it("leaves heights out from above, and finds an edge from the floor beside it", () => {
    const low = object("Low"), high = object("High", { position: { x: 4, y: 1.5, z: 0 }, size: { width: 2, height: 3, depth: 1 } }), scene = { objects: [low, high] };
    const a = snapPick(scene, { x: 1.03, y: 0, z: 0 }, undefined, 0.1, true), b = snapPick(scene, { x: 3.04, y: 3, z: 0 }, "High", 0.1, true);
    expect([a.objectId, b.objectId]).toEqual(["Low", "High"]);
    expect(measureEnds(a, b, true).metres).toBeCloseTo(2, 6);
    expect(measureEnds(a, b, false).metres).toBeGreaterThan(2.5);
  });
  it("gives the clear gap with its line, and none between objects that overlap", () => {
    const a = object("A"), b = object("B", { position: { x: 4, y: 0.5, z: 0.2 } });
    expect(gapBetween(a, b)).toMatchObject({ kind: "gap", metres: 2, a: { x: 1, objectId: "A" }, b: { x: 3, objectId: "B" } });
    expect(gapBetween(b, a).metres).toBeCloseTo(2, 9);
    expect(gapBetween(a, object("C", { position: { x: 0.5, y: 0.5, z: 0 } })).metres).toBe(0);
    expect(measuredHow(gapBetween(a, a))).toContain("touch or overlap");
    // Facing sides: the line is in the middle of what they share, z -0.3 to 0.5.
    expect(gapBetween(a, b).a.z).toBeCloseTo(0.1, 6);
  });
  it("measures a turned object by its corner, not by the box around it", () => {
    const square = object("S", { size: { width: 2, height: 1, depth: 2 }, rotation: { x: 0, y: 45, z: 0 } });
    // A corner points along x; diagonally, a flat side does.
    expect(gapBetween(square, object("B", { position: { x: 4, y: 0.5, z: 0 } })).metres).toBeCloseTo(3 - Math.SQRT2, 6);
    const diagonal = gapBetween(square, object("T", { size: { width: 2, height: 1, depth: 2 }, rotation: { x: 0, y: 45, z: 0 }, position: { x: 2, y: 0.5, z: 2 } }));
    expect(diagonal.metres).toBeCloseTo(Math.hypot(2, 2) - 2, 6);
  });
  it("draws what was measured from above as a level line", () => {
    const a = { x: 0, y: 0, z: 0 }, b = { x: 3, y: 2, z: 0 };
    expect(measuredEnds(measureEnds(a, b, true)).map((p) => p.y)).toEqual([2, 2]);
    expect(measuredEnds(measureEnds(a, b, false))).toEqual([a, b]);
  });
  it("says what was measured by the names the objects have now", () => {
    const scene = { objects: [object("v", { name: "Vitrine 4" }), object("o", { name: "Opening B" })] };
    const m = measureEnds({ x: 0, y: 0, z: 0, objectId: "v", snapped: "edge" }, { x: 1.85, y: 0, z: 0, objectId: "o", snapped: "corner" }, false);
    expect(measuredText(scene, m)).toBe("Vitrine 4 → Opening B · 1.85 m");
    expect(measuredHow(m)).toBe("Along the line · edge to corner, snapped");
    expect(measuredBetween(scene, { ...m, b: { x: 1, y: 0, z: 0 } })).toBe("Vitrine 4 → a point");
    expect(measuredBetween(scene, { ...m, b: { ...m.b, objectId: "v" } })).toBe("On Vitrine 4");
    expect(measuredText({ objects: [] }, m)).toBe("1.85 m");
  });
});
