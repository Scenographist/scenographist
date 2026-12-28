// What a director checks when a mark moves (#563): the eyeline, the focus and the LED wall's edge behind the performer.
import type { Scene, SceneObject } from "../../scene";
import { add, deg, dot, length, rotate, scale, sub, unrotate, type Vec3 } from "../geometry";
import { cameraOptics, inFrustum, ledWallCentre, ledWallPoint } from "./optics";
import { cameraParamsSchema, filmSettings, ledWallParamsSchema, type CameraParams, type LedWallParams, type Shot } from "./schema";

type Side = "left" | "right";
/** `reason` says what is missing, so an unread value is never shown as a good one. */
type Reading<T> = ({ ok: true } & T) | { ok: false; reason: string };
/** Angle at the performer between the lens and what they look at. `side` is where the target lies in the frame. */
export type Eyeline = Reading<{ angle_deg: number; side: Side }>;
/** Distances along the lens axis. `error_m` is positive when the mark is behind the focus. */
export type Focus = Reading<{ mark_m: number; focus_m: number; error_m: number }>;
/** `margin_m` is the length of wall between the performer and its nearer edge, along the wall; negative when they stand past the edge. */
export type WallEdge = Reading<{ margin_m: number; side: Side } | { margin_m: null; side: null }>;
export interface ShotReading {
  shotId: string;
  number: number;
  /** The mark the focus and the wall edge are read at. */
  subjectId: string | null;
  inFrame: boolean | null;
  eyeline: Eyeline;
  focus: Focus;
  wall: WallEdge;
}
export const readingKeys = ["eyeline", "focus", "wall"] as const;
export type ReadingKey = (typeof readingKeys)[number];

const no = (reason: string) => ({ ok: false as const, reason });
const flat = (v: Vec3): Vec3 => ({ x: v.x, y: 0, z: v.z });

export function shotCamera(scene: Scene, shot: Shot): { camera: SceneObject; optics: CameraParams } | null {
  const camera = scene.objects.find((o) => o.id === shot.cameraId && o.kind === "camera");
  const params = cameraParamsSchema.safeParse(camera?.params);
  if (!camera || !params.success) return null;
  return { camera, optics: { ...params.data, focalLength: shot.lens, focusDistance: shot.continuity?.focusOverride_m ?? params.data.focusDistance } };
}
export function shotWall(scene: Scene, shot: Shot): { wall: SceneObject; params: LedWallParams } | null {
  const wall = scene.objects.find((o) => o.id === shot.continuity?.ledWallId && o.kind === "led_wall");
  const params = ledWallParamsSchema.safeParse(wall?.params);
  return wall && params.success ? { wall, params: params.data } : null;
}

export function readShot(scene: Scene, shot: Shot): ShotReading {
  const marks = shot.continuity?.marks ?? [];
  const at = (role: "performer" | "prop" | "eyeline") => {
    const mark = marks.find((m) => m.role === role);
    return mark && { id: mark.objectId, object: scene.objects.find((o) => o.id === mark.objectId) };
  };
  const performer = at("performer"), target = at("eyeline"), subject = performer ?? at("prop");
  const base = { shotId: shot.id, number: shot.number, subjectId: subject?.id ?? null };
  const seen = shotCamera(scene, shot);
  if (!seen) return { ...base, inFrame: null, eyeline: no("The camera is missing"), focus: no("The camera is missing"), wall: no("The camera is missing") };
  const { camera, optics } = seen, right = rotate({ x: 1, y: 0, z: 0 }, camera.rotation);
  const missing = !subject ? "No performer or prop mark" : !subject.object ? "The mark is missing from the scene" : null;
  const p = subject?.object?.position;

  let eyeline: Eyeline;
  if (!performer) eyeline = no("No performer mark");
  else if (!target) eyeline = no("No eyeline mark");
  else if (!performer.object || !target.object) eyeline = no("The mark is missing from the scene");
  else {
    const lens = sub(camera.position, performer.object.position), look = sub(target.object.position, performer.object.position);
    const d = length(lens) * length(look);
    eyeline = d < 1e-9 ? no("Two of the marks are in the same place")
      : { ok: true, angle_deg: deg(Math.acos(Math.min(1, Math.max(-1, dot(lens, look) / d)))), side: dot(look, right) < 0 ? "left" : "right" };
  }

  let focus: Focus;
  if (missing || !p) focus = no(missing ?? "The mark is missing from the scene");
  else {
    const mark_m = -unrotate(sub(p, camera.position), camera.rotation).z;
    focus = mark_m <= 0 ? no("The mark is behind the camera") : { ok: true, mark_m, focus_m: optics.focusDistance, error_m: mark_m - optics.focusDistance };
  }
  return { ...base, inFrame: p ? inFrustum(camera, optics, p) : null, eyeline, focus, wall: missing || !p ? no(missing ?? "") : wallEdge(scene, shot, camera, right, p) };
}

