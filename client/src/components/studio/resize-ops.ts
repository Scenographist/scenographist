import type { SceneObject, SceneOp } from "@shared/scene";

/**
 * The edits that give an object a new size along one axis. A position is the
 * centre of the box, so a new height also moves it: the base stays where it is.
 */
export function resizeOps(object: Pick<SceneObject, "id" | "position" | "size">, axis: "width" | "depth" | "height", value: number): SceneOp[] {
  const { id, position, size } = object;
  const resize: SceneOp = { type: "resize", id, size: { ...size, [axis]: value } };
  return axis === "height" ? [resize, { type: "move", id, position: { ...position, y: position.y - size.height / 2 + value / 2 } }] : [resize];
}
