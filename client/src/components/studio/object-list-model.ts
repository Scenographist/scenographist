/**
 * #137: the scene kept operable without the canvas. Pure helpers for the
 * Guided object list, its Options (Measure to…, cue captions) and the outline
 * plan drawn while the 3D view is paused.
 */
import { experienceOf } from "@shared/lens/experience/saved";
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

export interface CueCaption {
  id: string;
  /** The cue's label, or "Cue n" when it has none. */
  label: string;
  /** Where the visitor is: "Stop 2 · Archive". */
  stop?: string;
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
    .map((cue, index) => {
      const targets = new Set(cue.changes.flatMap((change) => {
        const track = tracks.get(change.trackId);
        return track?.target.kind === "object" ? [track.target.id] : [];
      }));
      // The beat that names this cue, else the one of its stop when that names none.
      const beat = beats.find((b) => b.cueId === cue.id) ?? beats.find((b) => b.stopId === cue.stopId && !b.cueId);
      const stop = stops.get(cue.stopId ?? beat?.stopId ?? "");
      return {
        id: cue.id,
        ...(stop ? { stop: `Stop ${stop.number} · ${stop.zoneName}` } : {}),
        ...(beat?.intent.trim() ? { line: beat.intent.trim() } : {}),
        ...(beat?.viewpoint.trim() ? { viewpoint: beat.viewpoint.trim() } : {}),
        label: cue.label?.trim() || `Cue ${index + 1}`,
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
