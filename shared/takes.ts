/**
 * Takes (#10): named snapshots of a scene in a tree, and a pure diff between
 * two scene states. The one-line change is written in code, never by a model.
 */
import { z } from "zod";
import type { Scene, SceneObject } from "./scene";

const vec = z.tuple([
  z.number().finite(),
  z.number().finite(),
  z.number().finite(),
]);
/** scene.settings.takes: Current and Approved pointers and the contact-sheet camera. */
export const takesSettingsSchema = z
  .object({
    currentTakeId: z.string().max(100).nullable(),
    approvedTakeId: z.string().max(100).nullable(),
    camera: z.object({ position: vec, target: vec }).strict(),
  })
  .strict();
export type TakesSettings = z.infer<typeof takesSettingsSchema>;

export function defaultTakeCamera(bounds: Scene["bounds"]): TakesSettings["camera"] {
  return {
    position: [bounds.width * 0.9, bounds.height * 1.1, bounds.depth * 1.1],
    target: [0, bounds.height / 4, 0],
  };
}
export function takesSettings(scene: Pick<Scene, "settings" | "bounds">): TakesSettings {
  const parsed = takesSettingsSchema.safeParse(scene.settings.takes);
  return parsed.success
    ? parsed.data
    : { currentTakeId: null, approvedTakeId: null, camera: defaultTakeCamera(scene.bounds) };
}

/** What reviewers said about one take (#1092). It never sets the owner's Approved take. */
export interface TakeReview {
  latestDecision: { decision: "approved" | "changes_requested"; reviewerName: string; createdAt: string } | null;
  /** Threads not yet resolved: on this take's review links, and the owner's own. */
  openComments: number;
}
export interface Take {
  id: string;
  sceneId: string;
  parentTakeId: string | null;
  number: number;
  name: string;
  summary: string;
  sceneRevision: number;
  thumbnailKey: string | null;
  thumbnailUrl: string | null;
  author: string;
  createdAt: string;
  current: boolean;
  approved: boolean;
  /** Absent when nobody has commented or decided. */
  review?: TakeReview;
  /** Only on GET /api/takes/:id. */
  snapshot?: Scene;
}

export type TakeDifferenceKind = "moved" | "resized" | "swapped" | "added" | "removed";
export interface TakeDifference {
  kind: TakeDifferenceKind;
  objectId: string;
  name: string;
  /** Server-derived provenance of the object in the later state (or the earlier, for removed). */
  provenance: SceneObject["provenance"];
  /** Position change in metres (moved). */
  delta?: { x: number; y: number; z: number };
  distance?: number;
  /** Rotation change in degrees (moved), when the object turned. */
  rotation?: { x: number; y: number; z: number };
  /** Size before and after in metres (resized). */
  before?: { width: number; depth: number; height: number };
  after?: { width: number; depth: number; height: number };
  /** Asset references before and after (swapped). */
  assetBefore?: string | null;
  assetAfter?: string | null;
}

/** Changes below half the displayed precision (0.1 m, 0.1°) are not listed. */
export const LENGTH_TOLERANCE = 0.05;
export const ANGLE_TOLERANCE = 0.05;

export function diffScenes(
  a: Pick<Scene, "objects">,
  b: Pick<Scene, "objects">,
): TakeDifference[] {
  const before = new Map(a.objects.map((o) => [o.id, o]));
  const after = new Map(b.objects.map((o) => [o.id, o]));
  const out: TakeDifference[] = [];
  for (const o of b.objects) {
    const old = before.get(o.id);
    if (!old) {
      out.push({ kind: "added", objectId: o.id, name: o.name, provenance: o.provenance });
      continue;
    }
    const delta = {
      x: o.position.x - old.position.x,
      y: o.position.y - old.position.y,
      z: o.position.z - old.position.z,
    };
    const turn = {
      x: o.rotation.x - old.rotation.x,
      y: o.rotation.y - old.rotation.y,
      z: o.rotation.z - old.rotation.z,
    };
    const distance = Math.hypot(delta.x, delta.y, delta.z);
    const turned = Object.values(turn).some((v) => Math.abs(v) >= ANGLE_TOLERANCE);
    if (distance >= LENGTH_TOLERANCE || turned)
      out.push({
        kind: "moved",
        objectId: o.id,
        name: o.name,
        provenance: o.provenance,
        delta,
        distance,
        ...(turned ? { rotation: turn } : {}),
      });
    if (
      (["width", "depth", "height"] as const).some(
        (k) => Math.abs(o.size[k] - old.size[k]) >= LENGTH_TOLERANCE,
      )
    )
      out.push({
        kind: "resized",
        objectId: o.id,
        name: o.name,
        provenance: o.provenance,
        before: old.size,
        after: o.size,
      });
    if (o.asset !== old.asset)
      out.push({
        kind: "swapped",
        objectId: o.id,
        name: o.name,
        provenance: o.provenance,
        assetBefore: old.asset,
        assetAfter: o.asset,
      });
  }
  for (const o of a.objects)
    if (!after.has(o.id))
      out.push({ kind: "removed", objectId: o.id, name: o.name, provenance: o.provenance });
  return out;
}

