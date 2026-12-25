import { expect, it } from "vitest";
import { Euler, Matrix4, Quaternion, Vector3 } from "three";
import { composeNativeWorld, nativeRegenerationDiff, type NativeComposition } from "@shared/native/composition";
import { duplicate, groupWith, resizeShared, ungroup, type NativeInstance } from "./native-edits";

const row = (id: string, over: Partial<NativeInstance> = {}): NativeInstance =>
  ({ id, definitionId: "frame", parentId: null, position: [0, 0, 0], rotation: [0, 0, 0], locked: false, materialOverrides: {}, ...over });
const world: NativeComposition = {
  version: 1, units: "m", id: "world", revision: 4,
  definitions: [{ version: 1, units: "m", id: "frame", revision: 2, name: "Frame", kind: "frame", width: 3, height: 2, depth: 0.1, openingWidth: 2, openingHeight: 1.5 }],
  instances: [
    row("room", { definitionId: null, position: [10, 0, 5], rotation: [17, -31, 65] }),
    row("left", { parentId: "room", position: [2, 0, 0], materialOverrides: { "native:frame:right": "red" } }),
    row("right", { position: [-4, 1, 2], rotation: [-12, 128, 49] }),
  ],
};
const ids = () => { let n = 0; return () => `new-${++n}`; };
const at = (c: NativeComposition, id: string) => c.instances.find((item) => item.id === id)!;
/** World matrix from three.js alone, not from the composer under test. */
function place(c: NativeComposition, id: string): Matrix4 {
  const i = at(c, id), angles = i.rotation.map((n) => (n * Math.PI) / 180) as [number, number, number];
  const local = new Matrix4().compose(new Vector3(...i.position), new Quaternion().setFromEuler(new Euler(...angles, "ZYX")), new Vector3(1, 1, 1));
  return i.parentId ? place(c, i.parentId).multiply(local) : local;
}
const samePlace = (a: NativeComposition, b: NativeComposition, id: string) =>
  place(a, id).elements.forEach((n, i) => expect(place(b, id).elements[i]).toBeCloseTo(n, 8));
const valid = (c: NativeComposition) => expect(nativeRegenerationDiff(world, c, 4).applicable).toBe(true);

it("duplicates a group with its contents and overrides, sharing the definition", () => {
  const { composition, id } = duplicate(world, "room", 3.5, ids());
  valid(composition);
  expect(composition.definitions).toEqual(world.definitions);
  expect(composition.instances.slice(0, 3)).toEqual(world.instances);
  const child = composition.instances.find((item) => item.parentId === id)!;
  expect(at(composition, id).position).toEqual([13.5, 0, 5]);
  expect(child).toEqual({ ...at(world, "left"), id: child.id, parentId: id });
  // A copy is its own object: changing it later must not reach the original.
  child.materialOverrides["native:frame:right"] = "blue";
  expect(at(world, "left").materialOverrides["native:frame:right"]).toBe("red");
});

it("groups and ungroups without moving anything in the world", () => {
  const joined = groupWith(world, "right", "room", ids()).composition;
  valid(joined);
  expect(at(joined, "right").parentId).toBe("room");
  const made = groupWith(world, "right", "left", ids());
  valid(made.composition);
  expect(at(made.composition, made.id)).toMatchObject({ definitionId: null, parentId: "room", position: [2, 0, 0] });
  for (const next of [joined, made.composition]) for (const id of ["room", "left", "right"]) samePlace(world, next, id);
  const out = ungroup({ ...joined, revision: 4 }, "right");
  samePlace(world, out, "right");
  expect(at(out, "right").parentId).toBeNull();
  at(out, "right").rotation.forEach((n, i) => expect(n).toBeCloseTo(at(world, "right").rotation[i], 8));
});

it("removes a group that is left empty, and keeps one that is not", () => {
  expect(ungroup(world, "left").instances.map((item) => item.id)).toEqual(["left", "right"]);
  const two = { ...groupWith(world, "right", "room", ids()).composition, revision: 4 };
  expect(ungroup(two, "right").instances).toHaveLength(3);
});

it("resizes every linked copy, or gives one copy its own shape", () => {
  const placement = { position: [1, 0, 0] as [number, number, number], rotation: [0, 0, 0] as [number, number, number] };
  const all = resizeShared(world, "right", { openingWidth: 2.4 }, placement, "all", ids())!;
  valid(all);
  expect(all.definitions).toEqual([{ ...world.definitions[0], openingWidth: 2.4, revision: 3 }]);
  expect(at(all, "left")).toEqual(at(world, "left"));
  const one = resizeShared(world, "right", { openingWidth: 2.4 }, placement, "one", ids())!;
  valid(one);
  expect(one.definitions).toEqual([world.definitions[0], { ...world.definitions[0], id: "new-1", revision: 0, openingWidth: 2.4 }]);
  expect(nativeRegenerationDiff(world, one, 4).changedIds).toEqual(["right"]);
  expect(composeNativeWorld(one).instances).toHaveLength(3);
  expect(resizeShared(world, "gone", {}, placement, "all", ids())).toBeNull();
});
