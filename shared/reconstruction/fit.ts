/**
 * Native offline fit from one calibrated photo (#31). No model, no GPU.
 *
 * Input: a pinhole camera with known intrinsics and pose over a ground plane
 * (scene y = 0), and one binary mask per object, the same kind of mask the
 * GPU worker validates (gpu/sam3d/handler.py `validate_masks`: H x W, 0/1).
 * Output: an editable box per mask in scene metres, each dimension marked
 * measured or not, and the same pose shape the host contract uses
 * (worker/services/sam3d.ts `hostOutputSchema`), so the existing layout path
 * can apply it.
 *
 * Method: the lowest mask pixel in each column is a ground contact; its ray
 * meets the ground plane. The front edge gives width and the front face's
 * distance; a visible side edge gives depth. The top of the silhouette above
 * the front edge, cut by the front face's vertical plane, gives height when
 * the camera is below the object's top. Anything one view cannot fix (depth
 * of an object seen square-on, height of an object seen from above) is
 * flagged ambiguous, kept as an unmeasured estimate, and stays visual-only.
 *
 * Limits: a level camera (pitch 0, so vertical edges stay vertical and every
 * column's lowest pixel is a ground contact; a tilted camera is refused),
 * axis-aligned boxes standing on the ground, unoccluded masks.
 */
import { z } from "zod";

export const FIT_ALGORITHM = "ground-contact-box/1";

export const intrinsicsSchema = z
  .object({
    width: z.number().int().min(16).max(16384),
    height: z.number().int().min(16).max(16384),
    fx: z.number().finite().positive(),
    fy: z.number().finite().positive(),
    cx: z.number().finite(),
    cy: z.number().finite(),
  })
  .strict()
  .superRefine((k, ctx) => {
    // A focal length far outside the image size is a unit mistake (mm for px), not a lens.
    for (const f of ["fx", "fy"] as const)
      if (k[f] < 0.1 * k.width || k[f] > 20 * k.width) ctx.addIssue({ code: "custom", message: `${f} is not a plausible focal length in pixels`, path: [f] });
    if (!(k.cx > 0 && k.cx < k.width)) ctx.addIssue({ code: "custom", message: "cx is outside the image", path: ["cx"] });
    if (!(k.cy > 0 && k.cy < k.height)) ctx.addIssue({ code: "custom", message: "cy is outside the image", path: ["cy"] });
  });
export type Intrinsics = z.infer<typeof intrinsicsSchema>;
/** Camera position in scene metres, looking along -z, tilted down by `pitchDeg`. */
export const extrinsicsSchema = z
  .object({ position: z.object({ x: z.number().finite(), y: z.number().finite().positive(), z: z.number().finite() }).strict(), pitchDeg: z.number().min(0).max(80) })
  .strict();
export type Extrinsics = z.infer<typeof extrinsicsSchema>;
export interface Camera {
  intrinsics: Intrinsics;
  extrinsics: Extrinsics;
}

export interface LabelledMask {
  /** Stable source id (the host's object id); survives refits and scale changes. */
  id: string;
  label: string;
  width: number;
  height: number;
  /** Row-major, one byte per pixel, 0 or 1. */
  bits: Uint8Array;
}