/** Follow the line from the camera through the mark to the wall's cylinder, and measure along the wall to its nearer end. */
function wallEdge(scene: Scene, shot: Shot, camera: SceneObject, right: Vec3, p: Vec3): WallEdge {
  if (!shot.continuity?.ledWallId) return no("No LED wall chosen");
  const found = shotWall(scene, shot);
  if (!found) return no("The LED wall is missing from the scene");
  const { wall, params } = found, yaw = { x: 0, y: wall.rotation.y, z: 0 };
  const o = unrotate(sub(camera.position, ledWallCentre(wall, params)), yaw), d = unrotate(sub(p, camera.position), yaw);
  const a = d.x * d.x + d.z * d.z, b = 2 * (o.x * d.x + o.z * d.z), c = o.x * o.x + o.z * o.z - params.radius ** 2;
  const disc = b * b - 4 * a * c;
  if (a < 1e-12 || disc < 0) return no("The wall is not behind the mark");
  // t = 1 is the mark itself, so the wall behind it is further on.
  const half = params.arc / 2;
  const hits = [(-b - Math.sqrt(disc)) / (2 * a), (-b + Math.sqrt(disc)) / (2 * a)].filter((t) => t >= 1).map((t) => {
    const hit = add(o, scale(d, t));
    return { y: hit.y, angle: deg(Math.atan2(hit.x, -hit.z)) };
  });
  const hit = hits.find((h) => Math.abs(h.angle) <= half) ?? hits.at(-1);
  if (!hit) return no("The wall is not behind the mark");
  if (hit.y > params.height) return no("The line over the mark passes above the wall");
  if (hit.y < 0) return no("The line through the mark passes below the wall");
  if (params.arc >= 360) return { ok: true, margin_m: null, side: null };
  const margin_m = ((half - Math.abs(hit.angle)) * Math.PI * params.radius) / 180;
  // The edge's side is the one the frame shows, which depends on where the camera stands.
  const end = Math.sign(hit.angle) || 1, step = Math.min(half, 1);
  const along = sub(ledWallPoint(wall, params, end * half, 0), ledWallPoint(wall, params, end * (half - step), 0));
  return { ok: true, margin_m, side: dot(along, right) < 0 ? "left" : "right" };
}

/** The shots that use an object as a mark, camera or wall: the only ones a move of it can change. */
export function shotsUsing(scene: Scene, objectId: string): Shot[] {
  return filmSettings(scene).shots.filter((s) => s.cameraId === objectId || s.continuity?.ledWallId === objectId || s.continuity?.marks.some((m) => m.objectId === objectId));
}

export interface FramePoint { u: number; v: number }
export interface FrameShape { id: string; name: string; kind: string; points: FramePoint[] }
const NEAR = 0.05;
/**
 * The scene's boxes as the shot frames them, furthest first. Points are frame coordinates: -1 to 1 is the frame,
 * v is up. This is an outline of the blockout, not a render: nothing is hidden, lit or textured.
 */
