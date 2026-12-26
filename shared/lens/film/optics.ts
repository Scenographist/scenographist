// Camera optics for the film lens (#15). Pure maths, browser and Worker.
import type { SceneObject } from "../../scene";
import {
  add,
  deg,
  normalize,
  rad,
  rotate,
  scale,
  sub,
  unrotate,
  type Vec3,
} from "../geometry";
import { aspectValue, type CameraParams, type LedWallParams } from "./schema";

/**
 * Sensor gates in millimetres. Checked in December 2026 against secondary
 * sources and, for the ARRI formats, against photosite counts times pitch:
 * ALEXA Mini LF open gate 4448 × 3096 at 8.25 µm = 36.70 × 25.54 mm;
 * ALEXA 35 open gate 4608 × 3164 at 6.075 µm = 27.99 × 19.22 mm. Super 35
 * 4-perf is the SMPTE camera aperture (0.980 × 0.735 in); Micro Four Thirds
 * is the standard's 17.3 × 13.0 mm. Manufacturers' own datasheet pages could
 * not be fetched from the build environment, so docs/lenses.md keeps a
 * reminder to confirm them there before release.
 */
export const sensorFormats = [
  { name: "Full frame 3:2", width: 36, height: 24 },
  { name: "Super 35 (4-perf)", width: 24.89, height: 18.66 },
  { name: "ARRI ALEXA Mini LF open gate", width: 36.7, height: 25.54 },
  { name: "ARRI ALEXA 35 open gate", width: 27.99, height: 19.22 },
  { name: "Micro Four Thirds", width: 17.3, height: 13 },
] as const;
export const primeLenses = [18, 25, 35, 50, 85] as const;

/** Field of view in degrees for a gate dimension and focal length (both mm). */
export function fieldOfView(gate: number, focalLength: number) {
  return deg(2 * Math.atan(gate / (2 * focalLength)));
}
/** The part of the sensor used by the chosen aspect ratio, in mm. */
export function gateCrop(
  sensorWidth: number,
  sensorHeight: number,
  aspect: number,
) {
  return sensorWidth / sensorHeight > aspect
    ? { width: sensorHeight * aspect, height: sensorHeight }
    : { width: sensorWidth, height: sensorWidth / aspect };
}
export function cameraOptics(p: CameraParams) {
  const gate = gateCrop(p.sensorWidth, p.sensorHeight, aspectValue[p.aspect]);
  return {
    gate,
    horizontal: fieldOfView(gate.width, p.focalLength),
    vertical: fieldOfView(gate.height, p.focalLength),
  };
}
type Pose = Pick<SceneObject, "position" | "rotation">;

export function cameraView(camera: Pose, params: CameraParams, label: string) {
  return {
    position: camera.position,
    rotation: camera.rotation,
    fov: cameraOptics(params).vertical,
    aspect: aspectValue[params.aspect],
    label,
  };
}

/** Unit ray in world space through a frame point u, v in [-1, 1]. */
export function cameraRay(camera: Pose, p: CameraParams, u: number, v: number) {
  const { gate } = cameraOptics(p);
  const local = normalize({
    x: (u * gate.width) / (2 * p.focalLength),
    y: (v * gate.height) / (2 * p.focalLength),
    z: -1,
  });
  return rotate(local, camera.rotation);
}
/**
 * Four frustum corner points at a distance in metres along the view axis,
 * ordered bottom-left, bottom-right, top-right, top-left. The camera looks
 * down its local -Z axis with +Y up, as three.js and USD cameras do.
 */
export function frustumCorners(
  camera: Pose,
  p: CameraParams,
  distance: number,
): Vec3[] {
  const { gate } = cameraOptics(p);
  const hx = (gate.width / (2 * p.focalLength)) * distance,
    hy = (gate.height / (2 * p.focalLength)) * distance;
  return [
    { x: -hx, y: -hy, z: -distance },
    { x: hx, y: -hy, z: -distance },
    { x: hx, y: hy, z: -distance },
    { x: -hx, y: hy, z: -distance },
  ].map((c) => add(camera.position, rotate(c, camera.rotation)));
}
/** True when a world point lies inside the camera's view pyramid. */
export function inFrustum(camera: Pose, p: CameraParams, point: Vec3) {
  const local = unrotate(sub(point, camera.position), camera.rotation);
  if (local.z >= 0) return false;
  const { gate } = cameraOptics(p);
  const depth = -local.z;
  return (
    Math.abs(local.x) <= (gate.width / (2 * p.focalLength)) * depth + 1e-9 &&
    Math.abs(local.y) <= (gate.height / (2 * p.focalLength)) * depth + 1e-9
  );
}

