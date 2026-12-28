/**
 * Where a projector's image lands (#1149): straight rays from one point at the
 * lens to the first solid in the way. Pure geometry; see docs/equipment.md for
 * what it leaves out. An object without its own flat shape stops light as its
 * box, and nothing reflects.
 */
import { dot, length, rotate, sub, unrotate, type Vec3 } from "../lens/geometry";
import { openingCuts, wallPieces } from "../lens/games/doorways";
import type { Scene, SceneObject } from "../scene";
import { OPEN_EQUIPMENT } from "./kinds";
import { frontPoint } from "./geometry";
import { paramsOf, type ProjectorParams } from "./schema";

/** Kinds whose box is not a solid thing: voids, lattices, open seating and the curved wall. */
const NOT_SOLID = new Set<string>([...OPEN_EQUIPMENT, "world", "opening", "part", "volume", "camera", "fixture", "lighting_position", "seating_block", "led_wall"]);
export const FLOOR = "floor";
export interface Solid { id: string; centre: Vec3; rotation: Vec3; half: Vec3; gauze: boolean }
/** Everything that can catch light, walls with their openings cut out. The floor is the scene's own, at height 0. */
export function solidsOf(scene: Pick<Scene, "objects" | "bounds">): Solid[] {
  const { walls } = openingCuts(scene.objects), out: Solid[] = [];
  for (const o of scene.objects) {
    if (!o.visible || NOT_SOLID.has(o.kind)) continue;
    const half = { x: o.size.width / 2, y: o.size.height / 2, z: o.size.depth / 2 }, base = { id: o.id, rotation: o.rotation, gauze: paramsOf(o, "projection_surface")?.type === "gauze" };
    const cut = walls.get(o.id);
    if (!cut) { out.push({ ...base, centre: o.position, half }); continue; }
    for (const p of wallPieces(cut)) {
      const s = (p.s0 + p.s1) / 2, y = (p.y0 + p.y1) / 2, hs = (p.s1 - p.s0) / 2, v = rotate(cut.along === "x" ? { x: s, y, z: 0 } : { x: 0, y, z: s }, o.rotation);
      out.push({ ...base, centre: { x: o.position.x + v.x, y: o.position.y + v.y, z: o.position.z + v.z }, half: { ...half, [cut.along]: hs, y: (p.y1 - p.y0) / 2 } });
    }
  }
  const { width, depth } = scene.bounds, thick = 0.5;
  out.push({ id: FLOOR, centre: { x: 0, y: -thick, z: 0 }, rotation: { x: 0, y: 0, z: 0 }, half: { x: width / 2, y: thick, z: depth / 2 }, gauze: false });
  return out;
}

type Face = "+x" | "-x" | "+y" | "-y" | "+z" | "-z";
interface Hit { id: string; face: Face; t: number }
const AXES = ["x", "y", "z"] as const, NEAR = 1e-6;
/** Entry of the ray `from + t·dir` into a box about the origin; null when it misses or starts inside. */
function enter(from: Vec3, dir: Vec3, half: Vec3): { t: number; face: Face } | null {
  let t0 = -Infinity, t1 = Infinity, face: Face = "+z";
  for (const k of AXES) {
    if (Math.abs(dir[k]) < 1e-15) { if (Math.abs(from[k]) > half[k]) return null; continue; }
    const side = dir[k] > 0 ? -1 : 1, near = (side * half[k] - from[k]) / dir[k], far = (-side * half[k] - from[k]) / dir[k];
    if (near > t0) { t0 = near; face = `${side < 0 ? "-" : "+"}${k}` as Face; }
    t1 = Math.min(t1, far);
    if (t0 > t1) return null;
  }
  return t0 > NEAR ? { t: t0, face } : null;
}
const inside = (p: Vec3, half: Vec3) => AXES.every((k) => Math.abs(p[k]) < half[k] - 1e-6);

