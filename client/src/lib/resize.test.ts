import { expect, it } from "vitest";
import { objectBox } from "@shared/scene";
import { resizeOps } from "@shared/resize";

const at = (y: number, height: number) => ({ id: "a", position: { x: 1, y, z: -2 }, size: { width: 2, depth: 1, height }, rotation: { x: 0, y: 30, z: 0 } });

it.each([[0.5, 1, 3, 1.5], [0.5, 1, 0.4, 0.2], [2.5, 1, 2, 3]])("keeps the base when the height changes (centre %f, %f m to %f m)", (y, height, next, centre) => {
  const [resize, move, ...rest] = resizeOps(at(y, height), "height", next);
  expect(resize).toEqual({ type: "resize", id: "a", size: { width: 2, depth: 1, height: next } });
  expect(move).toEqual({ type: "move", id: "a", position: { x: 1, y: centre, z: -2 } });
  expect(rest).toEqual([]);
});

it.each(["width", "depth"] as const)("does not move an object when its %s changes", (axis) => {
  expect(resizeOps(at(0.5, 1), axis, 4)).toEqual([{ type: "resize", id: "a", size: { width: 2, depth: 1, height: 1, [axis]: 4 } }]);
});

it("keeps a tilted object standing, whichever of its sides is the way up", () => {
  // Lying on its back: its depth is upright and its height runs along the floor.
  const lying = { id: "a", position: { x: 0, y: 0.5, z: 0 }, size: { width: 1, depth: 1, height: 2 }, rotation: { x: 90, y: 0, z: 0 } };
  expect(resizeOps(lying, "height", 3)).toHaveLength(1);
  expect(resizeOps(lying, "height", 1)).toHaveLength(1);
  expect(resizeOps(lying, "depth", 2)[1]).toMatchObject({ type: "move", position: { x: 0, y: 1, z: 0 } });
  const leaning = { ...lying, position: { x: 0, y: 3, z: 0 }, rotation: { x: 30, y: 45, z: 10 } };
  for (const axis of ["width", "depth", "height"] as const) {
    const [, move] = resizeOps(leaning, axis, 1.7) as [unknown, { position: typeof leaning.position }];
    expect(objectBox({ ...leaning, position: move.position, size: { ...leaning.size, [axis]: 1.7 } }).min.y).toBeCloseTo(objectBox(leaning).min.y, 8);
  }
});