export function frameShapes(scene: Scene, camera: Pick<SceneObject, "position" | "rotation">, optics: CameraParams): FrameShape[] {
  const { gate } = cameraOptics(optics), ku = (2 * optics.focalLength) / gate.width, kv = (2 * optics.focalLength) / gate.height;
  const local = (p: Vec3) => unrotate(sub(p, camera.position), camera.rotation);
  const project = (p: Vec3): FramePoint => ({ u: (p.x / -p.z) * ku, v: (p.y / -p.z) * kv });
  const shapes: (FrameShape & { depth: number })[] = [];
  const put = (o: SceneObject, corners: Vec3[], edges: [number, number][]) => {
    const kept = corners.filter((c) => c.z <= -NEAR);
    // Where an edge crosses the lens plane, keep the crossing: a floor under the camera still reaches the frame.
    for (const [i, j] of edges) {
      const a = corners[i], b = corners[j];
      if (a.z <= -NEAR !== b.z <= -NEAR) kept.push(add(a, scale(sub(b, a), (-NEAR - a.z) / (b.z - a.z))));
    }
    const points = hull(kept.map(project));
    if (points.length > 2 && Math.min(...points.map((q) => q.u)) < 1 && Math.max(...points.map((q) => q.u)) > -1 && Math.min(...points.map((q) => q.v)) < 1 && Math.max(...points.map((q) => q.v)) > -1)
      shapes.push({ id: o.id, name: o.name, kind: o.kind, points, depth: -kept.reduce((sum, c) => sum + c.z, 0) / kept.length });
  };
  for (const o of scene.objects) {
    if (!o.visible || o.kind === "camera") continue;
    const params = o.kind === "led_wall" ? ledWallParamsSchema.safeParse(o.params) : null;
    if (params?.success) {
      const w = params.data, parts = Math.max(1, Math.ceil(w.arc / 10));
      for (let i = 0; i < parts; i++) {
        const t = [i, i + 1].map((n) => -w.arc / 2 + (n / parts) * w.arc);
        put(o, [[t[0], 0], [t[1], 0], [t[1], w.height], [t[0], w.height]].map(([angle, h]) => local(ledWallPoint(o, w, angle, h))), [[0, 1], [1, 2], [2, 3], [3, 0]]);
      }
      continue;
    }
    const s = o.size, corners = Array.from({ length: 8 }, (_, i) =>
      local(add(o.position, rotate({ x: (i & 1 ? 0.5 : -0.5) * s.width, y: (i & 2 ? 0.5 : -0.5) * s.height, z: (i & 4 ? 0.5 : -0.5) * s.depth }, o.rotation))));
    put(o, corners, BOX_EDGES);
  }
  return shapes.sort((a, b) => b.depth - a.depth).map(({ depth: _, ...shape }) => shape);
}
const BOX_EDGES: [number, number][] = Array.from({ length: 8 }, (_, i) => [1, 2, 4].filter((bit) => !(i & bit)).map((bit): [number, number] => [i, i | bit])).flat();
/** Convex hull, counter-clockwise. */
function hull(points: FramePoint[]): FramePoint[] {
  const sorted = [...points].sort((a, b) => a.u - b.u || a.v - b.v);
  const cross = (o: FramePoint, a: FramePoint, b: FramePoint) => (a.u - o.u) * (b.v - o.v) - (a.v - o.v) * (b.u - o.u);
  const half = (list: FramePoint[]) => {
    const out: FramePoint[] = [];
    for (const p of list) {
      while (out.length > 1 && cross(out[out.length - 2], out[out.length - 1], p) <= 0) out.pop();
      out.push(p);
    }
    return out.slice(0, -1);
  };
  return sorted.length < 3 ? sorted : [...half(sorted), ...half(sorted.reverse())];
}