type V3 = [number, number, number];
const dot = (a: V3, b: V3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
function basis(e: Extrinsics) {
  const t = (e.pitchDeg * Math.PI) / 180;
  const right: V3 = [1, 0, 0];
  const up: V3 = [0, Math.cos(t), -Math.sin(t)];
  const forward: V3 = [0, -Math.sin(t), -Math.cos(t)];
  return { right, up, forward };
}
/** Scene point to OpenCV camera coordinates (x right, y down, z forward), as the host contract uses. */
export function toCamera(cam: Camera, p: V3): V3 {
  const { right, up, forward } = basis(cam.extrinsics), c = cam.extrinsics.position;
  const d: V3 = [p[0] - c.x, p[1] - c.y, p[2] - c.z];
  return [dot(d, right), -dot(d, up), dot(d, forward)];
}
export function project(cam: Camera, p: V3): [number, number] | null {
  const [x, y, zc] = toCamera(cam, p), k = cam.intrinsics;
  if (zc <= 1e-9) return null;
  return [k.fx * (x / zc) + k.cx, k.fy * (y / zc) + k.cy];
}
function ray(cam: Camera, u: number, v: number): { origin: V3; dir: V3 } {
  const k = cam.intrinsics, { right, up, forward } = basis(cam.extrinsics), c = cam.extrinsics.position;
  const dx = (u - k.cx) / k.fx, dy = (v - k.cy) / k.fy;
  const dir: V3 = [0, 1, 2].map((i) => right[i] * dx - up[i] * dy + forward[i]) as V3;
  return { origin: [c.x, c.y, c.z], dir };
}
/** Where the pixel's ray meets the ground (y = 0), or null if it never does. */
export function groundPoint(cam: Camera, u: number, v: number): V3 | null {
  const { origin, dir } = ray(cam, u, v);
  if (dir[1] >= -1e-12) return null;
  const t = -origin[1] / dir[1];
  return [origin[0] + t * dir[0], 0, origin[2] + t * dir[2]];
}
function hitPlaneZ(cam: Camera, u: number, v: number, z0: number): V3 | null {
  const { origin, dir } = ray(cam, u, v);
  if (Math.abs(dir[2]) < 1e-12) return null;
  const t = (z0 - origin[2]) / dir[2];
  return t > 0 ? [origin[0] + t * dir[0], origin[1] + t * dir[1], z0] : null;
}

// ------------------------------------------------------------ synthetic render

export interface TargetBox {
  id: string;
  label: string;
  centre: { x: number; z: number };
  size: { width: number; depth: number; height: number };
  /** Rotation about +y, degrees. */
  yawDeg: number;
}
function corners(b: TargetBox): V3[] {
  const a = (b.yawDeg * Math.PI) / 180, cs = Math.cos(a), sn = Math.sin(a), out: V3[] = [];
  for (const sx of [-0.5, 0.5]) for (const sz of [-0.5, 0.5]) for (const y of [0, b.size.height]) {
    const lx = sx * b.size.width, lz = sz * b.size.depth;
    out.push([b.centre.x + lx * cs + lz * sn, y, b.centre.z - lx * sn + lz * cs]);
  }
  return out;
}
function hull(points: [number, number][]) {
  const p = [...points].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const cross = (o: number[], a: number[], b: number[]) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const lower: [number, number][] = [], upper: [number, number][] = [];
  for (const q of p) { while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], q) <= 0) lower.pop(); lower.push(q); }
  for (const q of p.reverse()) { while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], q) <= 0) upper.pop(); upper.push(q); }
  return lower.slice(0, -1).concat(upper.slice(0, -1));
}
function inside(poly: [number, number][], x: number, y: number) {
  for (let i = 0; i < poly.length; i++) {
    const [a, b] = [poly[i], poly[(i + 1) % poly.length]];
    if ((b[0] - a[0]) * (y - a[1]) - (b[1] - a[1]) * (x - a[0]) < 0) return false;
  }
  return true;
}
/** Exact silhouette of a box as a binary mask (pixel centres inside the projected hull). */
export function renderMask(cam: Camera, box: TargetBox): LabelledMask {
  const { width, height } = cam.intrinsics;
  const pts = corners(box).map((c) => project(cam, c));
  if (pts.some((p) => !p)) throw new Error(`${box.id} is behind the camera`);
  const poly = hull(pts as [number, number][]);
  const bits = new Uint8Array(width * height);
  const xs = poly.map((p) => p[0]), ys = poly.map((p) => p[1]);
  for (let v = Math.max(0, Math.floor(Math.min(...ys))); v < Math.min(height, Math.ceil(Math.max(...ys))); v++)
    for (let u = Math.max(0, Math.floor(Math.min(...xs))); u < Math.min(width, Math.ceil(Math.max(...xs))); u++)
      if (inside(poly, u + 0.5, v + 0.5)) bits[v * width + u] = 1;
  return { id: box.id, label: box.label, width, height, bits };
}

// ------------------------------------------------------------------------- fit

export interface FittedDimension {
  value: number;
  /** False when one view cannot fix it: an estimate, kept visual-only. */
  measured: boolean;
}
export interface FittedBox {
  sourceId: string;
  label: string;
  centre: { x: number; y: number; z: number };
  width: FittedDimension;
  depth: FittedDimension;
  height: FittedDimension;
  yawDeg: number;
  /** Set when any dimension is unmeasured: a person must review before it counts as measured. */
  review: string[];
  provenance: "visual only";
  contactPoints: number;
}
export interface FitOptions {
  /** Depth assumed for an object seen square-on, metres. Never reported as measured. */
  defaultDepth: number;
  /** Ground points closer than this to the front line count as front edge, metres. */
  tolerance: number;
}
export const DEFAULT_FIT: FitOptions = { defaultDepth: 0.5, tolerance: 0.03 };

const median = (xs: number[]) => {
  const s = [...xs].sort((a, b) => a - b), m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};

/** Ground contact points of a mask: the bottom of the lowest set pixel in every column. */
export function supportPoints(cam: Camera, mask: LabelledMask) {
  const out: { u: number; ground: V3 }[] = [];
  for (let u = 0; u < mask.width; u++) {
    let low = -1;
    for (let v = mask.height - 1; v >= 0; v--) if (mask.bits[v * mask.width + u]) { low = v; break; }
    if (low < 0) continue;
    const g = groundPoint(cam, u + 0.5, low + 1);
    if (g) out.push({ u, ground: g });
  }
  return out;
}

