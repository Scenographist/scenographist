/**
 * X1 (#384): read-only VR navigation over a frozen take.
 *
 * Reads the take's scene (or, until A1 #374 and G2 #379 land, a local double of
 * their transforms) without writing to it. It reuses the desktop review
 * viewpoints and the route stops, and maps them into an XR reference space.
 * Teleport is limited to walkable floor, and snap turn rotates about the
 * viewer.
 */
import type { Scene } from "../scene";
import { experienceOf } from "../lens/experience/saved";
import { insideZone } from "../playback/targets";
import { axes, horizontal, rotateY, sub, toLocal, toWorld, vec, wrapAngle, yawOf, type Rig, type Vec3 } from "./space";

export interface XrViewpoint { id: string; name: string; position: Vec3; target: Vec3 }
export interface XrStop { id: string; routeId: string; number: number; zoneId: string; position: Vec3; yaw: number; /** "Stop 2 · Room B", as on the desktop review. */ label: string }
export interface Footprint { id: string; minX: number; maxX: number; minZ: number; maxZ: number }
export interface Walkable { id: string; outline: { x: number; z: number }[] }

/** The frozen world as VR sees it: one take, read-only, in metres. */
export interface XrWorld {
  readonly takeId: string;
  /** "double" until #374/#379 supply transforms; then "manifest". */
  readonly source: "double" | "manifest";
  readonly floorY: number;
  readonly viewpoints: readonly XrViewpoint[];
  readonly stops: readonly XrStop[];
  readonly walkable: readonly Walkable[];
  readonly blocked: readonly Footprint[];
  readonly zones: readonly Walkable[];
}

const centroid = (outline: { x: number; z: number }[]) => {
  const n = outline.length || 1;
  return { x: outline.reduce((s, p) => s + p.x, 0) / n, z: outline.reduce((s, p) => s + p.z, 0) / n };
};

/**
 * Build the VR view of a frozen take from its scene snapshot and its saved
 * review viewpoints. Walkable floor is the take's experience zones; objects
 * standing on the floor block teleport.
 */
export function xrWorldFromSnapshot(takeId: string, scene: Scene, viewpoints: readonly XrViewpoint[] = []): XrWorld {
  let plan = null;
  try { plan = experienceOf(scene); } catch { plan = null; }
  const zones: Walkable[] = (plan?.zones ?? []).map((z) => ({ id: z.id, outline: z.outline.map((p) => ({ x: p.x, z: p.z })) }));
  const byZone = new Map(zones.map((z) => [z.id, z]));
  const stops: XrStop[] = (plan?.routes ?? []).flatMap((route) => (route.stopIds ?? []).flatMap((id, i) => {
    const zone = byZone.get(route.zoneIds?.[i] ?? "");
    if (!zone) return [];
    const c = centroid(zone.outline);
    // Face along the route: toward the next stop, else away from the previous one.
    const next = byZone.get(route.zoneIds?.[i + 1] ?? ""), prev = byZone.get(route.zoneIds?.[i - 1] ?? "");
    const toward = next ? centroid(next.outline) : prev ? { x: 2 * c.x - centroid(prev.outline).x, z: 2 * c.z - centroid(prev.outline).z } : { x: c.x, z: c.z - 1 };
    const zoneName = plan?.zones.find((z) => z.id === zone.id)?.name ?? zone.id;
    return [{ id, routeId: route.id, number: i + 1, zoneId: zone.id, position: vec(c.x, 0, c.z), yaw: yawOf(vec(toward.x - c.x, 0, toward.z - c.z)), label: `Stop ${i + 1} · ${zoneName}` }];
  }));
  const blocked: Footprint[] = (scene.objects ?? []).filter((o) => o.visible !== false && o.position.y - o.size.height / 2 <= 0.05)
    .map((o) => ({ id: o.id, minX: o.position.x - o.size.width / 2, maxX: o.position.x + o.size.width / 2, minZ: o.position.z - o.size.depth / 2, maxZ: o.position.z + o.size.depth / 2 }));
  return deepFreeze({ takeId, source: "double" as const, floorY: 0, viewpoints: viewpoints.map((v) => ({ ...v })), stops, walkable: zones, blocked, zones });
}

function deepFreeze<T>(v: T): T {
  if (v && typeof v === "object" && !Object.isFrozen(v)) { Object.freeze(v); for (const x of Object.values(v)) deepFreeze(x); }
  return v;
}

/** How the session holds the viewer: seated uses a fixed eye height; standing uses the tracked floor. */
export type Posture = "seated" | "standing";
export const SEATED_EYE_HEIGHT_M = 1.2;
export type Space = "local-floor" | "local" | "viewer";
/** Reference spaces to request, best first. */
export function referenceSpacePreference(posture: Posture): Space[] {
  return posture === "standing" ? ["local-floor", "local"] : ["local", "local-floor"];
}
/**
 * Whether the floor height in this space was tracked or estimated. With an estimated floor, distances
 * shown in VR are not measurements until AR calibration (#385) confirms them.
 */
