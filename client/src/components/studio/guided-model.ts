/**
 * Guided Studio (#5): presentation state over the same editor. Choosing a
 * workspace never creates or replaces a scene, object, selection, take, camera
 * or history; it only changes which controls are on screen.
 */
import type { Scene, SceneObject } from "@shared/scene";

export type StudioWorkspace = "guided" | "advanced";

/** Browser-local; written only when the person chooses a workspace. */
export const STUDIO_WORKSPACE_KEY = "scenographist.studio-workspace";

/** New users start in Guided. A stored choice, Guided or Advanced, always wins
 * and is never rewritten by Studio itself. */
export function readStudioWorkspace(storage: Pick<Storage, "getItem"> | undefined = safeStorage()): StudioWorkspace {
  try {
    const value = storage?.getItem(STUDIO_WORKSPACE_KEY);
    return value === "advanced" || value === "guided" ? value : "guided";
  } catch {
    return "guided";
  }
}

export function storeStudioWorkspace(value: StudioWorkspace, storage: Pick<Storage, "setItem"> | undefined = safeStorage()) {
  try {
    storage?.setItem(STUDIO_WORKSPACE_KEY, value);
  } catch {
    // Private windows and blocked storage keep the choice for this visit only.
  }
}

function safeStorage(): Storage | undefined {
  try {
    return typeof window === "undefined" ? undefined : window.localStorage;
  } catch {
    return undefined;
  }
}

export type GuidedNextAction =
  | { id: "place"; label: string; reason: string }
  | { id: "walk"; label: string; reason: string }
  | { id: "export"; label: string; reason: string };

/** One contextual next action for the Guided selection bar. */
export function guidedNextAction(scene: Pick<Scene, "discipline" | "objects">): GuidedNextAction {
  if (!scene.objects.some(editable))
    return { id: "place", label: "Place a platform", reason: "Adds a 0-credit grey platform at the centre and selects it." };
  if (scene.discipline === "game")
    return { id: "walk", label: "Walk the scene", reason: "Opens Advanced Blockout with the game walk; Esc stops walking." };
  return { id: "export", label: "Export handoff", reason: "Opens the export dialog; nothing is generated or charged." };
}

/** Objects a newcomer can pick by name: no parts of a split model, no worlds. */
export function editable(object: SceneObject) {
  return object.kind !== "part" && object.kind !== "world";
}

/** Nudge in plan: left/right along x, back/forward along z. Shift is 1.0 m. */
export function nudge(object: Pick<SceneObject, "position">, direction: "left" | "right" | "back" | "forward", large = false) {
  const step = large ? 1 : 0.1;
  const round = (value: number) => Math.round(value * 1000) / 1000;
  const { x, y, z } = object.position;
  if (direction === "left") return { x: round(x - step), y, z };
  if (direction === "right") return { x: round(x + step), y, z };
  if (direction === "back") return { x, y, z: round(z - step) };
  return { x, y, z: round(z + step) };
}

/** Everything that left the default view, listed once with where it went. */
export const deferredControls: { name: string; where: "Advanced" | "At Render" | "At Dress" }[] = [
  { name: "Second view and outliner", where: "Advanced" },
  { name: "Object groups, including empty ones", where: "Advanced" },
  { name: "Modes and transform tools", where: "Advanced" },
  { name: "Performance, fps and tris", where: "Advanced" },
  { name: "Scene JSON, console and history", where: "Advanced" },
  { name: "Display units and build sheet", where: "Advanced" },
  { name: "Image options", where: "At Render" },
  { name: "Dressing, uses credits", where: "At Dress" },
];
