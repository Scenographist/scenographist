/**
 * The guided path for a second revision (#543): Resume, change, Compare,
 * Visit, Hand off. A is the take the open scene came from; B is the scene as
 * it is open, kept as a take or not yet. Pure: nothing here reads or writes.
 */
import { ASSUMED_SIZES_KEY } from "@shared/assumed-sizes";
import type { Scene, SceneObject } from "@shared/scene";
import { EXPERIENCE_KEY, experienceOf } from "@shared/lens/experience/saved";
import { openingType } from "@shared/lens/geometry";
import { PLAYBACK_SETTINGS_KEY } from "@shared/playback/score";
import { takesSettings, workingSceneDiffers, type Take } from "@shared/takes";

export const PATH_STEPS = ["resume", "change", "compare", "visit", "handoff"] as const;
export type PathStep = (typeof PATH_STEPS)[number];
type Content = Pick<Scene, "objects" | "settings" | "bounds">;
/** Who accepted a size changes nothing a visitor sees, so it is no other version of the scene. */
const seen = (scene: Content): Content => { const { [ASSUMED_SIZES_KEY]: _marks, ...settings } = scene.settings; return { objects: scene.objects, bounds: scene.bounds, settings }; };

const experience = (scene: Pick<Scene, "settings">) => { try { return experienceOf(scene as Scene); } catch { return null; } };
export const hasRoute = (scene: Pick<Scene, "settings">) => !!experience(scene)?.routes.some((r) => r.points.length > 1);

/** The take the open scene is worked from. Null when the list does not have it (yet): another one would be the wrong A. */
export function baseTake(scene: Pick<Scene, "settings" | "bounds">, takes: Take[]): Take | null {
  return takes.find((t) => t.id === takesSettings(scene).currentTakeId) ?? null;
}
/**
 * A and B. When the open scene is still what its take holds, that take is B
 * and A is the one before it; otherwise the take is A and B is not kept yet.
 */
export function versionsOf(scene: Content, takes: Take[], base: Take | null): { a: Take; b: Take | null } | null {
  if (!base?.snapshot) return null;
  if (workingSceneDiffers(seen(base.snapshot), seen(scene))) return { a: base, b: null };
  const before = takes.find((t) => t.id === base.parentTakeId) ?? takes.filter((t) => t.number < base.number).sort((a, b) => b.number - a.number)[0];
  return before ? { a: before, b: base } : null;
}

export type Change =
  | { kind: "resized" | "moved" | "turned" | "other"; id: string; name: string; before: SceneObject; after: SceneObject }
  | { kind: "added"; id: string; name: string; before: null; after: SceneObject }
  | { kind: "removed"; id: string; name: string; before: SceneObject; after: null };
const EPS = 1e-6;
const differs = <T extends object>(a: T, b: T) => (Object.keys(a) as (keyof T)[]).some((k) => Math.abs((a[k] as number) - (b[k] as number)) > EPS);
/** Every change, however small: unlike the Takes list, which leaves out what its one decimal cannot show. */
export function changesBetween(a: Pick<Scene, "objects">, b: Pick<Scene, "objects">): Change[] {
  const before = new Map(a.objects.map((o) => [o.id, o])), after = new Set(b.objects.map((o) => o.id));
  const plain = ({ size: _s, position: _p, rotation: _r, provenance: _v, ...rest }: SceneObject) => JSON.stringify(Object.entries(rest).sort(([x], [y]) => (x < y ? -1 : 1)));
  return [
    ...b.objects.flatMap((o): Change[] => {
      const was = before.get(o.id), same = { id: o.id, name: o.name };
      if (!was) return [{ kind: "added", ...same, before: null, after: o }];
      const kinds = [differs(was.size, o.size) && "resized", differs(was.position, o.position) && "moved", differs(was.rotation, o.rotation) && "turned", plain(was) !== plain(o) && "other"] as const;
      return kinds.flatMap((kind) => (kind ? [{ kind, ...same, before: was, after: o }] : []));
    }),
    ...a.objects.filter((o) => !after.has(o.id)).map((o): Change => ({ kind: "removed", id: o.id, name: o.name, before: o, after: null })),
  ];
}