export function fitMask(cam: Camera, mask: LabelledMask, opts: FitOptions = DEFAULT_FIT): FittedBox | null {
  const k = intrinsicsSchema.parse(cam.intrinsics);
  if (extrinsicsSchema.parse(cam.extrinsics).pitchDeg !== 0)
    throw new Error(`${FIT_ALGORITHM} needs a level camera (pitch 0); a tilted camera's silhouette tops are not ground contacts`);
  if (mask.width !== k.width || mask.height !== k.height) throw new Error(`Mask ${mask.id} is ${mask.width}x${mask.height}; the image is ${k.width}x${k.height}`);
  if (mask.bits.some((b) => b !== 0 && b !== 1)) throw new Error(`Mask ${mask.id} is not binary`);
  const pts = supportPoints(cam, mask);
  if (pts.length < 3) return null;
  const zf = Math.max(...pts.map((p) => p.ground[2]));
  const front = pts.filter((p) => zf - p.ground[2] <= opts.tolerance);
  const x0 = Math.min(...pts.map((p) => p.ground[0])), x1 = Math.max(...pts.map((p) => p.ground[0]));
  const zBack = Math.min(...pts.map((p) => p.ground[2]));
  const review: string[] = [];
  const seenDepth = zf - zBack > opts.tolerance * 2;
  const depth: FittedDimension = seenDepth ? { value: zf - zBack, measured: true } : { value: opts.defaultDepth, measured: false };
  if (!seenDepth) review.push("depth: no side face visible from this camera");
  // Height: top of the silhouette above the front edge, on the front face's plane.
  const tops: number[] = [];
  for (const p of front) {
    let top = -1;
    for (let v = 0; v < mask.height; v++) if (mask.bits[v * mask.width + p.u]) { top = v; break; }
    const hit = top >= 0 ? hitPlaneZ(cam, p.u + 0.5, top, zf) : null;
    if (hit) tops.push(hit[1]);
  }
  if (!tops.length) return null;
  const h = median(tops);
  const fromAbove = cam.extrinsics.position.y > h;
  const height: FittedDimension = { value: h, measured: !fromAbove };
  if (fromAbove) review.push("height: camera above the object's top; the silhouette top may be its back edge (upper bound)");
  return {
    sourceId: mask.id,
    label: mask.label,
    centre: { x: (x0 + x1) / 2, y: h / 2, z: zf - depth.value / 2 },
    width: { value: x1 - x0, measured: true },
    depth,
    height,
    yawDeg: 0,
    review,
    provenance: "visual only",
    contactPoints: pts.length,
  };
}

export function fitAll(cam: Camera, masks: LabelledMask[], opts = DEFAULT_FIT) {
  const ids = new Set<string>();
  for (const m of masks) {
    if (ids.has(m.id)) throw new Error(`Duplicate mask id ${m.id}`);
    ids.add(m.id);
  }
  const fitted: FittedBox[] = [], unfitted: string[] = [];
  for (const m of masks) {
    const f = fitMask(cam, m, opts);
    if (f) fitted.push(f);
    else unfitted.push(m.id);
  }
  return { fitted, unfitted };
}

/**
 * Manual scale correction: the designer states one true length. Positions
 * scale about the camera (a wrong camera height scales the whole fit about
 * it), every dimension scales, and every id and measured flag is kept.
 */
export function correctScale(cam: Camera, fit: FittedBox[], ref: { sourceId: string; axis: "width" | "depth" | "height"; metres: number }) {
  const target = fit.find((f) => f.sourceId === ref.sourceId);
  if (!target) throw new Error(`No fitted object ${ref.sourceId}`);
  if (!target[ref.axis].measured) throw new Error(`${ref.sourceId} ${ref.axis} was not measured; choose a measured length`);
  const s = ref.metres / target[ref.axis].value;
  if (!(s > 0.01 && s < 100)) throw new Error("Scale correction is out of range");
  const c = cam.extrinsics.position;
  const dim = (d: FittedDimension) => ({ ...d, value: d.value * s });
  return {
    scale: s,
    fitted: fit.map((f) => ({
      ...f,
      centre: { x: c.x + (f.centre.x - c.x) * s, y: f.centre.y * s, z: c.z + (f.centre.z - c.z) * s },
      width: dim(f.width),
      depth: dim(f.depth),
      height: dim(f.height),
    })),
  };
}

/** The fit in the host contract's pose shape (rotation, camera-space translation, extent). */
export function toHostObjects(cam: Camera, fit: FittedBox[]) {
  const t = (cam.extrinsics.pitchDeg * Math.PI) / 360;
  // Object-to-camera rotation: the camera's pitch about x (identity at pitch 0), as w, x, y, z.
  const q: [number, number, number, number] = [Math.cos(t), -Math.sin(t), 0, 0];
  return fit.map((f) => ({
    id: f.sourceId,
    label: f.label,
    glb: `${f.sourceId}.glb`,
    rotation_wxyz: q,
    translation: toCamera(cam, [f.centre.x, f.centre.y, f.centre.z]),
    extent: [f.width.value, f.height.value, f.depth.value] as [number, number, number],
  }));
}
