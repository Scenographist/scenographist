import type { SceneObject, SceneOp } from "./scene";

type Placed = Pick<SceneObject, "position" | "rotation" | "size">;
const radians = (degrees: number) => (degrees * Math.PI) / 180;

/**
 * Which way an object grows when it gets taller: along its own height, away from
 * whichever end is lower. Straight up for anything upright, turned or upside down.
 */
export function growthDirection({ rotation }: Pick<SceneObject, "rotation">) {
  // The object's own up, turned about X, then Y, then Z, as `objectBox` does.
  const [x, y, z] = [radians(rotation.x), radians(rotation.y), radians(rotation.z)];
  const right = Math.sin(x) * Math.sin(y), up = Math.cos(x);
  const own = { x: right * Math.cos(z) - up * Math.sin(z), y: right * Math.sin(z) + up * Math.cos(z), z: Math.sin(x) * Math.cos(y) };
  const sign = own.y < -1e-9 ? -1 : 1;
  // A quarter turn leaves 6e-17 where there is nothing: it must not reach the scene.
  const clean = (value: number) => Math.abs(value) < 1e-12 ? 0 : sign * value;
  return { x: clean(own.x), y: clean(own.y), z: clean(own.z) };
}

/**
 * Where the centre goes with a new height. A position is the centre of the box, so
 * the object moves by half the change: its lower end stays where it is, on the
 * floor, on a riser, at a sill or in the air. Every edit of a height uses this (#5).
 */
export function centreAtHeight(object: Placed, height: number): SceneObject["position"] {
  const { position, size } = object, up = growthDirection(object);
  // Upright: written so that a base on the floor stays at exactly zero.
  if (!up.x && !up.z) return { ...position, y: position.y - size.height / 2 + height / 2 };
  const by = (height - size.height) / 2;
  return { x: position.x + up.x * by, y: position.y + up.y * by, z: position.z + up.z * by };
}

/** The edits that give an object a new size along one axis, saved as one step. */
export function resizeOps(object: Placed & Pick<SceneObject, "id">, axis: "width" | "depth" | "height", value: number): SceneOp[] {
  const { id, size } = object;
  const resize: SceneOp = { type: "resize", id, size: { ...size, [axis]: value } };
  return axis === "height" ? [resize, { type: "move", id, position: centreAtHeight(object, value) }] : [resize];
}
