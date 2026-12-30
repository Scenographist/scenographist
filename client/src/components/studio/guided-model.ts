/**
 * Guided Studio (#5): presentation state over the same editor. Choosing a
 * workspace never creates or replaces a scene, object, selection, take, camera
 * or history; it only changes which controls are on screen.
 */
import type { Scene, SceneObject } from "@shared/scene";

export type StudioWorkspace = "guided" | "advanced";
/** What the two are called on the screen; what is stored and what links say stays as it was. */
export const WORKSPACE_NAMES: Record<StudioWorkspace, string> = { guided: "Simple", advanced: "Full workspace" };

/** Browser-local; written only when the person chooses a workspace. */
export const STUDIO_WORKSPACE_KEY = "scenographist.studio-workspace";

/** Guided became Studio's default for accounts created from this day (#5). Older ones had only Advanced. */
export const GUIDED_DEFAULT_SINCE = Date.UTC(2026, 11, 19);

/** Query parameter that opens one visit in a named workspace:
 * `/studio/<id>?workspace=advanced`. Links and measurement fixtures use it to
 * say which Studio they mean (the device packet measures Advanced). */
export const STUDIO_WORKSPACE_PARAM = "workspace";

/** The workspace a link asks for, or null when it asks for none (or an unknown one). */
export function requestedStudioWorkspace(search: string | URLSearchParams | null | undefined): StudioWorkspace | null {
  let value: string | null = null;
  try {
    value = (typeof search === "string" ? new URLSearchParams(search) : search)?.get(STUDIO_WORKSPACE_PARAM) ?? null;
  } catch {
    value = null;
  }
  return value === "advanced" || value === "guided" ? value : null;
}

/** Which workspace Studio opens in, in this order:
 * 1. `?workspace=guided|advanced` in the link: for this visit only. It is
 *    never stored and never rewrites a stored choice, so the next visit
 *    without it opens as before. Switching during the visit is the person's
 *    choice: it is stored and the parameter leaves the URL.
 * 2. A stored choice, Guided or Advanced, written only when the person
 *    switches and never rewritten by Studio itself.
 * 3. With neither, Guided: also for an account from before it existed, by the
 *    owner's decision. `movedToSimple` says which those are. */
export function readStudioWorkspace(
  storage: Pick<Storage, "getItem"> | undefined = safeStorage(),
  // Its age decided once. Going back to that is the one line under this one.
  _accountCreatedAt?: string | Date | null,
  requested: StudioWorkspace | null = null,
): StudioWorkspace {
  if (requested) return requested;
  const fallback: StudioWorkspace = "guided";
  try {
    const value = storage?.getItem(STUDIO_WORKSPACE_KEY);
    return value === "advanced" || value === "guided" ? value : fallback;
  } catch {
    return fallback;
  }
}

/** Somebody who has only known Advanced and never chose: Studio shows them the way there. */
export function movedToSimple(accountCreatedAt: string | Date | null | undefined, storage: Pick<Storage, "getItem"> | undefined = safeStorage()) {
  if (!createdBefore(accountCreatedAt, GUIDED_DEFAULT_SINCE)) return false;
  try {
    const value = storage?.getItem(STUDIO_WORKSPACE_KEY);
    return value !== "advanced" && value !== "guided";
  } catch {
    return true;
  }
}

/** SQLite's `datetime('now')` ("2026-01-05 09:30:00") is UTC without a zone. */
function createdBefore(createdAt: string | Date | null | undefined, since: number) {
  if (!createdAt) return false;
  const time = createdAt instanceof Date ? createdAt.getTime()
    : Date.parse(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}(:\d{2})?$/.test(createdAt) ? `${createdAt.replace(" ", "T")}Z` : createdAt);
  return Number.isFinite(time) && time < since;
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
export function guidedNextAction(scene: Pick<Scene, "discipline" | "objects">, { walked = false, canWalk = true } = {}): GuidedNextAction {
  if (!scene.objects.some(editable))
    return { id: "place", label: "Place a platform", reason: "Adds a 0-credit grey platform at the centre and selects it." };
  const reason = "See it from inside at eye height. Changes nothing; Esc stops.";
  if (canWalk && scene.discipline === "game") return { id: "walk", label: "Walk the scene", reason };
  // A stage is walked before it is handed off; once walked, the handoff is next.
  if (canWalk && !walked && scene.discipline === "stage") return { id: "walk", label: "Walk the stage", reason };
  return { id: "export", label: "Export handoff", reason: "Opens the export dialog; nothing is generated or charged." };
}

/** Objects a newcomer can pick by name: no parts of a split model, no worlds. */
export function editable(object: SceneObject) {
  return object.kind !== "part" && object.kind !== "world";
}

/** How far an arrow key moves the selection, in metres. */
export const ARROW_STEPS = [0.01, 0.05, 0.1] as const;

/** Nudge in plan: left/right along x, back/forward along z. Shift is 1.0 m. */
export function nudge(object: Pick<SceneObject, "position">, direction: "left" | "right" | "back" | "forward", large = false, small = 0.1) {
  const step = large ? 1 : small;
  const round = (value: number) => Math.round(value * 1000) / 1000;
  const { x, y, z } = object.position;
  if (direction === "left") return { x: round(x - step), y, z };
  if (direction === "right") return { x: round(x + step), y, z };
  if (direction === "back") return { x, y, z: round(z - step) };
  return { x, y, z: round(z + step) };
}
