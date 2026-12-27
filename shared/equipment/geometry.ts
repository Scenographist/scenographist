/** Geometry of equipment, from its box and stated figures alone. Pure; metres, degrees, scene axes. */
import { add, rad, rotate, type Vec3 } from "../lens/geometry";
import type { SceneObject } from "../scene";
import type { LedScreenParams, LoudspeakerParams, ProjectorParams } from "./schema";

type Placed = Pick<SceneObject, "position" | "rotation" | "size">;
/** The middle of the front face: where a lens or horn is taken to be. */
export const frontPoint = (o: Placed): Vec3 => add(o.position, rotate({ x: 0, y: 0, z: o.size.depth / 2 }, o.rotation));
export const facing = (o: Placed): Vec3 => rotate({ x: 0, y: 0, z: 1 }, o.rotation);

/** The projected image on a plane square to the axis, `distance` in front of the lens. */
export function projectedImage(p: Pick<ProjectorParams, "throwRatio" | "shiftX" | "shiftY" | "pixelsWide" | "pixelsHigh">, distance: number) {
  const width = distance / p.throwRatio, height = (width * p.pixelsHigh) / p.pixelsWide;
  const x = p.shiftX * width, y = p.shiftY * height;
  return { width, height, centre: { x, y }, corners: ([[-1, -1], [1, -1], [1, 1], [-1, 1]] as const).map(([i, j]): Vec3 => ({ x: x + (i * width) / 2, y: y + (j * height) / 2, z: distance })) };
}
/** The same image's corners in the scene: lower left, lower right, upper right, upper left as the projector sees them. */
export function projectedCorners(o: Placed, p: ProjectorParams, distance: number): Vec3[] {
  const lens = frontPoint(o);
  // Facing along +Z with Y up, the projector's own right is local -X.
  return projectedImage(p, distance).corners.map((c) => add(lens, rotate({ x: -c.x, y: c.y, z: c.z }, o.rotation)));
}
/** Where the lens must stand from a screen this wide, over its whole zoom range. */
export const throwRange = (p: Pick<ProjectorParams, "throwMin" | "throwMax">, imageWidth: number) => ({ min: p.throwMin * imageWidth, max: p.throwMax * imageWidth });

/** Width and height of the nominal pattern on a plane square to the axis; null at 180° and over, where it has no edge. */
export function dispersionAt(p: Pick<LoudspeakerParams, "horizontalAngle" | "verticalAngle">, distance: number) {
  if (p.horizontalAngle === null || p.verticalAngle === null) return null;
  const span = (angle: number) => (angle < 180 ? 2 * distance * Math.tan(rad(angle / 2)) : null);
  return { width: span(p.horizontalAngle), height: span(p.verticalAngle) };
}

const WHOLE = 5e-4; // Half a millimetre over the whole screen: typing, not a part cabinet.
/** Cabinets that fit the screen's own size. `whole` is false when the size is not a whole number of them. */
export function cabinetLayout(size: Pick<SceneObject["size"], "width" | "height">, p: Pick<LedScreenParams, "cabinetWidth" | "cabinetHeight" | "pixelsWide" | "pixelsHigh">) {
  const columns = Math.max(1, Math.round(size.width / p.cabinetWidth)), rows = Math.max(1, Math.round(size.height / p.cabinetHeight));
  const whole = Math.abs(columns * p.cabinetWidth - size.width) <= WHOLE && Math.abs(rows * p.cabinetHeight - size.height) <= WHOLE;
  return {
    columns, rows, whole, count: columns * rows,
    fitted: { width: columns * p.cabinetWidth, height: rows * p.cabinetHeight },
    resolution: p.pixelsWide && p.pixelsHigh ? { width: columns * p.pixelsWide, height: rows * p.pixelsHigh } : null,
    pitchMm: p.pixelsWide && p.pixelsHigh ? { x: (p.cabinetWidth * 1000) / p.pixelsWide, y: (p.cabinetHeight * 1000) / p.pixelsHigh } : null,
  };
}
