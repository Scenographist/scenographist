import { z } from "zod";
import { layoutResultSchema, type LayoutObject, type LayoutResult } from "./image-layout";

export const CALIBRATED_LAYOUT = "scenographist.calibrated-footprint/v1";
const bounded = z.number().finite().min(-100_000).max(100_000);
const unit = z.number().finite().min(-1).max(1);
const point = z.tuple([bounded, bounded]);
const vector = z.tuple([bounded, bounded, bounded]);
const direction = z.tuple([unit, unit, unit]);
const id = z.string().regex(/^[A-Za-z0-9_-]{1,60}$/);
const digest = z.string().regex(/^[a-f0-9]{64}$/);
const size = z.number().int().min(1).max(16_384);
const length = z.number().finite().min(0.01).max(1000);
const scaleFactor = z.number().min(0.001).max(1000);

export const calibratedLayoutSchema = z.object({
  source: z.object({ fileId: digest, width: size, height: size }).strict(),
  camera: z.object({
    id, fx: z.number().finite().positive().max(100_000), fy: z.number().finite().positive().max(100_000),
    cx: bounded, cy: bounded, position: vector, right: direction, down: direction, forward: direction,
  }).strict(),
  scale: z.union([
    z.object({ anchor: id, metresPerUnit: scaleFactor }).strict(),
    z.object({ anchor: id, points: z.tuple([point, point]), distanceM: length }).strict(),
  ]).nullable(),
  observations: z.array(z.object({
    id, maskDigest: digest, label: z.string().trim().min(1).max(120),
    // Actual observed floor intersections in perimeter order, or null for an occluded vertex.
    corners: z.tuple([point.nullable(), point.nullable(), point.nullable(), point.nullable()]),
    // A floor footprint alone gives no height. Height is an independently supplied estimate in metres.
    heightM: length.nullable(),
  }).strict()).min(1).max(32),
}).strict();

type Input = z.infer<typeof calibratedLayoutSchema>;
type Vec = z.infer<typeof vector>;
type Point = z.infer<typeof point>;
const dot = (a: Vec, b: Vec) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: Vec, b: Vec): Vec => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];

const CAMERA_TOLERANCE = 1e-5;
export const MAX_FOOTPRINT_RESIDUAL_PX = 4;

function validBasis({ right, down, forward, position }: Input["camera"]) {
  const axes = [right, down, forward];
  return position[1] > CAMERA_TOLERANCE && axes.every(a => Math.abs(dot(a, a) - 1) <= CAMERA_TOLERANCE) &&
    Math.abs(dot(right, down)) <= CAMERA_TOLERANCE && Math.abs(dot(right, forward)) <= CAMERA_TOLERANCE &&
    Math.abs(dot(down, forward)) <= CAMERA_TOLERANCE && dot(cross(right, down), forward) > 1 - CAMERA_TOLERANCE;
}

function floorIntersection(camera: Input["camera"], pixel: Point): Point | null {
  const x = (pixel[0] - camera.cx) / camera.fx, y = (pixel[1] - camera.cy) / camera.fy;
  const ray = camera.right.map((v, i) => v * x + camera.down[i] * y + camera.forward[i]) as Vec;
  if (ray[1] >= -CAMERA_TOLERANCE) return null;
  const t = -camera.position[1] / ray[1];
  return [camera.position[0] + t * ray[0], camera.position[2] + t * ray[2]];
}

function reproject(camera: Input["camera"], point: Point): Point | null {
  const local: Vec = [point[0] - camera.position[0], -camera.position[1], point[1] - camera.position[2]];
  const depth = dot(local, camera.forward);
  if (depth <= CAMERA_TOLERANCE) return null;
  return [
    camera.cx + camera.fx * dot(local, camera.right) / depth,
    camera.cy + camera.fy * dot(local, camera.down) / depth,
  ];
}

function distance(a: Point, b: Point) {
  return Math.hypot(a[0] - b[0], a[1] - b[1]);
}

function insideImage([x, y]: Point, source: Input["source"]) {
  return x >= 0 && y >= 0 && x < source.width && y < source.height;
}

function metresPerUnit(input: Input, scale: NonNullable<Input["scale"]>): number | null {
  if ("metresPerUnit" in scale) return scale.metresPerUnit;
  const [a, b] = scale.points;
  if (!insideImage(a, input.source) || !insideImage(b, input.source)) return null;
  const start = floorIntersection(input.camera, a);
  const end = floorIntersection(input.camera, b);
  if (!start || !end) return null;
  const span = distance(start, end);
  if (span <= CAMERA_TOLERANCE || !Number.isFinite(span)) return null;
  const derived = scaleFactor.safeParse(scale.distanceM / span);
  return derived.success ? derived.data : null;
}

type HoldReason = "occluded" | "height-missing" | "duplicate-mask" | "outside-image" |
  "unreliable-intersection" | "not-rectangular";
type ObjectFit =
  | { id: string; state: "held"; reason: HoldReason }
  | { id: string; state: "estimated"; object: LayoutObject; residualPx: number };

