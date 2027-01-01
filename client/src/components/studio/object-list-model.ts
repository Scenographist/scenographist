/**
 * #137: the scene kept operable without the canvas. Pure helpers for the
 * Guided object list, its Options (Measure to…, cue captions) and the outline
 * plan drawn while the 3D view is paused.
 */
import { polygonArea } from "@shared/lens/geometry";
import { pointLocation } from "@shared/lens/experience/planar";
import { experienceOf, type SavedExperiencePlan } from "@shared/lens/experience/saved";
import { reviewStops } from "@shared/review-stops";
import type { Scene, SceneObject } from "@shared/scene";
import { PLAYBACK_SETTINGS_KEY, readScore } from "@shared/playback/score";

/** Plan footprint of an object as an axis-aligned box (rotation about y included). */
export function footprint(object: Pick<SceneObject, "position" | "size" | "rotation">) {
  const angle = (object.rotation.y * Math.PI) / 180;
  const cos = Math.abs(Math.cos(angle)), sin = Math.abs(Math.sin(angle));
  const halfX = (object.size.width * cos + object.size.depth * sin) / 2;
  const halfZ = (object.size.width * sin + object.size.depth * cos) / 2;
  return { minX: object.position.x - halfX, maxX: object.position.x + halfX, minZ: object.position.z - halfZ, maxZ: object.position.z + halfZ };
}

/**
 * Clear gap in plan between two objects' footprints, in metres: the shortest
 * distance between their edges, 0 when they touch or overlap. A typed,
 * non-drag alternative to picking two points with the Measure tool.
 */
export function clearGap(a: Pick<SceneObject, "position" | "size" | "rotation">, b: Pick<SceneObject, "position" | "size" | "rotation">) {
  const p = footprint(a), q = footprint(b);
  const dx = Math.max(0, q.minX - p.maxX, p.minX - q.maxX);
  const dz = Math.max(0, q.minZ - p.maxZ, p.minZ - q.maxZ);
  return Math.round(Math.hypot(dx, dz) * 1000) / 1000;
}

/** A room's name wherever it is written. Rooms that carry their own number keep it, and the others are not given one beside it. */
export function roomName(plan: Pick<SavedExperiencePlan, "zones">, index: number) {
  const { name } = plan.zones[index];
  return plan.zones.some((zone) => /^room\s*\d/i.test(zone.name)) || /^room\b/i.test(name) ? name : `Room ${index + 1} · ${name}`;
}
/** "2", or "B2" for the second visitor route when there are several. */
export const stopNumber = (plan: Pick<SavedExperiencePlan, "routes">, route: number, index: number) =>
  `${plan.routes.length > 1 ? (route < 26 ? String.fromCharCode(65 + route) : `${route + 1}-`) : ""}${index + 1}`;

export interface RoomGroup {
  id: string;
  /** As it was named; empty for the rest. */
  name: string;
  /** "Room 2 · Archive"; "Not in a room" for the rest, which comes last. */
  label: string;
  /** "stop 2", "stops 2 and 4"; empty where no visitor route goes. */
  stops: string;
  objects: SceneObject[];
}
/**
 * The objects by room, rooms in the order they are visited (#137), or null
 * where the scene has no rooms with objects in them. An object is in the room
 * it stands in; one that stands in none, in the room it was saved with.
 */
export function objectsByRoom(scene: Pick<Scene, "settings">, objects: SceneObject[]): { groups: RoomGroup[]; routed: boolean } | null {
  let plan: SavedExperiencePlan | null = null;
  try { plan = experienceOf(scene); } catch { return null; }
  if (!plan?.zones.length) return null;
  const { zones, routes } = plan;
  const visited = Array.from(new Set(routes.flatMap((route) => route.zoneIds)));
  const order = [...visited, ...zones.map((zone) => zone.id).filter((id) => !visited.includes(id))];
  const area = new Map(zones.map((zone) => [zone.id, polygonArea(zone.outline)]));
  const inside = new Map<string, SceneObject[]>();
  for (const object of objects) {
    const at = { x: object.position.x, z: object.position.z };
    const hits = zones.filter((zone) => pointLocation(at, zone.outline) !== "outside");
    // On a shared wall, or in a room within a room: the one it was saved with, then the smallest.
    const zone = hits.find((z) => z.objectIds.includes(object.id)) ?? hits.sort((a, b) => area.get(a.id)! - area.get(b.id)! || order.indexOf(a.id) - order.indexOf(b.id))[0] ?? zones.find((z) => z.objectIds.includes(object.id));
    const room = inside.get(zone?.id ?? "");
    if (room) room.push(object); else inside.set(zone?.id ?? "", [object]);
  }
  const groups = order.filter((id) => inside.has(id)).map((id): RoomGroup => {
    const stops = routes.flatMap((route, r) => route.zoneIds.flatMap((zone, i) => (zone === id ? [stopNumber(plan!, r, i)] : [])));
    return { id, name: zones.find((zone) => zone.id === id)!.name, label: roomName(plan!, zones.findIndex((zone) => zone.id === id)), objects: inside.get(id)!,
      stops: stops.length > 1 ? `stops ${stops.slice(0, -1).join(", ")} and ${stops[stops.length - 1]}` : stops.length ? `stop ${stops[0]}` : "" };
  });
  if (!groups.length) return null;
  if (inside.has("")) groups.push({ id: "", name: "", label: "Not in a room", stops: "", objects: inside.get("")! });
  return { groups, routed: visited.length > 0 };
}
export const roomLine = (group: RoomGroup | undefined) => (group?.id ? [group.label, group.stops].filter(Boolean).join(" · ") : "");

