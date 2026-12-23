import { rotate, unrotate, sub, type Vec3 } from "../lens/geometry";

export interface RigFrame { position: Vec3; rotation: Vec3 }
/** Both coordinate systems are right-handed. Scene metres/Y-up -> MVR mm/Z-up.
 * C(x,y,z)=(x,-z,y). Orientations are C R C^-1, not Euler-axis renaming.
 * Scene transforms are WORLD-space even when parentId is set; MVR is local.
 * No object-size scaling: a fixture's dimensions are not a group transform. */
export function mvrTransform(frame: RigFrame, parent?: RigFrame): number[][] {
  const convert = (v: Vec3) => [v.x, -v.z, v.y];
  const local = (v: Vec3) => parent ? unrotate(v, parent.rotation) : v;
  const axes = [{ x: 1, y: 0, z: 0 }, { x: 0, y: 0, z: -1 }, { x: 0, y: 1, z: 0 }];
  const basis = axes.map((v) => convert(local(rotate(v, frame.rotation))));
  const point = parent ? local(sub(frame.position, parent.position)) : frame.position;
  return [...basis, convert(point).map((v) => v * 1000)];
}
export function mvrMatrix(frame: RigFrame, parent?: RigFrame) {
  return mvrTransform(frame, parent).map((row, i) => `{${row.map((v) => {
    const rounded = Number(v.toFixed(i === 3 ? 6 : 9));
    return (Object.is(rounded, -0) ? 0 : rounded).toFixed(i === 3 ? 6 : 9);
  }).join(",")}}`).join("");
}
