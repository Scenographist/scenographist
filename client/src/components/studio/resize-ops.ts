import { objectBox, type SceneObject, type SceneOp } from "@shared/scene";

type Resting = Pick<SceneObject, "position" | "size" | "rotation">;
/**
 * The height an object's centre needs to stand where it stood, at a new size.
 * A position is the centre of the box, and a tilted object's own height is not
 * the way up, so this compares the lowest point before and after.
 */
export function restingHeight(object: Resting, size: SceneObject["size"]): number {
  const by = objectBox(object).min.y - objectBox({ ...object, size }).min.y;
  return Math.abs(by) < 1e-9 ? object.position.y : Math.round((object.position.y + by) * 1e9) / 1e9;
}

/** The edits that give an object a new size along one axis and leave its base where it is. */
export function resizeOps(object: Pick<SceneObject, "id"> & Resting, axis: "width" | "depth" | "height", value: number): SceneOp[] {
  const { id, position } = object, size = { ...object.size, [axis]: value }, y = restingHeight(object, size);
  const resize: SceneOp = { type: "resize", id, size };
  return y === position.y ? [resize] : [resize, { type: "move", id, position: { ...position, y } }];
}