function fit(input: Input, observation: Input["observations"][number], scale: number, duplicate: boolean): ObjectFit {
  const { camera, source } = input;
  const hold = (reason: HoldReason): ObjectFit => ({ id: observation.id, state: "held", reason });
  if (duplicate) return hold("duplicate-mask");
  if (observation.heightM === null) return hold("height-missing");
  const pixels = observation.corners.filter((p): p is Point => p !== null);
  if (pixels.length !== 4) return hold("occluded");
  if (pixels.some(pixel => !insideImage(pixel, source))) return hold("outside-image");

  const floor = pixels.map(pixel => floorIntersection(camera, pixel)).filter((p): p is Point => p !== null);
  if (floor.length !== 4) return hold("unreliable-intersection");
  const centre: Point = [0, 1].map(axis => floor.reduce((sum, p) => sum + p[axis], 0) / 4) as Point;

  // Average opposite edges. Compare a right-angle footprint with every
  // observed corner after reprojecting into the original photo.
  const a: Point = [floor[1][0] - floor[0][0] + floor[2][0] - floor[3][0], floor[1][1] - floor[0][1] + floor[2][1] - floor[3][1]];
  const b: Point = [floor[3][0] - floor[0][0] + floor[2][0] - floor[1][0], floor[3][1] - floor[0][1] + floor[2][1] - floor[1][1]];
  const width = Math.hypot(...a) / 2, depth = Math.hypot(...b) / 2;
  if (width < CAMERA_TOLERANCE || depth < CAMERA_TOLERANCE) return hold("not-rectangular");
  const u: Point = [a[0] / (2 * width), a[1] / (2 * width)];
  const side = Math.sign(-u[1] * b[0] + u[0] * b[1]);
  if (!side) return hold("not-rectangular");
  const v: Point = [-side * u[1], side * u[0]];
  const corners: Point[] = [[-1,-1], [1,-1], [1,1], [-1,1]].map(([x,z]) => [
    centre[0] + x * u[0] * width / 2 + z * v[0] * depth / 2,
    centre[1] + x * u[1] * width / 2 + z * v[1] * depth / 2,
  ]);
  const projected = corners.map(p => reproject(camera, p));
  if (projected.some(p => p === null)) return hold("unreliable-intersection");
  const residualPx = Math.max(...projected.map((p, i) => distance(p!, pixels[i])));
  if (residualPx > MAX_FOOTPRINT_RESIDUAL_PX) return hold("not-rectangular");

  if ([width * scale, depth * scale].some(n => !Number.isFinite(n) || n < 0.01 || n > 1000))
    return hold("unreliable-intersection");
  return {
    id: observation.id, state: "estimated", residualPx,
    object: {
      id: observation.id, label: observation.label,
      centre: { x: centre[0] * scale, y: observation.heightM / 2, z: centre[1] * scale },
      size: { width: width * scale, height: observation.heightM, depth: depth * scale },
      rotation: { x: 0, y: -Math.atan2(u[1], u[0]) * 180 / Math.PI, z: 0 },
    },
  };
}

export function calibratedFootprints(raw: unknown):
  | { state: "refused"; reason: "invalid-input" | "invalid-camera-basis" | "duplicate-object-id" | "scale-missing" | "invalid-scale-anchor" }
  | { state: "estimated"; algorithm: typeof CALIBRATED_LAYOUT; metresPerUnit: number; fits: ObjectFit[]; result: LayoutResult | null } {
  const parsed = calibratedLayoutSchema.safeParse(raw);
  if (!parsed.success) return { state: "refused", reason: "invalid-input" };
  const input = parsed.data;
  if (!validBasis(input.camera)) return { state: "refused", reason: "invalid-camera-basis" };
  if (new Set(input.observations.map(o => o.id)).size !== input.observations.length)
    return { state: "refused", reason: "duplicate-object-id" };
  if (!input.scale) return { state: "refused", reason: "scale-missing" };
  const scale = metresPerUnit(input, input.scale);
  if (scale === null) return { state: "refused", reason: "invalid-scale-anchor" };
  const masks = new Map<string, number>();
  const footprints = new Map<string, number>();
  const signature = (observation: Input["observations"][number]) =>
    observation.corners.every(p => p !== null) ? observation.corners.map(p => JSON.stringify(p)).sort().join("|") : null;
  for (const observation of input.observations) {
    const key = signature(observation);
    masks.set(observation.maskDigest, (masks.get(observation.maskDigest) ?? 0) + 1);
    if (key) footprints.set(key, (footprints.get(key) ?? 0) + 1);
  }
  const fits = input.observations.map(o => {
    const key = signature(o);
    return fit(input, o, scale, masks.get(o.maskDigest)! > 1 || (key !== null && (footprints.get(key) ?? 0) > 1));
  });
  const objects = fits.flatMap(f => f.state === "estimated" ? [f.object] : []);
  return { state: "estimated", algorithm: CALIBRATED_LAYOUT, metresPerUnit: scale, fits, result: objects.length ? layoutResultSchema.parse({ scale: 1, objects }) : null };
}