/** Equal as JSON, whatever order the keys were written in. */
function sameJson(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== "object" || typeof b !== "object" || !a || !b || Array.isArray(a) !== Array.isArray(b)) return false;
  const x = a as Record<string, unknown>, y = b as Record<string, unknown>;
  const keys = (o: Record<string, unknown>) => Object.keys(o).filter((k) => o[k] !== undefined);
  const left = keys(x);
  return left.length === keys(y).length && left.every((k) => sameJson(x[k], y[k]));
}

/**
 * Does the working scene hold anything a restore of this snapshot would change
 * (#846)? Exact, unlike diffScenes, which leaves out changes too small to list
 * and changes to parameters, materials and settings. Take pointers, object
 * order and provenance are left out: a restore does not write them.
 */
export function workingSceneDiffers(
  snapshot: Pick<Scene, "objects" | "bounds" | "settings">,
  scene: Pick<Scene, "objects" | "bounds" | "settings">,
): boolean {
  const content = ({ objects, bounds, settings }: typeof scene) => ({
    objects: Object.fromEntries(objects.map(({ provenance: _p, ...o }) => [o.id, o])),
    bounds,
    settings: { ...settings, takes: undefined },
  });
  return !sameJson(content(snapshot), content(scene));
}

const m = (v: number) => `${Math.abs(v).toFixed(1)} m`;
const lower = (name: string) => name.charAt(0).toLowerCase() + name.slice(1);

export function describeDifference(d: TakeDifference): string {
  const name = lower(d.name);
  switch (d.kind) {
    case "moved": {
      const { x, y, z } = d.delta!;
      const vertical = Math.abs(y) >= LENGTH_TOLERANCE && Math.hypot(x, z) < LENGTH_TOLERANCE;
      if (vertical) return `${y < 0 ? "lowered" : "raised"} ${name} ${m(y)}`;
      if (d.distance! < LENGTH_TOLERANCE && d.rotation)
        return `rotated ${name} ${Math.abs(d.rotation.y || d.rotation.x || d.rotation.z).toFixed(1)}°`;
      return `moved ${name} ${m(d.distance!)}`;
    }
    case "resized":
      return `resized ${name} to ${d.after!.width.toFixed(1)} × ${d.after!.depth.toFixed(1)} × ${m(d.after!.height)}`;
    case "swapped":
      return `swapped ${name}`;
    case "added":
      return `added ${name}`;
    case "removed":
      return `removed ${name}`;
  }
}

/** One line: the first two changes, then a count. */
export function summarise(differences: TakeDifference[]): string {
  if (!differences.length) return "no changes";
  const lines = differences.slice(0, 2).map(describeDifference);
  const more = differences.length - lines.length;
  return more > 0 ? `${lines.join(", ")} and ${more} more` : lines.join(", ");
}

/** Size and object-count check against the scene-graph limits (#3). */
export function takeLimitViolation(
  scene: Pick<Scene, "objects">,
  limits: { bytes: number; objects: number },
): string | null {
  const bytes = new TextEncoder().encode(JSON.stringify(scene)).length;
  if (bytes > limits.bytes)
    return `Snapshot is ${bytes.toLocaleString("en")} bytes; a take holds at most ${limits.bytes.toLocaleString("en")} bytes`;
  if (scene.objects.length > limits.objects)
    return `Snapshot has ${scene.objects.length} objects; a take holds at most ${limits.objects}`;
  return null;
}
