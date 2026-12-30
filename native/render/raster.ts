/**
 * Deterministic CPU reference rasterizer (#391). Not the GPU renderer: it is
 * the CI reference that GPU output is later compared against. One sample
 * offset per pass over a full z-buffer; passes are averaged. All randomness
 * comes from the pinned seed, so equal inputs give equal pixels.
 */
import { add, cross, dot, length, mulberry32, normalize, scale, sub, type Vec3 } from './math';
import type { ResolvedScene } from './scene';
import type { TextureWrap } from './take-manifest';
import { beamShape } from '../../shared/lens/stage/light';

export interface CameraParams { id: string; revision: number; position: Vec3; target: Vec3; verticalFovDeg: number; near: number; /** World up when absent. */ up?: Vec3; /** Width over height the lens settings are for. */ aspect?: number }
export interface RasterOptions { width: number; height: number; samples: number; seed: number; ambient?: number; exposure?: number; background?: Vec3 }
export interface RasterResult { linear: Float32Array; ids: Int32Array; width: number; height: number; samples: number }

export const RENDER_DEFAULTS = { ambient: 0.08, exposure: 1, background: [0.02, 0.02, 0.025] as Vec3 };

export function cameraBasis(c: CameraParams) {
  const f = normalize(sub(c.target, c.position));
  let r = cross(f, c.up ?? [0, 1, 0]);
  if (length(r) < 1e-9) r = [1, 0, 0];
  r = normalize(r);
  const u = cross(r, f);
  return { f, r, u };
}

/** Projects a world point to continuous pixel coordinates; null behind the near plane. Shared by renderer and tests. */
export function projectPoint(c: CameraParams, width: number, height: number, p: Vec3): [number, number, number] | null {
  const { f, r, u } = cameraBasis(c), d = sub(p, c.position), depth = dot(d, f);
  if (depth < c.near) return null;
  const t = Math.tan((c.verticalFovDeg * Math.PI) / 360), aspect = width / height;
  const sx = dot(d, r) / depth / (t * aspect), sy = dot(d, u) / depth / t;
  return [((sx + 1) / 2) * width, ((1 - sy) / 2) * height, depth];
}

interface ClipVert { view: Vec3 /* x right, y up, depth */; world: Vec3; uv: [number, number] }
function clipNear(vs: ClipVert[], near: number): ClipVert[] {
  const out: ClipVert[] = [];
  for (let i = 0; i < vs.length; i++) {
    const a = vs[i], b = vs[(i + 1) % vs.length], ina = a.view[2] >= near, inb = b.view[2] >= near;
    if (ina) out.push(a);
    if (ina !== inb) {
      const t = (near - a.view[2]) / (b.view[2] - a.view[2]);
      const lerp = (x: Vec3, y: Vec3): Vec3 => add(x, scale(sub(y, x), t));
      out.push({ view: lerp(a.view, b.view), world: lerp(a.world, b.world), uv: [a.uv[0] + (b.uv[0] - a.uv[0]) * t, a.uv[1] + (b.uv[1] - a.uv[1]) * t] });
    }
  }
  return out;
}

/** Sample offsets: a stratified n×n grid, jittered inside each cell by the seed. samples must be a square (1, 4, 9, 16 …). */
export function sampleOffsets(samples: number, seed: number): [number, number][] {
  const n = Math.round(Math.sqrt(samples));
  if (n * n !== samples || n < 1) throw new RangeError('Samples must be a square number');
  if (n === 1) return [[0.5, 0.5]];
  const rand = mulberry32(seed), out: [number, number][] = [];
  for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) out.push([(i + rand()) / n, (j + rand()) / n]);
  return out;
}

