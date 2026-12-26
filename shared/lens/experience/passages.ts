/** Doorways a visitor can walk through: the part of a wall its door openings
 * leave standing. Plan geometry only, not an accessibility or egress check. */
import type { SceneObject } from "../../scene";
import { boxOf, openingType, rotate, type Vec2 } from "../geometry";
import { objectFootprint } from "./geometry";
import { PLAN_EPSILON_M } from "./planar";

/** How far a door's foot may sit above its wall's, and its head below, in metres. */
const FIT = 0.001;

/** A wall's own plan frame: distances along its length and across its thickness. */
export function wallFrame(wall: SceneObject) {
  const longX = wall.size.width >= wall.size.depth;
  const length = longX ? wall.size.width : wall.size.depth;
  const thickness = longX ? wall.size.depth : wall.size.width;
  const forward = rotate({ x: Number(longX), y: 0, z: Number(!longX) }, { x: 0, y: wall.rotation.y, z: 0 });
  const point = (along: number, across = 0) => ({
    x: wall.position.x + forward.x * along - forward.z * across,
    z: wall.position.z + forward.z * along + forward.x * across,
  });
  const local = (p: Vec2) => {
    const x = p.x - wall.position.x, z = p.z - wall.position.z;
    return { along: forward.x * x + forward.z * z, across: -forward.z * x + forward.x * z };
  };
  const strip = (start: number, end: number) => [
    point(start, -thickness / 2), point(end, -thickness / 2),
    point(end, thickness / 2), point(start, thickness / 2),
  ];
  return { length, thickness, point, local, strip };
}

export const horizontal = (o: SceneObject) => Math.abs(o.rotation.x) <= PLAN_EPSILON_M && Math.abs(o.rotation.z) <= PLAN_EPSILON_M;

/** The lowest opening counted as a way through, in metres. A vent or a hatch is not one; this is no code or egress figure. */
export const MIN_PASSAGE_HEIGHT_M = 2;

/** Where a door cuts its wall from face to face at floor level, as distances along the wall, or null when it does not. */
function doorSpan(door: SceneObject, wall: SceneObject, w: ReturnType<typeof wallFrame>): [number, number] | null {
  if (!horizontal(door) || door.provenance !== "exact") return null;
  const d = boxOf(door), host = boxOf(wall);
  if (Math.abs(d.min.y - host.min.y) > FIT || d.max.y > host.max.y + FIT) return null;
  if (d.max.y - d.min.y < MIN_PASSAGE_HEIGHT_M - FIT) return null;
  const longX = door.size.width >= door.size.depth;
  const axis = rotate({ x: Number(longX), y: 0, z: Number(!longX) }, { x: 0, y: door.rotation.y, z: 0 });
  const { along, across } = w.local(door.position);
  const turned = w.local({ x: door.position.x + axis.x, z: door.position.z + axis.z }).across - across;
  if (Math.abs(turned) > PLAN_EPSILON_M || Math.abs(across) > PLAN_EPSILON_M) return null;
  if (Math.min(door.size.width, door.size.depth) + PLAN_EPSILON_M < w.thickness) return null;
  const half = Math.max(door.size.width, door.size.depth) / 2;
  // Past the wall's end it is not an opening in this wall, as the openings schedule says too.
  return Math.abs(along) + half > w.length / 2 + FIT ? null : [along - half, along + half];
}

/**
 * The plan outlines of an object that stand in a visitor's way. One outline for
 * most objects; a wall with authored doors gives the pieces either side of
 * them. A window, or an opening that is raised, skewed, off the wall's centre
 * line, thinner than it, past its end, under 2 m high or not exact, leaves the
 * wall whole. `doors` are the visible openings whose parent it is.
 */
export function standingOutlines(object: SceneObject, doors: SceneObject[]): Vec2[][] {
  const whole = [objectFootprint(object).outline];
  if (object.kind !== "wall" || !doors.length || object.provenance !== "exact" || !horizontal(object)) return whole;
  const w = wallFrame(object);
  const spans = doors.filter(door => openingType(door) === "door").flatMap(door => {
    const span = doorSpan(door, object, w);
    return span ? [span] : [];
  }).sort((a, b) => a[0] - b[0]);
  if (!spans.length) return whole;
  const pieces: Vec2[][] = [];
  let from = -w.length / 2;
  for (const [start, end] of spans) {
    if (start - from > PLAN_EPSILON_M) pieces.push(w.strip(from, start));
    from = Math.max(from, end);
  }
  if (w.length / 2 - from > PLAN_EPSILON_M) pieces.push(w.strip(from, w.length / 2));
  return pieces;
}

/** Visible openings by the object they sit in. */
export function openingsByHost(visible: SceneObject[]) {
  const hosted = new Map<string, SceneObject[]>();
  for (const o of visible) if (o.kind === "opening" && o.parentId) hosted.set(o.parentId, [...hosted.get(o.parentId) ?? [], o]);
  return hosted;
}