export interface CueCaption {
  id: string;
  /** The cue's written name. Only the player knows its number: not every cue plays. */
  label?: string;
  /** Where the visitor is: "Stop 2 · Archive", and that stop's own id. */
  stop?: string;
  stopId?: string;
  /** What was written for that stop: what happens, and where the visitor stands or looks. */
  line?: string;
  viewpoint?: string;
  /** Scene objects this cue changes, in scene order. */
  objects: { id: string; name: string }[];
}

/**
 * The scene's stored cues in playback order, with the objects each one
 * changes and what the visitor route says about its stop. Studio plays no
 * sound, so these are read as captions only. A
 * scene with no score, or one this build cannot read, has no captions.
 */
export function cueCaptions(scene: Pick<Scene, "settings" | "objects">): CueCaption[] {
  const read = readScore(scene.settings[PLAYBACK_SETTINGS_KEY]);
  if (read.status !== "ok") return [];
  const { score } = read;
  const tracks = new Map(score.tracks.map((track) => [track.id, track]));
  const stops = new Map(reviewStops(scene).map((stop) => [stop.id, stop]));
  const beats = (() => {
    try { return experienceOf(scene)?.routes.flatMap((route) => route.beats ?? []) ?? []; } catch { return []; }
  })();
  const at = (cue: (typeof score.cues)[number]) => ("at" in cue.trigger ? cue.trigger.at : cue.trigger.after);
  return [...score.cues]
    .sort((a, b) => at(a) - at(b) || a.order - b.order || a.id.localeCompare(b.id))
    .map((cue) => {
      const targets = new Set(cue.changes.flatMap((change) => {
        const track = tracks.get(change.trackId);
        // A light or a camera is a scene object too; zones, stops and media are not.
        return track && ["object", "light", "camera"].includes(track.target.kind) ? [track.target.id] : [];
      }));
      // What was written for the stop the visitor is at, whichever of its cues this is.
      const beat = beats.find((b) => cue.stopId ? b.stopId === cue.stopId : b.cueId === cue.id);
      const stop = stops.get(cue.stopId ?? beat?.stopId ?? "");
      return {
        id: cue.id,
        ...(stop ? { stop: `Stop ${stop.number} · ${stop.zoneName}`, stopId: stop.id } : {}),
        ...(beat?.intent.trim() ? { line: beat.intent.trim() } : {}),
        ...(beat?.viewpoint.trim() ? { viewpoint: beat.viewpoint.trim() } : {}),
        ...(cue.label?.trim() ? { label: cue.label.trim() } : {}),
        objects: scene.objects.filter((object) => targets.has(object.id)).map((object) => ({ id: object.id, name: object.name })),
      };
    });
}

/** Plan extent for the outline plan: the scene bounds, widened to fit every footprint. */
export function outlineExtent(scene: Pick<Scene, "bounds" | "objects">) {
  let minX = -scene.bounds.width / 2, maxX = scene.bounds.width / 2, minZ = -scene.bounds.depth / 2, maxZ = scene.bounds.depth / 2;
  for (const object of scene.objects) {
    if (object.kind === "world" || !object.visible) continue;
    const box = footprint(object);
    minX = Math.min(minX, box.minX); maxX = Math.max(maxX, box.maxX);
    minZ = Math.min(minZ, box.minZ); maxZ = Math.max(maxZ, box.maxZ);
  }
  return { minX, minZ, width: Math.max(maxX - minX, 0.1), depth: Math.max(maxZ - minZ, 0.1) };
}