export interface ScreenTri { x: [number, number, number]; y: [number, number, number]; w: [number, number, number]; world: [Vec3, Vec3, Vec3]; uv: [[number, number], [number, number], [number, number]]; tri: number }
/** Projects every triangle once (with near clipping) into screen-space fans. w is 1/depth. */
export function screenTriangles(scene: ResolvedScene, cam: CameraParams, W: number, H: number): ScreenTri[] {
  const { f, r, u } = cameraBasis(cam), t = Math.tan((cam.verticalFovDeg * Math.PI) / 360), aspect = W / H, screen: ScreenTri[] = [];
  scene.triangles.forEach((tri, index) => {
    const vs: ClipVert[] = tri.p.map((p, k) => { const d = sub(p, cam.position); return { view: [dot(d, r), dot(d, u), dot(d, f)] as Vec3, world: p, uv: tri.uv[k] }; });
    const poly = clipNear(vs, cam.near);
    for (let k = 1; k + 1 < poly.length; k++) {
      const vv = [poly[0], poly[k], poly[k + 1]];
      const px = vv.map(q => ((q.view[0] / q.view[2] / (t * aspect) + 1) / 2) * W) as [number, number, number];
      const py = vv.map(q => ((1 - q.view[1] / q.view[2] / t) / 2) * H) as [number, number, number];
      screen.push({ x: px, y: py, w: vv.map(q => 1 / q.view[2]) as [number, number, number], world: vv.map(q => q.world) as [Vec3, Vec3, Vec3], uv: vv.map(q => q.uv) as ScreenTri['uv'], tri: index });
    }
  });
  return screen;
}

/** Brings a texture position into 0..1 the way the texture asks for. `clamp` is left to the texel lookup. */
export const wrapped = (x: number, how: TextureWrap = 'clamp') => how === 'clamp' ? x : how === 'repeat' ? x - Math.floor(x) : 1 - Math.abs(x - 2 * Math.floor(x / 2) - 1);

/** The surface colour before any light. */
export function albedoAt(scene: ResolvedScene, st: ScreenTri, k0: number, k1: number, k2: number): Vec3 {
  const mat = scene.materials[scene.triangles[st.tri].material];
  if (!mat.texture) return mat.base;
  const across = mat.texture.wrap?.[0], down = mat.texture.wrap?.[1];
  const tu = wrapped(k0 * st.uv[0][0] + k1 * st.uv[1][0] + k2 * st.uv[2][0], across), tv = wrapped(k0 * st.uv[0][1] + k1 * st.uv[1][1] + k2 * st.uv[2][1], down);
  const tx = Math.min(mat.texture.width - 1, Math.max(0, Math.floor(tu * mat.texture.width))), ty = Math.min(mat.texture.height - 1, Math.max(0, Math.floor(tv * mat.texture.height)));
  const ti = (ty * mat.texture.width + tx) * 3;
  return [mat.base[0] * mat.texture.linear[ti], mat.base[1] * mat.texture.linear[ti + 1], mat.base[2] * mat.texture.linear[ti + 2]];
}