interface Beam { lens: Vec3; p: ProjectorParams; /** Scene direction through image point (u, v), 0–1 from the lower left; one metre along the axis per unit. */ dir: (u: number, v: number) => Vec3; right: Vec3; up: Vec3; ahead: Vec3 }
function beamOf(o: SceneObject, p: ProjectorParams): Beam {
  // Facing +Z with Y up, the projector's own right is local -X.
  const right = rotate({ x: -1, y: 0, z: 0 }, o.rotation), up = rotate({ x: 0, y: 1, z: 0 }, o.rotation), ahead = rotate({ x: 0, y: 0, z: 1 }, o.rotation);
  const w = 1 / p.throwRatio, h = (w * p.pixelsHigh) / p.pixelsWide;
  const dir = (u: number, v: number) => {
    const x = (u - 0.5 + p.shiftX) * w, y = (v - 0.5 + p.shiftY) * h;
    return { x: ahead.x + right.x * x + up.x * y, y: ahead.y + right.y * x + up.y * y, z: ahead.z + right.z * x + up.z * y };
  };
  return { lens: frontPoint(o), p, dir, right, up, ahead };
}
interface Target { solid: Solid; /** The box a nanometre larger, so an image that exactly fills a surface keeps its edges. */ half: Vec3; from: Vec3; x: Vec3; y: Vec3; z: Vec3 }
/** Solids in their own frame, less those wholly outside the beam. */
function targets(beam: Beam, solids: Solid[], own: string): Target[] {
  const corners = [beam.dir(0, 0), beam.dir(1, 0), beam.dir(1, 1), beam.dir(0, 1)];
  const middle = beam.dir(0.5, 0.5);
  const planes = corners.map((a, i) => { const b = corners[(i + 1) % 4], n = { x: a.y * b.z - a.z * b.y, y: a.z * b.x - a.x * b.z, z: a.x * b.y - a.y * b.x }, l = length(n) * Math.sign(dot(n, middle)); return { x: n.x / l, y: n.y / l, z: n.z / l }; });
  return solids.flatMap((solid) => {
    if (solid.id === own) return [];
    const to = sub(solid.centre, beam.lens), r = length(solid.half);
    if (dot(to, beam.ahead) < -r || planes.some((n) => dot(to, n) < -r)) return [];
    const local = (v: Vec3) => unrotate(v, solid.rotation);
    return [{ solid, half: { x: solid.half.x + 1e-9, y: solid.half.y + 1e-9, z: solid.half.z + 1e-9 }, from: local(sub(beam.lens, solid.centre)), x: local({ x: 1, y: 0, z: 0 }), y: local({ x: 0, y: 1, z: 0 }), z: local({ x: 0, y: 0, z: 1 }) }];
  });
}
function first(list: Target[], d: Vec3): Hit | null {
  let best: Hit | null = null;
  for (const { solid, half, from, x, y, z } of list) {
    const hit = enter(from, { x: d.x * x.x + d.y * y.x + d.z * z.x, y: d.x * x.y + d.y * y.y + d.z * z.y, z: d.x * x.z + d.y * y.z + d.z * z.z }, half);
    if (hit && (!best || hit.t < best.t)) best = { id: solid.id, ...hit };
  }
  return best;
}

/** Image coordinates of a point relative to the lens, `z` metres along the axis. */
const imagePoint = (beam: Beam, to: Vec3, z: number) => ({
  u: (dot(to, beam.right) / z) * beam.p.throwRatio - beam.p.shiftX + 0.5,
  v: ((dot(to, beam.up) / z) * beam.p.throwRatio * beam.p.pixelsWide) / beam.p.pixelsHigh - beam.p.shiftY + 0.5,
});
/** For each cell of the image, the targets whose outline reaches it, in their own order. A ray meets no others, so the result is the same. */
function byCell(beam: Beam, list: Target[], columns: number, rows: number): Target[][] {
  const out = Array.from({ length: columns * rows }, (): Target[] => []), edge = 1e-6;
  for (const t of list) {
    let u0 = Infinity, u1 = -Infinity, v0 = Infinity, v1 = -Infinity;
    for (let k = 0; k < 8; k++) {
      const c = rotate({ x: k & 1 ? t.half.x : -t.half.x, y: k & 2 ? t.half.y : -t.half.y, z: k & 4 ? t.half.z : -t.half.z }, t.solid.rotation);
      const to = sub({ x: t.solid.centre.x + c.x, y: t.solid.centre.y + c.y, z: t.solid.centre.z + c.z }, beam.lens), z = dot(to, beam.ahead);
      // Partly beside or behind the lens, it has no outline: it may be anywhere.
      if (z < 1e-3) { u0 = v0 = 0; u1 = v1 = 1; break; }
      const { u, v } = imagePoint(beam, to, z);
      u0 = Math.min(u0, u); u1 = Math.max(u1, u); v0 = Math.min(v0, v); v1 = Math.max(v1, v);
    }
    const i0 = Math.max(0, Math.floor((u0 - edge) * columns)), i1 = Math.min(columns - 1, Math.floor((u1 + edge) * columns));
    const j0 = Math.max(0, Math.floor((v0 - edge) * rows)), j1 = Math.min(rows - 1, Math.floor((v1 + edge) * rows));
    for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) out[j * columns + i].push(t);
  }
  return out;
}

