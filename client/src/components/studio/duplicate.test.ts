import { expect, it } from "vitest";
import "@shared/registrations";
import { applyOps, objectBox, validateScene, type Scene, type SceneObject } from "@shared/scene";
import { canDuplicate, duplicateOp, nextName } from "./duplicate";

const object = (id: string, extra: Partial<SceneObject> = {}): SceneObject => ({
  id, parentId: null, name: id, group: "set", role: "seat", kind: "box", params: {},
  position: { x: 0, y: 0.5, z: 0 }, size: { width: 2, height: 1, depth: 1 }, rotation: { x: 0, y: 0, z: 0 },
  status: "blockout", provenance: "exact", asset: null, material: "oak", notes: null, visible: true, locked: false, ...extra,
});
const scene = (objects: SceneObject[], extra: Partial<Scene> = {}): Scene => ({
  id: "scene", projectId: "project", title: "Quay", discipline: "stage", revision: 3, settings: {}, bounds: { width: 12, depth: 8, height: 4 }, objects, ...extra,
});
const copy = (s: Scene, of: SceneObject) => {
  const op = duplicateOp(s, of), next = applyOps(s, [op]);
  return { op, next, made: next.objects.at(-1)!, faults: validateScene(next).map((v) => v.code) };
};

it("stands beside the original with its size, turn and finish, a new id and the next free name", () => {
  const bench = object("Bench", { rotation: { x: 0, y: 30, z: 0 } });
  const { made, faults } = copy(scene([bench, object("Bench 2", { position: { x: 0, y: 0.5, z: 3 } })]), bench);
  expect(faults).toEqual([]);
  expect(made).toMatchObject({ name: "Bench 3", kind: "box", role: "seat", size: bench.size, rotation: bench.rotation, material: "oak", parentId: null });
  expect(made.id).not.toBe("Bench");
  expect(objectBox(made).min.x - objectBox(bench).max.x).toBeCloseTo(0.5, 5);
  expect([made.position.y, made.position.z]).toEqual([0.5, 0]);
});

it("takes the nearest free side inside the room, closer where it is narrow", () => {
  const right = object("Bench", { position: { x: 5, y: 0.5, z: 0 } });
  expect(copy(scene([right]), right).made.position).toEqual({ x: 2.5, y: 0.5, z: 0 });
  // Something else on that side: to the front.
  const taken = scene([right, object("Case", { position: { x: 2.4, y: 0.5, z: 0 } })]);
  expect(copy(taken, right).made.position).toEqual({ x: 5, y: 0.5, z: 1.5 });
  const small = object("Bench"), narrow = scene([small], { bounds: { width: 6.2, depth: 1, height: 4 } });
  expect(copy(narrow, small)).toMatchObject({ made: { position: { x: 2.1 } }, faults: [] });
  // A volume around both is not in the way.
  const volume = object("Volume", { kind: "volume", size: { width: 10, height: 3, depth: 6 }, position: { x: 0, y: 1.5, z: 0 } });
  expect(copy(scene([small, volume]), small)).toMatchObject({ made: { position: { x: 2.5, z: 0 } }, faults: [] });
});

it("is still asked for in a full room: the scene's own rule says why not", () => {
  const bench = object("Bench"), full = scene([bench], { bounds: { width: 2, depth: 1, height: 4 } });
  expect(canDuplicate(full, bench)).toBe(true);
  expect(copy(full, bench).faults).toContain("out-of-bounds");
});

