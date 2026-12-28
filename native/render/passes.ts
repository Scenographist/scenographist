/**
 * Geometry passes of a still (#1164): depth, normal, base colour, object, kind
 * and motion. One sample at each pixel's centre, like the renderer's id buffer,
 * so a pass is never a blend of two surfaces. They describe the scene, not the
 * light. The same inputs give the same numbers.
 */
import { add, dot, scale, sub, type Vec3 } from './math';
import { albedoAt, projectPoint, screenTriangles, type CameraParams } from './raster';
import type { ResolvedScene } from './scene';

/** Given to objects whose take did not record a kind. */
export const UNLABELLED = 'unlabelled';
export interface GeometryPasses {
  width: number; height: number;
  /** Metres along the view direction. Infinity where there is nothing. */
  depth: Float32Array;
  /** World space (+Y up), turned towards the camera. */
  normal: Float32Array;
  /** Scene-linear Rec.709, without light. */
  albedo: Float32Array;
  /** 0 is nothing, n is objects[n - 1]. */
  object: Uint32Array;
  /** 0 is nothing, n is kinds[n - 1]. */
  kind: Uint32Array;
  objects: string[];
  kinds: string[];
  /** Pixels that the surface moved since the previous frame: right and down. Null without one. */
  motion: Float32Array | null;
  /** Pixels whose surface was behind the previous camera. Their motion is written as 0. */
  motionUnknown: number;
}

export function geometryPasses(scene: ResolvedScene, cam: CameraParams, size: { width: number; height: number }, previous?: { scene: ResolvedScene; camera: CameraParams }): GeometryPasses {
  const { width: W, height: H } = size, n = W * H;
  if (previous && (previous.scene.triangles.length !== scene.triangles.length || previous.scene.instances.some((x, i) => x.id !== scene.instances[i]?.id)))
    throw new Error('Motion needs the same objects in both frames');
  const kindOf = (i: number) => scene.instances[i].kind ?? UNLABELLED;
  const kinds = [...new Set(scene.instances.map((_, i) => kindOf(i)))].sort();
  const out: GeometryPasses = {
    width: W, height: H, depth: new Float32Array(n).fill(Infinity), normal: new Float32Array(n * 3), albedo: new Float32Array(n * 3), object: new Uint32Array(n), kind: new Uint32Array(n),
    objects: scene.instances.map(i => i.id), kinds, motion: previous ? new Float32Array(n * 2) : null, motionUnknown: 0,
  };
  // Find the nearest surface first, then describe only that one.
  const inverse = new Float32Array(n), hit = new Int32Array(n).fill(-1), screen = screenTriangles(scene, cam, W, H);
  const weights = (s: number, sx: number, sy: number): [number, number, number] | null => {
    const { x: [x0, x1, x2], y: [y0, y1, y2] } = screen[s], area = (x1 - x0) * (y2 - y0) - (x2 - x0) * (y1 - y0);
    if (Math.abs(area) < 1e-12) return null;
    const b0 = ((x1 - sx) * (y2 - sy) - (x2 - sx) * (y1 - sy)) / area, b1 = ((x2 - sx) * (y0 - sy) - (x0 - sx) * (y2 - sy)) / area;
    return [b0, b1, 1 - b0 - b1];
  };
  screen.forEach((st, s) => {
    const minX = Math.max(0, Math.floor(Math.min(...st.x) - 0.5)), maxX = Math.min(W - 1, Math.ceil(Math.max(...st.x) - 0.5));
    const minY = Math.max(0, Math.floor(Math.min(...st.y) - 0.5)), maxY = Math.min(H - 1, Math.ceil(Math.max(...st.y) - 0.5));
    for (let y = minY; y <= maxY; y++) for (let x = minX; x <= maxX; x++) {
      const b = weights(s, x + 0.5, y + 0.5);
      if (!b || b[0] < 0 || b[1] < 0 || b[2] < 0) continue;
      const near = Math.fround(b[0] * st.w[0] + b[1] * st.w[1] + b[2] * st.w[2]), p = y * W + x;
      if (near > inverse[p]) { inverse[p] = near; hit[p] = s; }
    }
  });
  const place = (t: [Vec3, Vec3, Vec3], k: readonly number[]) => add(add(scale(t[0], k[0]), scale(t[1], k[1])), scale(t[2], k[2]));
  for (let p = 0; p < n; p++) {
    if (hit[p] < 0) continue;
    const st = screen[hit[p]], tri = scene.triangles[st.tri], x = (p % W) + 0.5, y = Math.floor(p / W) + 0.5, b = weights(hit[p], x, y)!;
    const iw = b[0] * st.w[0] + b[1] * st.w[1] + b[2] * st.w[2], k = [(b[0] * st.w[0]) / iw, (b[1] * st.w[1]) / iw, (b[2] * st.w[2]) / iw];
    const P = place(st.world, k);
    out.depth[p] = 1 / iw;
    out.normal.set(dot(tri.normal, sub(cam.position, P)) < 0 ? scale(tri.normal, -1) : tri.normal, p * 3);
    out.albedo.set(albedoAt(scene, st, k[0], k[1], k[2]), p * 3);
    out.object[p] = tri.instance + 1;
    out.kind[p] = kinds.indexOf(kindOf(tri.instance)) + 1;
    if (out.motion && previous) {
      const then = projectPoint(previous.camera, W, H, place(previous.scene.triangles[st.tri].p, onTriangle(tri.p, P)));
      if (then) out.motion.set([x - then[0], y - then[1]], p * 2);
      else out.motionUnknown++;
    }
  }
  return out;
}

/** Where P lies on the whole triangle. The near plane can have cut the drawn one. */
function onTriangle([a, b, c]: [Vec3, Vec3, Vec3], P: Vec3): [number, number, number] {
  const u = sub(b, a), v = sub(c, a), w = sub(P, a), uu = dot(u, u), uv = dot(u, v), vv = dot(v, v), wu = dot(w, u), wv = dot(w, v), d = uu * vv - uv * uv;
  const s = (vv * wu - uv * wv) / d, t = (uu * wv - uv * wu) / d;
  return [1 - s - t, s, t];
}
