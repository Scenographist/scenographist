/**
 * Loudspeaker pattern, aim and floor map (#1148). Straight lines and nominal
 * angles only: no level, frequency, reflection or room. Not acoustic prediction.
 */
import { add, deg, length, rad, rotate, sub, unrotate, type Vec3 } from "../lens/geometry";
import type { Scene, SceneObject, SceneOp } from "../scene";
import { SOUND_KEY, placeEmitters, soundLayoutOf, soundLayoutSchema, type PointEmitter } from "../sound/layout";
import { frontPoint } from "./geometry";
import { FLOOR, blockerFrom, solidsOf } from "./projection";
import { paramsOf, type LoudspeakerParams } from "./schema";

type Angles = Pick<LoudspeakerParams, "horizontalAngle" | "verticalAngle">;
/** Direction in the speaker's own frame: `across` turns about its up axis, `up` lifts from that plane. Degrees. */
export function patternDirection(across: number, up: number): Vec3 {
  const a = rad(across), e = rad(up);
  return { x: Math.sin(a) * Math.cos(e), y: Math.sin(e), z: Math.cos(a) * Math.cos(e) };
}
const EDGE = 1e-9;
/** Whether a local direction lies within the nominal pattern, edge included. */
export function inPattern(v: Vec3, p: Angles): boolean {
  if (p.horizontalAngle === null || p.verticalAngle === null || length(v) < 1e-9) return false;
  return Math.abs(deg(Math.atan2(v.x, v.z))) <= p.horizontalAngle / 2 + EDGE && Math.abs(deg(Math.atan2(v.y, Math.hypot(v.x, v.z)))) <= p.verticalAngle / 2 + EDGE;
}
/** The rotation that points the front at a place, level across. Null when it is the object's own centre. */
export function aimAt(o: Pick<SceneObject, "position">, target: Vec3): Vec3 | null {
  const d = sub(target, o.position), flat = Math.hypot(d.x, d.z);
  if (length(d) < 1e-6) return null;
  return { x: -deg(Math.atan2(d.y, flat)), y: flat < 1e-9 ? 0 : deg(Math.atan2(d.x, d.z)), z: 0 };
}

/** One square of floor. `clear` speakers reach it in a straight line; `blocked` ones point at it with something between. */
export interface FloorCell { x: number; z: number; clear: number; blocked: number }
export interface FloorMap { cell: { width: number; depth: number }; cells: FloorCell[]; speakers: number; /** Shares of the scene's floor. */ reached: number; twice: number; shaded: number }
const kept = new WeakMap<Pick<Scene, "objects" | "bounds">, FloorMap>(), CELL = 0.5, MOST = 80;
export function floorMap(scene: Pick<Scene, "objects" | "bounds">): FloorMap {
  const saved = kept.get(scene);
  if (saved) return saved;
  const { width, depth } = scene.bounds, nx = Math.max(1, Math.min(MOST, Math.ceil(width / CELL))), nz = Math.max(1, Math.min(MOST, Math.ceil(depth / CELL)));
  const cell = { width: width / nx, depth: depth / nz };
  const speakers = scene.objects.flatMap((o) => { const p = paramsOf(o, "loudspeaker"); return p && o.visible && p.horizontalAngle !== null && p.verticalAngle !== null ? [{ o, p }] : []; });
  const solids = speakers.length ? solidsOf(scene) : [];
  const from = speakers.map(({ o, p }) => { const mouth = frontPoint(o); return { o, p, mouth, blocked: blockerFrom(mouth, solids, [o.id, FLOOR]) }; });
  const cells: FloorCell[] = [];
  let reached = 0, twice = 0, shaded = 0;
  for (let j = 0; j < nz; j++) for (let i = 0; i < nx; i++) {
    const at = { x: -width / 2 + (i + 0.5) * cell.width, y: 0, z: -depth / 2 + (j + 0.5) * cell.depth };
    let clear = 0, blocked = 0;
    for (const { o, p, mouth, blocked: stops } of from) {
      const to = sub(at, mouth);
      if (mouth.y <= 0 || !inPattern(unrotate(to, o.rotation), p)) continue;
      if (stops(to)) blocked++; else clear++;
    }
    if (clear) reached++;
    if (clear > 1) twice++;
    if (!clear && blocked) shaded++;
    if (clear || blocked) cells.push({ x: at.x, z: at.z, clear, blocked });
  }
  const all = nx * nz, map = { cell, cells, speakers: speakers.length, reached: reached / all, twice: twice / all, shaded: shaded / all };
  kept.set(scene, map);
  return map;
}

/** Point sources of the scene's sound, for linking. */
export function pointSources(scene: Pick<Scene, "settings">): PointEmitter[] {
  const s = soundLayoutOf(scene);
  return s.state === "present" ? s.layout.emitters.filter((e): e is PointEmitter => e.kind === "point") : [];
}
/** Make a source play from a speaker's front, or, with null, leave it fixed where it is now. */
export function linkSourceOp(scene: Pick<Scene, "settings" | "objects">, emitterId: string, speaker: SceneObject | null): SceneOp {
  const s = soundLayoutOf(scene);
  if (s.state !== "present") throw new Error("This scene has no sound layout");
  const placed = placeEmitters(s.layout, scene.objects).find((p) => p.emitterId === emitterId);
  const emitters = s.layout.emitters.map((e) => {
    if (e.id !== emitterId || e.kind !== "point") return e;
    if (speaker) return { ...e, anchorObjectId: speaker.id, position: { x: 0, y: 0, z: speaker.size.depth / 2 } };
    if (placed?.state !== "placed") throw new Error("This source has no place to stay at");
    return { ...e, anchorObjectId: null, position: placed.position };
  });
  return { type: "set scene setting", key: SOUND_KEY, value: soundLayoutSchema.parse({ ...s.layout, emitters }) };
}
/** World outline of the pattern at a distance, for drawing. */
export const patternPoint = (o: Pick<SceneObject, "position" | "rotation" | "size">, across: number, up: number, distance: number) => {
  const d = rotate(patternDirection(across, up), o.rotation);
  return add(frontPoint(o), { x: d.x * distance, y: d.y * distance, z: d.z * distance });
};