/** What a wall holds once its own openings are out, in m³; null when that is not a plain sum. */
export function wallVolume(scene: Pick<Scene, "objects">, wallId: string): number | null {
  const wall = scene.objects.find((o) => o.id === wallId);
  if (!wall || wall.kind !== "wall" || wall.asset || wall.size.width < wall.size.depth) return null;
  const holes = scene.objects.filter((o) => o.kind === "opening" && o.parentId === wallId && o.visible);
  const turn = (wall.rotation.y * Math.PI) / 180, spans: { from: number; to: number; low: number; high: number }[] = [];
  let volume = wall.size.width * wall.size.height * wall.size.depth;
  for (const o of holes) {
    if (differs(o.rotation, wall.rotation) || wall.rotation.x || wall.rotation.z) return null;
    const across = (o.position.x - wall.position.x) * Math.sin(turn) + (o.position.z - wall.position.z) * Math.cos(turn);
    if (Math.abs(across) > wall.size.depth / 2 + EPS) return null;
    const along = (o.position.x - wall.position.x) * Math.cos(turn) - (o.position.z - wall.position.z) * Math.sin(turn);
    const at = { from: along - o.size.width / 2, to: along + o.size.width / 2, low: o.position.y - wall.position.y - o.size.height / 2, high: o.position.y - wall.position.y + o.size.height / 2 };
    const inside = at.from >= -wall.size.width / 2 - EPS && at.to <= wall.size.width / 2 + EPS && at.low >= -wall.size.height / 2 - EPS && at.high <= wall.size.height / 2 + EPS;
    if (!inside || spans.some((s) => s.from < at.to - EPS && s.to > at.from + EPS && s.low < at.high - EPS && s.high > at.low + EPS)) return null;
    spans.push(at);
    volume -= o.size.width * o.size.height * wall.size.depth;
  }
  return volume;
}

/** The one thing to open for the change step, and what to call that step. */
export function changedObject(changes: Change[]): Change | null {
  const present = changes.filter((c) => c.after);
  return present.find((c) => c.kind === "resized") ?? present[0] ?? null;
}
export function changeLabel(change: Change | null): string {
  if (change?.after?.kind !== "opening") return "Change";
  return openingType(change.after) === "door" ? "Door" : "Opening";
}

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
export function routeSummary(scene: Pick<Scene, "settings">) {
  const routes = experience(scene)?.routes ?? [], stops = new Set(routes.flatMap((r) => r.stopIds)).size;
  return `${routes.length} ${routes.length === 1 ? "route" : "routes"} · ${stops} ${stops === 1 ? "stop" : "stops"}`;
}
export const routeUnchanged = (a: Pick<Scene, "settings">, b: Pick<Scene, "settings">) => same(experience(a)?.routes ?? [], experience(b)?.routes ?? []);
export const visitUnchanged = (a: Pick<Scene, "settings">, b: Pick<Scene, "settings">) => same(a.settings[PLAYBACK_SETTINGS_KEY] ?? null, b.settings[PLAYBACK_SETTINGS_KEY] ?? null);

/** What else is not as it was, beside objects, the route and the cues. */
export function otherChanges(a: Content, b: Content) {
  const rest = (s: Content) => { const { takes: _t, [EXPERIENCE_KEY]: _e, [PLAYBACK_SETTINGS_KEY]: _p, ...settings } = seen(s).settings; return Object.entries(settings).filter(([, v]) => v != null).sort(([x], [y]) => (x < y ? -1 : 1)); };
  const plan = (s: Content) => { const e = experience(s); return e && { ...e, routes: null }; };
  return { size: differs(a.bounds, b.bounds), rooms: !same(plan(a), plan(b)), settings: !same(rest(a), rest(b)) };
}

/** What was gone through, for this content only: an edit makes a new B to compare, visit and hand off. */
export interface PathMemory { content: string; done: PathStep[]; last: PathStep }
export function contentKey(scene: Content): string {
  const { takes: _takes, ...settings } = seen(scene).settings;
  const text = JSON.stringify([scene.objects, scene.bounds, settings]);
  let h = 5381;
  for (let i = 0; i < text.length; i++) h = ((h * 33) ^ text.charCodeAt(i)) >>> 0;
  return `${text.length}-${h.toString(36)}`;
}
export const pathKey = (sceneId: string) => `scenographist.guided-path.${sceneId}`;
export function readPath(sceneId: string, content: string, storage: Pick<Storage, "getItem"> | undefined): PathMemory | null {
  try {
    const saved = JSON.parse(storage?.getItem(pathKey(sceneId)) ?? "null") as PathMemory | null;
    if (!saved || saved.content !== content || !PATH_STEPS.includes(saved.last) || !Array.isArray(saved.done)) return null;
    return { content, last: saved.last, done: PATH_STEPS.filter((s) => saved.done.includes(s)) };
  } catch { return null; }
}
export function writePath(sceneId: string, memory: PathMemory, storage: Pick<Storage, "setItem"> | undefined) {
  try { storage?.setItem(pathKey(sceneId), JSON.stringify(memory)); } catch { /* Private window: the path starts over next time. */ }
}
/** Where to go on: the first step after Resume that is not done. */
export const nextStep = (done: readonly PathStep[]): PathStep => PATH_STEPS.find((s) => s !== "resume" && !done.includes(s)) ?? "handoff";