// LED wall: a vertical cylinder section. The arc is centred on the wall
// object's local -Z direction and faces its centre of curvature.
export function ledWallExtent(p: LedWallParams) {
  const half = rad(p.arc / 2);
  const width = half >= Math.PI / 2 ? 2 * p.radius : 2 * p.radius * Math.sin(half);
  const zMin = -p.radius,
    zMax = half >= Math.PI ? p.radius : -p.radius * Math.cos(half);
  return { width, depth: Math.max(zMax - zMin, 0.01), height: p.height, zMin, zMax };
}
/** Centre of curvature at floor level of the wall, in world space. */
export function ledWallCentre(
  wall: Pick<SceneObject, "position" | "size" | "rotation">,
  p: LedWallParams,
) {
  const e = ledWallExtent(p);
  const offset = rotate(
    { x: 0, y: -wall.size.height / 2, z: -(e.zMin + e.zMax) / 2 },
    { x: 0, y: wall.rotation.y, z: 0 },
  );
  return add(wall.position, offset);
}
/** World point on the wall surface at angle t (degrees from centre) and height h. */
export function ledWallPoint(
  wall: Pick<SceneObject, "position" | "size" | "rotation">,
  p: LedWallParams,
  t: number,
  h: number,
) {
  const centre = ledWallCentre(wall, p);
  const local = { x: p.radius * Math.sin(rad(t)), y: h, z: -p.radius * Math.cos(rad(t)) };
  return add(centre, rotate(local, { x: 0, y: wall.rotation.y, z: 0 }));
}
export interface LedCoverage {
  /** Fraction of the frame (0–1) whose rays land on the wall. */
  frame: number;
  /** Fraction of the wall surface inside the camera's view. */
  wall: number;
  /** True when any part of the frame misses the wall. */
  leavesWall: boolean;
  /** Wall samples seen by the camera, as [angle, height] pairs. */
  seen: [number, number][];
}
/**
 * Intersect the camera's frame rays with the wall's inner surface. Occluding
 * set pieces are not considered (open question on #15).
 */
export function ledWallCoverage(
  camera: Pose,
  cp: CameraParams,
  wall: Pick<SceneObject, "position" | "size" | "rotation">,
  wp: LedWallParams,
  samples = { u: 48, v: 27, angle: 72, height: 18 },
): LedCoverage {
  const centre = ledWallCentre(wall, wp);
  const yaw = { x: 0, y: wall.rotation.y, z: 0 };
  let hits = 0;
  for (let i = 0; i < samples.u; i++)
    for (let j = 0; j < samples.v; j++) {
      const u = ((i + 0.5) / samples.u) * 2 - 1,
        v = ((j + 0.5) / samples.v) * 2 - 1;
      const dir = unrotate(cameraRay(camera, cp, u, v), yaw);
      const o = unrotate(sub(camera.position, centre), yaw);
      if (hitsWall(o, dir, wp)) hits++;
    }
  const seen: [number, number][] = [];
  for (let i = 0; i < samples.angle; i++)
    for (let j = 0; j < samples.height; j++) {
      const t = -wp.arc / 2 + ((i + 0.5) / samples.angle) * wp.arc,
        h = ((j + 0.5) / samples.height) * wp.height;
      if (inFrustum(camera, cp, ledWallPoint(wall, wp, t, h))) seen.push([t, h]);
    }
  const frame = hits / (samples.u * samples.v);
  return {
    frame,
    wall: seen.length / (samples.angle * samples.height),
    leavesWall: frame < 1 - 1e-9,
    seen,
  };
}
/** Count matching horizontal centre-line sensor columns. This measures the wall intersection only. */
export function ledWallCentreColumns(
  camera: Pose, cp: CameraParams,
  wall: Pick<SceneObject, "position" | "size" | "rotation">, wp: LedWallParams, count = 1920,
) {
  if (!Number.isInteger(count) || count < 1 || count > 8192) throw new RangeError("Invalid sensor column count");
  const yaw = { x: 0, y: wall.rotation.y, z: 0 };
  const origin = unrotate(sub(camera.position, ledWallCentre(wall, wp)), yaw);
  let missed = 0;
  for (let i = 0; i < count; i++) {
    const u = ((i + 0.5) / count) * 2 - 1;
    if (!hitsWall(origin, unrotate(cameraRay(camera, cp, u, 0), yaw), wp)) missed++;
  }
  return { count, missed, kind: "centre_line_preview" as const };
}
function hitsWall(o: Vec3, d: Vec3, p: LedWallParams) {
  // Solve |o + t d|² = R² in XZ for t > 0, nearest valid hit first.
  const a = d.x * d.x + d.z * d.z,
    b = 2 * (o.x * d.x + o.z * d.z),
    c = o.x * o.x + o.z * o.z - p.radius * p.radius;
  if (a < 1e-12) return false;
  const disc = b * b - 4 * a * c;
  if (disc < 0) return false;
  const roots = [(-b - Math.sqrt(disc)) / (2 * a), (-b + Math.sqrt(disc)) / (2 * a)];
  for (const t of roots) {
    if (t <= 1e-9) continue;
    const hit = add(o, scale(d, t));
    const angle = deg(Math.atan2(hit.x, -hit.z));
    if (Math.abs(angle) <= p.arc / 2 + 1e-9 && hit.y >= 0 && hit.y <= p.height)
      return true;
  }
  return false;
}
/** Linear interpolation of a dolly move between two poses, s in [0, 1]. */
export function dollyPose(
  start: Pose,
  end: Pose,
  s: number,
): Pose {
  const lerp = (a: number, b: number) => a + (b - a) * s;
  return {
    position: {
      x: lerp(start.position.x, end.position.x),
      y: lerp(start.position.y, end.position.y),
      z: lerp(start.position.z, end.position.z),
    },
    rotation: {
      x: lerp(start.rotation.x, end.rotation.x),
      y: lerp(start.rotation.y, end.rotation.y),
      z: lerp(start.rotation.z, end.rotation.z),
    },
  };
}
