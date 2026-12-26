import { objectBox, type SceneObject, type SceneOp } from "./scene";

type Resting = Pick<SceneObject, "position" | "size" | "rotation">;
/**
 * The height an object's centre needs to stand where it stood, at a new size.
 * A position is the centre of the box, and a tilted object's own height is not
 * the way up, so this compares the lowest point before and after. It holds on
 * the floor, on a riser, at a sill or in the air. Every edit of a size uses it (#5).
 */
export function restingHeight(object: Resting, size: SceneObject["size"]): number {
  const by = objectBox(object).min.y - objectBox({ ...object, size }).min.y;
  return Math.abs(by) < 1e-9 ? object.position.y : Math.round((object.position.y + by) * 1e9) / 1e9;
}

/** The object at a new size, with its base where it was. */
export const resized = <T extends Resting>(object: T, size: SceneObject["size"]): T =>
  ({ ...object, size, position: { ...object.position, y: restingHeight(object, size) } });

/** The edits that give an object a new size along one axis and leave its base where it is, saved as one step. */
export function resizeOps(object: Pick<SceneObject, "id"> & Resting, axis: "width" | "depth" | "height", value: number): SceneOp[] {
  const { id } = object, { size, position } = resized(object, { ...object.size, [axis]: value });
  const resize: SceneOp = { type: "resize", id, size };
  return position.y === object.position.y ? [resize] : [resize, { type: "move", id, position }];
}