/** One patch of the image on one flat face. `at` runs lower left, lower right, upper right, upper left. */
export interface Patch { id: string; face: Face; uv: [number, number, number, number]; at: [Vec3, Vec3, Vec3, Vec3] }
export interface Throw { projectorId: string; lens: Vec3; patches: Patch[]; /** Share of the image that lands on each object; a gauze also lets the light on, so these can pass 1 together. */ shares: Map<string, number>; /** Objects the lens is inside. */ buried: string[] }
const COLUMNS = 48, ROWS = 27, SPLITS = 3;
/** Follow the whole image. Mixed cells are split, so an edge is found to 1/384 of the image; anything narrower than 1/48 may be missed. */
export function throwImage(scene: Pick<Scene, "objects" | "bounds">, projector: SceneObject, solids = solidsOf(scene)): Throw | null {
  const p = paramsOf(projector, "projector");
  if (!p) return null;
  const beam = beamOf(projector, p), all = targets(beam, solids, projector.id), out: Throw = { projectorId: projector.id, lens: beam.lens, patches: [], shares: new Map(), buried: [] };
  out.buried = Array.from(new Set(all.filter((t) => inside(t.from, t.solid.half)).map((t) => t.solid.id)));
  const point = (d: Vec3, t: number): Vec3 => ({ x: beam.lens.x + d.x * t, y: beam.lens.y + d.y * t, z: beam.lens.z + d.z * t });
  const opaque = all.filter((t) => !t.solid.gauze);
  // The image passes a gauze and goes on, so each gauze is followed on its own, up to whatever stops the light first.
  const passes: { list: Target[]; only: string | null }[] = [{ list: opaque, only: null }, ...all.filter((t) => t.solid.gauze).map((t) => ({ list: [...opaque, t], only: t.solid.id }))];
  for (const { list, only } of passes) {
    const cache = new Map<number, Hit | null>(), fine = 2 * 2 ** SPLITS, stride = COLUMNS * fine + 1, near = byCell(beam, list, COLUMNS, ROWS);
    const hit = (i: number, j: number) => {
      const key = j * stride + i; let h = cache.get(key);
      if (h === undefined) { h = first(near[Math.min(ROWS - 1, Math.floor(j / fine)) * COLUMNS + Math.min(COLUMNS - 1, Math.floor(i / fine))], beam.dir(i / (COLUMNS * fine), j / (ROWS * fine))); cache.set(key, h); }
      return h;
    };
    const cell = (i: number, j: number, size: number) => {
      const c = [hit(i, j), hit(i + size, j), hit(i + size, j + size), hit(i, j + size)], mid = hit(i + size / 2, j + size / 2);
      const same = c.every((h) => h?.id === mid?.id && h?.face === mid?.face);
      if (!same && size > 2) { const s = size / 2; cell(i, j, s); cell(i + s, j, s); cell(i, j + s, s); cell(i + s, j + s, s); return; }
      if (!mid || (only !== null && mid.id !== only)) return;
      out.shares.set(mid.id, (out.shares.get(mid.id) ?? 0) + (size * size) / (COLUMNS * ROWS * fine * fine));
      if (!same) return;
      const u0 = i / (COLUMNS * fine), u1 = (i + size) / (COLUMNS * fine), v0 = j / (ROWS * fine), v1 = (j + size) / (ROWS * fine);
      const at = ([[u0, v0], [u1, v0], [u1, v1], [u0, v1]] as const).map(([u, v], k) => point(beam.dir(u, v), c[k]!.t)) as Patch["at"];
      out.patches.push({ id: mid.id, face: mid.face, uv: [u0, v0, u1, v1], at });
    };
    for (let j = 0; j < ROWS; j++) for (let i = 0; i < COLUMNS; i++) cell(i * fine, j * fine, fine);
  }
  return out;
}