export function floorKind(posture: Posture, space: Space): "tracked" | "estimated" | "seated" {
  if (posture === "seated") return "seated";
  return space === "local-floor" ? "tracked" : "estimated";
}

/**
 * The rig that puts the reference-space origin at a world spot facing `yaw`.
 * Standing in local-floor: the origin is on the floor. Seated, or with only "local": the origin is
 * at the head, so lift it to the seated eye height (or the standing default) above the floor.
 */
export function rigAt(world: XrWorld, spot: { position: Vec3; yaw: number }, posture: Posture, space: Space, standingEye = 1.6): Rig {
  const lift = space === "local-floor" ? 0 : posture === "seated" ? SEATED_EYE_HEIGHT_M : standingEye;
  return { position: vec(spot.position.x, world.floorY + lift, spot.position.z), yaw: wrapAngle(spot.yaw) };
}
/** Place the viewer at a desktop review viewpoint: same spot on the floor, facing its target. */
export function spotForViewpoint(v: XrViewpoint) {
  return { position: vec(v.position.x, 0, v.position.z), yaw: yawOf(sub(v.target, v.position)) };
}

/** Whether a floor point is a valid teleport destination, and why not. */
export function teleportProblem(world: XrWorld, p: { x: number; z: number }): string | null {
  if (![p.x, p.z].every(Number.isFinite)) return "No floor there";
  if (!world.walkable.some((w) => insideZone(w, p))) return "Not a walkable area of this take";
  const hit = world.blocked.find((b) => p.x >= b.minX && p.x <= b.maxX && p.z >= b.minZ && p.z <= b.maxZ);
  return hit ? `Blocked by ${hit.id}` : null;
}

/**
 * Move the rig so the viewer's feet land on `dest`, keeping heading and the
 * viewer's offset in the play area. Refused destinations leave the rig as it was.
 */
export function teleport(world: XrWorld, rig: Rig, head: Vec3, dest: { x: number; z: number }): { ok: true; rig: Rig } | { ok: false; error: string; rig: Rig } {
  const problem = teleportProblem(world, dest);
  if (problem) return { ok: false, error: problem, rig };
  const headWorld = toWorld(rig, head);
  return { ok: true, rig: { yaw: rig.yaw, position: vec(rig.position.x + dest.x - headWorld.x, rig.position.y, rig.position.z + dest.z - headWorld.z) } };
}

/** Turn by `step` radians about the viewer's current world position, not the play-area origin. */
export function snapTurn(rig: Rig, head: Vec3, step: number): Rig {
  const pivot = toWorld(rig, head);
  const offset = sub(rig.position, pivot);
  const turned = rotateY(offset, step);
  return { yaw: wrapAngle(rig.yaw + step), position: vec(pivot.x + turned.x, rig.position.y, pivot.z + turned.z) };
}

/** Where the viewer is and which way they face, in world space. */
export function viewerInWorld(rig: Rig, head: Vec3, headYaw: number) {
  const position = toWorld(rig, head);
  const yaw = wrapAngle(rig.yaw + headYaw);
  return { position, yaw, axes: axes(yaw) };
}

/** Zones whose floor contains the viewer's feet: the presence input T1 consumes. */
export function presence(world: Pick<XrWorld, "zones">, worldPos: Vec3): string[] {
  return world.zones.filter((z) => insideZone(z, worldPos)).map((z) => z.id).sort();
}

/** A world landmark seen in the reference space (for checking that navigation keeps distances). */
export const landmarkInSpace = (rig: Rig, p: Vec3) => toLocal(rig, p);
/** Floor distance from the viewer, for the "same distances as desktop" check. */
export const floorDistance = horizontal;

/** Where a ray meets the floor, or null when it points level or up. */
export function floorHit(world: XrWorld, origin: Vec3, dir: Vec3): { x: number; z: number } | null {
  if (dir.y >= -1e-9) return null;
  const t = (world.floorY - origin.y) / dir.y;
  return t > 0 ? { x: origin.x + dir.x * t, z: origin.z + dir.z * t } : null;
}

/**
 * The review stop a controller ray points at: where the ray meets the floor,
 * the nearest stop within `radius` metres. A ray that points level or up
 * selects nothing.
 */
export function pickStop(world: XrWorld, origin: Vec3, dir: Vec3, radius = 0.75): XrStop | null {
  const hit = floorHit(world, origin, dir);
  if (!hit) return null;
  let best: XrStop | null = null, bestD = radius;
  for (const s of world.stops) { const d = Math.hypot(s.position.x - hit.x, s.position.z - hit.z); if (d <= bestD) { best = s; bestD = d; } }
  return best;
}
