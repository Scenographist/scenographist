import { expect, it } from "vitest";
import "@shared/registrations";
import { applyOps, boxesOverlap, objectBox, validateScene, type Scene, type SceneObject } from "@shared/scene";
import { addShape, SHAPE_NAMES, type ShapeName } from "./add-shape";

const blank = (bounds = { width: 12, depth: 8, height: 4 }, objects: SceneObject[] = []): Scene => ({ id: "s", projectId: "p", title: "Room", discipline: "stage", revision: 1, settings: {}, bounds, objects });
const box = (id: string, extra: Partial<SceneObject> = {}): SceneObject => ({ id, parentId: null, name: id, group: "set", role: "", kind: "box", params: {}, position: { x: 0, y: 0.5, z: 0 }, size: { width: 1, depth: 1, height: 1 }, rotation: { x: 0, y: 0, z: 0 },
  status: "blockout", provenance: "exact", asset: null, material: null, notes: null, visible: true, locked: false, ...extra });
/** The scene with these in it, each one valid when it was added. */
const put = (scene: Scene, ...shapes: ShapeName[]) => shapes.reduce((now, shape) => {
  const { op, text } = addShape(now, shape);
  expect(text).not.toMatch(/Nothing was added/);
  const next = applyOps(now, [op!]);
  expect(validateScene(next)).toEqual([]);
  return next;
}, scene);

it("adds each shape at its usual size in the middle of an empty room", () => {
  const kinds = SHAPE_NAMES.map((shape) => {
    const { op, text } = addShape(blank(), shape);
    expect(text).toBe(`${shape} added at its usual size.`);
    expect(validateScene(applyOps(blank(), [op!]))).toEqual([]);
    const { kind, size, position, name, group } = op!.object;
    expect([position.x, position.z, name]).toEqual([0, 0, shape]);
    return [kind, group, size.width, size.depth, size.height, Number((position.y - size.height / 2).toFixed(6))];
  });
  expect(kinds).toEqual([["wall", "set", 3, 0.1, 2, 0], ["box", "set", 1.2, 0.4, 0.45, 0], ["box", "set", 0.6, 0.6, 1, 0], ["box", "set", 3.2, 0.06, 1.8, 0.9], ["platform", "set", 2, 1, 1, 0], ["figure", "people", 0.5, 0.3, 1.75, 0]]);
});

it("puts every next one on a free place under the next free name", () => {
  const scene = put(blank(), ...SHAPE_NAMES, ...SHAPE_NAMES, "Person", "Wall");
  const boxes = scene.objects.map(objectBox);
  boxes.forEach((a, i) => boxes.slice(i + 1).forEach((b) => expect(boxesOverlap(a, b)).toBe(false)));
  expect(scene.objects.slice(-2).map((o) => o.name)).toEqual(["Person 3", "Wall 3"]);
  // "Place a platform" counts from 1.
  expect(addShape(blank(undefined, [box("Platform 1", { position: { x: 4, y: 0.5, z: 0 } })]), "Platform").op!.object.name).toBe("Platform 2");
});

it("shrinks what is larger than the room, and says how", () => {
  const { op, text } = addShape(blank({ width: 3, depth: 4, height: 1.5 }), "Wall");
  expect(text).toBe("Wall added, narrowed to 2.80 m and lowered to 1.50 m to fit the room.");
  expect(op!.object).toMatchObject({ size: { width: 2.8, depth: 0.1, height: 1.5 }, position: { x: 0, y: 0.75, z: 0 } });
  // A screen hangs lower in a low room before it is cut.
  expect(addShape(blank({ width: 6, depth: 4, height: 2 }), "Screen")).toMatchObject({ text: "Screen added at its usual size.", op: { object: { position: { y: 1.1 } } } });
  put(blank({ width: 0.4, depth: 0.2, height: 0.5 }), "Platform");
});

it("finds a corner that is still free, and adds nothing to a full room", () => {
  const row = (z: number, x = 0, width = 6) => box(`row ${z} ${x}`, { size: { width, depth: 1.9, height: 1 }, position: { x, y: 0.5, z } });
  const bounds = { width: 6, depth: 6, height: 3 }, corner = blank(bounds, [row(-2), row(0), row(2, -1, 4)]);
  const next = put(corner, "Plinth");
  expect(next.objects.at(-1)!.position).toMatchObject({ x: 2.2, z: 2.2 });
  expect(addShape(blank(bounds, [box("Mass", { size: { width: 6, depth: 6, height: 3 }, position: { x: 0, y: 1.5, z: 0 } })]), "Bench")).toEqual({ text: "No free place was found for a bench. Nothing was added." });
});

it("uses the room beside what is there, not only whole steps from the middle", () => {
  // The Fair stand's room takes all six.
  put(blank({ width: 6, depth: 4, height: 3 }), ...SHAPE_NAMES);
  const counter = blank({ width: 6, depth: 4, height: 3 }, [box("Counter", { size: { width: 1, depth: 4, height: 1 }, position: { x: -0.6, y: 0.5, z: 0 } })]);
  for (const shape of ["Wall", "Platform"] as const) expect(put(counter, shape).objects[1].position.x).toBeGreaterThan(0);
  // Too narrow for a gap of 0.1 m on both sides, and too narrow at all.
  const slot = (width: number) => blank({ width: 6, depth: 4, height: 3 }, [box("Left", { size: { width: 3, depth: 4, height: 3 }, position: { x: -1.5, y: 1.5, z: 0 } }), box("Right", { size: { width: 3 - width, depth: 4, height: 3 }, position: { x: 1.5 + width / 2, y: 1.5, z: 0 } })]);
  put(slot(2.01), "Platform");
  expect(addShape(slot(1.99), "Platform").op).toBeUndefined();
});

it("stands inside a room or a World, which are around it and not in the way", () => {
  const scene = blank(undefined, [box("Room", { kind: "volume", size: { width: 10, depth: 6, height: 3 }, position: { x: 0, y: 1.5, z: 0 } })]);
  expect(addShape(scene, "Bench").op!.object.position).toMatchObject({ x: 0, z: 0 });
});