/** A test for one starting point: does anything solid stand between it and `from + to`? Gauze lets light and sound through. */
export function blockerFrom(from: Vec3, solids: Solid[], skip: string[]): (to: Vec3) => boolean {
  const list = solids.filter((s) => !s.gauze && !skip.includes(s.id)).map((s) => {
    const local = (v: Vec3) => unrotate(v, s.rotation);
    return { half: s.half, from: local(sub(from, s.centre)), x: local({ x: 1, y: 0, z: 0 }), y: local({ x: 0, y: 1, z: 0 }), z: local({ x: 0, y: 0, z: 1 }) };
  });
  return (d) => list.some(({ half, from: f, x, y, z }) => {
    const hit = enter(f, { x: d.x * x.x + d.y * y.x + d.z * z.x, y: d.x * x.y + d.y * y.y + d.z * z.y, z: d.x * x.z + d.y * y.z + d.z * z.z }, half);
    return hit !== null && hit.t < 1 - 1e-6;
  });
}
/** Whether light from a projector reaches a point, worked backwards from the point. `on` is the object the point belongs to. */
export function reaches(projector: SceneObject, solids: Solid[], point: Vec3, on: string): boolean {
  const p = paramsOf(projector, "projector");
  if (!p) return false;
  const beam = beamOf(projector, p), to = sub(point, beam.lens), z = dot(to, beam.ahead);
  if (z <= NEAR) return false;
  const { u, v } = imagePoint(beam, to, z);
  if (u < 0 || u > 1 || v < 0 || v > 1) return false;
  return !blockerFrom(beam.lens, solids, [on, projector.id])(to);
}

export interface SurfaceImage {
  surfaceId: string;
  /** Which face the light meets: the local +Z front, or the back. */
  lit: "front" | "rear";
  /** False when the surface is set up for the other side. */
  suits: boolean;
  /** Share of the image that lands here, and share that does not. */
  landed: number;
  spill: number;
  /** The whole image on this surface's plane, spill included: edges in metres, or null when part of it never meets the plane. */
  outline: { corners: Vec3[]; bottom: number; top: number; left: number; right: number; area: number } | null;
  /** Longer over shorter of each pair of opposite edges; 1 is no keystone. */
  keystone: { horizontal: number; vertical: number } | null;
  /** Side of a square with one pixel's area, at the finest and coarsest corner, mm. */
  pixelMm: { min: number; max: number } | null;
  /** Lumens over the whole outline: an even average that ignores lens loss, ambient light and surface gain. */
  averageLux: number | null;
}
const cross = (a: Vec3, b: Vec3): Vec3 => ({ x: a.y * b.z - a.z * b.y, y: a.z * b.x - a.x * b.z, z: a.x * b.y - a.y * b.x });
/** What a projector does on one projection surface; null when none of its light arrives there. */
export function imageOn(thrown: Throw, projector: SceneObject, surface: SceneObject): SurfaceImage | null {
  const p = paramsOf(projector, "projector"), s = paramsOf(surface, "projection_surface"), landed = Math.min(1, thrown.shares.get(surface.id) ?? 0);
  if (!p || !s || !landed) return null;
  const beam = beamOf(projector, p), n = rotate({ x: 0, y: 0, z: 1 }, surface.rotation), from = dot(sub(beam.lens, surface.position), n);
  const lit = from >= 0 ? "front" as const : "rear" as const, plane = Math.abs(from) - surface.size.depth / 2, facing = from >= 0 ? n : { x: -n.x, y: -n.y, z: -n.z };
  const dirs = [beam.dir(0, 0), beam.dir(1, 0), beam.dir(1, 1), beam.dir(0, 1)], fall = dirs.map((d) => -dot(d, facing));
  const base = { surfaceId: surface.id, lit, suits: s.projection === "both" || s.projection === lit, landed, spill: 1 - landed };
  if (plane <= NEAR || fall.some((f) => f <= NEAR)) return { ...base, outline: null, keystone: null, pixelMm: null, averageLux: null };
  const at = dirs.map((d, i) => { const t = plane / fall[i]; return { x: beam.lens.x + d.x * t, y: beam.lens.y + d.y * t, z: beam.lens.z + d.z * t }; });
  const edge = (a: number, b: number) => length(sub(at[a], at[b])), bottom = edge(0, 1), right = edge(1, 2), top = edge(2, 3), left = edge(3, 0);
  const area = length(cross(sub(at[2], at[0]), sub(at[3], at[1]))) / 2;
  // A small solid angle about direction d covers t²·|d|·dΩ/cos on the plane; per unit of image plane that is plane²/fall³.
  const pixel = (p.pixelsHigh / p.pixelsWide / p.throwRatio ** 2) / (p.pixelsWide * p.pixelsHigh), sizes = fall.map((f) => Math.sqrt((pixel * plane ** 2) / f ** 3) * 1000);
  const ratio = (a: number, b: number) => Math.max(a, b) / Math.min(a, b);
  return { ...base, outline: { corners: at, bottom, top, left, right, area }, keystone: { horizontal: ratio(bottom, top), vertical: ratio(left, right) }, pixelMm: { min: Math.min(...sizes), max: Math.max(...sizes) }, averageLux: p.lumens === null ? null : p.lumens / area };
}

