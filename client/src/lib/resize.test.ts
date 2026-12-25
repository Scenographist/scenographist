import { expect, it } from "vitest";
import { resizeOps } from "@shared/resize";

const at = (y: number, height: number) => ({ id: "a", position: { x: 1, y, z: -2 }, rotation: { x: 0, y: 0, z: 0 }, size: { width: 2, depth: 1, height } });

it.each([[0.5, 1, 3, 1.5], [0.5, 1, 0.4, 0.2], [2.5, 1, 2, 3]])("keeps the base when the height changes (centre %f, %f m to %f m)", (y, height, next, centre) => {
  const [resize, move, ...rest] = resizeOps(at(y, height), "height", next);
  expect(resize).toEqual({ type: "resize", id: "a", size: { width: 2, depth: 1, height: next } });
  expect(move).toEqual({ type: "move", id: "a", position: { x: 1, y: centre, z: -2 } });
  expect(rest).toEqual([]);
});

it.each(["width", "depth"] as const)("does not move an object when its %s changes", (axis) => {
  expect(resizeOps(at(0.5, 1), axis, 4)).toEqual([{ type: "resize", id: "a", size: { width: 2, depth: 1, height: 1, [axis]: 4 } }]);
});