it("keeps an opening in its wall, and does not offer it where the wall has no room", () => {
  const wall = object("Wall", { kind: "wall", size: { width: 6, height: 3, depth: 0.2 }, position: { x: 0, y: 1.5, z: 0 }, rotation: { x: 0, y: 90, z: 0 } });
  const door = object("Door", { kind: "opening", parentId: "Wall", size: { width: 1, height: 2, depth: 0.3 }, position: { x: 0, y: 1, z: 0 }, rotation: { x: 0, y: 90, z: 0 } });
  expect(copy(scene([wall, door]), door)).toMatchObject({ made: { name: "Door 2", parentId: "Wall", position: { x: 0, y: 1, z: 1.5 } }, faults: [] });
  expect(canDuplicate(scene([wall, door]), door)).toBe(true);
  expect(canDuplicate(scene([{ ...wall, size: { ...wall.size, width: 1.8 } }, door]), door)).toBe(false);
  // The wall has a child, which a copy would not have.
  expect(canDuplicate(scene([wall, door]), wall)).toBe(false);
});

it.each([0, 15, 30, 45, 90, 135, 200, -60])("keeps an opening in a wall turned %i degrees, clear of the wall's other openings", (y) => {
  const c = Math.cos((y * Math.PI) / 180), s = Math.sin((y * Math.PI) / 180), rotation = { x: 0, y, z: 0 };
  const wall = object("Wall", { kind: "wall", size: { width: 6, height: 3, depth: 0.2 }, position: { x: 1, y: 1.5, z: 0.5 }, rotation });
  const door = (id: string, along: number) => object(id, { kind: "opening", parentId: "Wall", size: { width: 1, height: 2, depth: 0.3 }, position: { x: 1 + along * c, y: 1, z: 0.5 - along * s }, rotation });
  const first = door("Door", 0), next = scene([wall, first, door("Left", -1.05), door("Right", 1.05)]);
  const { made, faults } = copy(next, first), x = made.position.x - 1, z = made.position.z - 0.5;
  expect(faults).toEqual([]);
  // Off the middle of the wall's thickness, and along it from its middle.
  expect(x * s + z * c).toBeCloseTo(0, 5);
  expect(Math.abs(x * c - z * s)).toBeGreaterThanOrEqual(2.05);
  expect(Math.abs(x * c - z * s)).toBeLessThanOrEqual(2.5);
  expect(canDuplicate(scene([{ ...wall, size: { ...wall.size, width: 4 } }, ...next.objects.slice(1)]), first)).toBe(false);
});

it("follows a wall that is drawn along its depth, and does not offer an opening in one that leans", () => {
  const wall = object("Wall", { kind: "wall", size: { width: 0.2, height: 3, depth: 6 }, position: { x: 0, y: 1.5, z: 0 } });
  const door = object("Door", { kind: "opening", parentId: "Wall", size: { width: 0.3, height: 2, depth: 1 }, position: { x: 0, y: 1, z: 0 } });
  expect(copy(scene([wall, door]), door)).toMatchObject({ made: { position: { x: 0, y: 1, z: 1.5 } }, faults: [] });
  expect(canDuplicate(scene([{ ...wall, rotation: { x: 0, y: 0, z: 20 } }, door]), door)).toBe(false);
});

it("is for basic shapes that nothing holds in place", () => {
  const can = (extra: Partial<SceneObject>, settings: Scene["settings"] = {}) => { const o = object("One", extra); return canDuplicate(scene([o], { settings }), o); };
  for (const kind of ["box", "wall", "platform", "stair", "ramp", "column", "volume", "figure"]) expect(can({ kind }), kind).toBe(true);
  for (const kind of ["world", "part", "native_cad", "camera", "fixture"]) expect(can({ kind }), kind).toBe(false);
  expect([can({ asset: "users/u/a.glb" }), can({ locked: true }), can({}, { blockout: { structureLocked: true, centreLine: 0, settingLine: 0, northAngle: 0 } })]).toEqual([false, false, false]);
});

it("counts on from a number in the name, past those that are taken", () => {
  expect(nextName("Column 3", ["Column 3", "column 4"])).toBe("Column 5");
  expect(nextName("12", ["12"])).toBe("12 2");
  expect(nextName("A".repeat(200), []).length).toBeLessThanOrEqual(200);
});