/** Shares of a projection surface that one or more, and two or more, projectors light on its lit faces. */
export function surfaceCover(scene: Pick<Scene, "objects" | "bounds">, surface: SceneObject, solids = solidsOf(scene), across = 48) {
  const s = paramsOf(surface, "projection_surface");
  if (!s) return null;
  const n = rotate({ x: 0, y: 0, z: 1 }, surface.rotation), down = Math.max(1, Math.min(200, Math.round((across * surface.size.height) / surface.size.width)));
  const projectors = scene.objects.filter((o) => o.kind === "projector" && o.visible).flatMap((o) => {
    const from = dot(sub(frontPoint(o), surface.position), n), side = from >= 0 ? "front" : "rear";
    return Math.abs(from) > surface.size.depth / 2 && (s.projection === "both" || s.projection === side) ? [{ o, z: (Math.sign(from) * surface.size.depth) / 2 }] : [];
  });
  let one = 0, two = 0;
  for (let j = 0; j < down; j++) for (let i = 0; i < across; i++) {
    let lit = 0;
    for (const { o, z } of projectors) {
      const v = rotate({ x: ((i + 0.5) / across - 0.5) * surface.size.width, y: ((j + 0.5) / down - 0.5) * surface.size.height, z }, surface.rotation);
      if (reaches(o, solids, { x: surface.position.x + v.x, y: surface.position.y + v.y, z: surface.position.z + v.z }, surface.id) && ++lit === 2) break;
    }
    if (lit) one++;
    if (lit > 1) two++;
  }
  return { lit: one / (across * down), overlap: two / (across * down) };
}

/** Results are kept per scene state, since the viewport and the Inspector ask for the same ones. */
const kept = new WeakMap<Pick<Scene, "objects" | "bounds">, Map<string, Throw>>();
/** The latest images by all they depend on: the projector and what its beam meets. Moving something out of the beam costs nothing. */
const recent = new Map<string, Throw>(), RECENT = 24;
function recentImage(scene: Pick<Scene, "objects" | "bounds">, o: SceneObject, solids: Solid[]): Throw | null {
  const p = paramsOf(o, "projector");
  if (!p) return null;
  const key = JSON.stringify([o.id, o.position, o.rotation, o.size, p, targets(beamOf(o, p), solids, o.id).map((t) => t.solid)]);
  const made = recent.get(key) ?? throwImage(scene, o, solids)!;
  recent.delete(key);
  recent.set(key, made);
  if (recent.size > RECENT) recent.delete(recent.keys().next().value!);
  return made;
}
export function sceneThrows(scene: Pick<Scene, "objects" | "bounds">): Map<string, Throw> {
  let map = kept.get(scene);
  if (!map) {
    map = new Map();
    const on = scene.objects.filter((o) => o.kind === "projector" && o.visible), solids = on.length ? solidsOf(scene) : [];
    for (const o of on) { const t = recentImage(scene, o, solids); if (t) map.set(o.id, t); }
    kept.set(scene, map);
  }
  return map;
}