export function rasterize(scene: ResolvedScene, cam: CameraParams, o: RasterOptions): RasterResult {
  const { width: W, height: H } = o, ambient = o.ambient ?? RENDER_DEFAULTS.ambient, exposure = o.exposure ?? RENDER_DEFAULTS.exposure, bg = o.background ?? RENDER_DEFAULTS.background;
  const screen = screenTriangles(scene, cam, W, H);
  const accum = new Float32Array(W * H * 3), depth = new Float32Array(W * H), color = new Float32Array(W * H * 3), ids = new Int32Array(W * H);
  const shade = (st: ScreenTri, b0: number, b1: number, b2: number, px: number, py: number, out: Float32Array, o3: number) => {
    const tri = scene.triangles[st.tri], mat = scene.materials[tri.material];
    const iw = b0 * st.w[0] + b1 * st.w[1] + b2 * st.w[2];
    const k0 = (b0 * st.w[0]) / iw, k1 = (b1 * st.w[1]) / iw, k2 = (b2 * st.w[2]) / iw;
    const albedo = albedoAt(scene, st, k0, k1, k2);
    let rgb: Vec3;
    if (mat.unlit) rgb = albedo;
    else {
      const P = add(add(scale(st.world[0], k0), scale(st.world[1], k1)), scale(st.world[2], k2));
      let N = tri.normal;
      if (dot(N, sub(cam.position, P)) < 0) N = scale(N, -1); // two-sided
      rgb = scale(albedo, ambient);
      for (const l of scene.lights) {
        const L = sub(l.position, P), d2 = dot(L, L), cos = dot(N, normalize(L));
        if (cos <= 0) continue;
        const shape = l.beam ? beamShape(l.beam, (Math.acos(Math.max(-1, Math.min(1, -dot(l.beam.direction, normalize(L))))) * 180) / Math.PI) : 1;
        const e = (l.intensityCd * shape * cos) / d2 / Math.PI;
        rgb = [rgb[0] + albedo[0] * l.color[0] * e, rgb[1] + albedo[1] * l.color[1] * e, rgb[2] + albedo[2] * l.color[2] * e];
      }
      rgb = scale(rgb, exposure);
    }
    if (scene.instances[tri.instance].proxy && Math.floor((px + py) / 6) % 2 === 0) rgb = [0.5 * rgb[0] + 0.5, 0.5 * rgb[1], 0.5 * rgb[2] + 0.5];
    out[o3] = rgb[0]; out[o3 + 1] = rgb[1]; out[o3 + 2] = rgb[2];
  };
  const pass = (ox: number, oy: number, idPass: boolean) => {
    depth.fill(0); // stores 1/depth; 0 = infinitely far
    if (idPass) ids.fill(-1);
    else for (let i = 0; i < W * H; i++) { color[i * 3] = bg[0]; color[i * 3 + 1] = bg[1]; color[i * 3 + 2] = bg[2]; }
    for (const st of screen) {
      const [x0, x1, x2] = st.x, [y0, y1, y2] = st.y;
      const area = (x1 - x0) * (y2 - y0) - (x2 - x0) * (y1 - y0);
      if (Math.abs(area) < 1e-12) continue;
      const minX = Math.max(0, Math.floor(Math.min(x0, x1, x2) - ox)), maxX = Math.min(W - 1, Math.ceil(Math.max(x0, x1, x2) - ox));
      const minY = Math.max(0, Math.floor(Math.min(y0, y1, y2) - oy)), maxY = Math.min(H - 1, Math.ceil(Math.max(y0, y1, y2) - oy));
      for (let y = minY; y <= maxY; y++) {
        const sy = y + oy;
        for (let x = minX; x <= maxX; x++) {
          const sx = x + ox;
          const b0 = ((x1 - sx) * (y2 - sy) - (x2 - sx) * (y1 - sy)) / area;
          const b1 = ((x2 - sx) * (y0 - sy) - (x0 - sx) * (y2 - sy)) / area;
          const b2 = 1 - b0 - b1;
          if (b0 < 0 || b1 < 0 || b2 < 0) continue;
          const iw = b0 * st.w[0] + b1 * st.w[1] + b2 * st.w[2], p = y * W + x;
          // Compare in the buffer's precision. Otherwise identical fragments
          // can replace each other when the stored inverse depth rounded down.
          const storedDepth = Math.fround(iw);
          if (storedDepth <= depth[p]) continue;
          depth[p] = storedDepth;
          if (idPass) ids[p] = scene.triangles[st.tri].instance;
          else shade(st, b0, b1, b2, sx, sy, color, p * 3);
        }
      }
    }
  };
  const offsets = sampleOffsets(o.samples, o.seed);
  for (const [ox, oy] of offsets) { pass(ox, oy, false); for (let i = 0; i < accum.length; i++) accum[i] += color[i]; }
  for (let i = 0; i < accum.length; i++) accum[i] /= offsets.length;
  pass(0.5, 0.5, true);
  return { linear: accum, ids, width: W, height: H, samples: o.samples };
}
