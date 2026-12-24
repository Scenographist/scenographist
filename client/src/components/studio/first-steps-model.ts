/**
 * The first scene's steps, carried on in Studio (#362). They start on the
 * empty Scenes page, belong to the scene opened from there, and are ticked by
 * what was done, not by pressing Next. Kept in this browser; nothing is sent.
 */
export const FIRST_STEPS = ["open", "edit", "undo", "saved", "reopen", "export"] as const;
export type FirstStep = (typeof FIRST_STEPS)[number];
export interface FirstSteps { sceneId: string; done: FirstStep[]; hidden: boolean }

const STARTED = "scenographist.first-run", KEY = "scenographist.first-steps";
type Store = Pick<Storage, "getItem" | "setItem" | "removeItem">;
const safe = (kind: "localStorage" | "sessionStorage"): Store | undefined => { try { return window[kind]; } catch { return undefined; } };

/** The empty Scenes page is on screen: the next scene opened in this tab is the first one. */
export function startFirstRun(session = safe("sessionStorage")) {
  try { session?.setItem(STARTED, "1"); } catch { /* No steps in Studio then. */ }
}
export function readFirstSteps(local = safe("localStorage")): FirstSteps | null {
  try {
    const saved = JSON.parse(local?.getItem(KEY) ?? "null") as FirstSteps | null;
    if (!saved || typeof saved.sceneId !== "string" || !Array.isArray(saved.done)) return null;
    return { sceneId: saved.sceneId, done: FIRST_STEPS.filter((s) => saved.done.includes(s)), hidden: saved.hidden === true };
  } catch { return null; }
}
export function writeFirstSteps(steps: FirstSteps, local = safe("localStorage")) {
  try { local?.setItem(KEY, JSON.stringify(steps)); } catch { /* This visit only. */ }
}
/** What this scene has when it is opened: its first steps begun, gone on with, or none. */
export function openedScene(sceneId: string, session = safe("sessionStorage"), local = safe("localStorage")): FirstSteps | null {
  let first = false;
  try { first = session?.getItem(STARTED) === "1"; session?.removeItem(STARTED); } catch { /* As no first run. */ }
  const saved = readFirstSteps(local);
  if (saved?.sceneId === sceneId) {
    // Opened again after its edit was saved: that is the reopening.
    const next = saved.done.includes("saved") ? tick(saved, "reopen") : saved;
    if (next !== saved) writeFirstSteps(next, local);
    return next;
  }
  if (!first) return null;
  const begun: FirstSteps = { sceneId, done: ["open"], hidden: false };
  writeFirstSteps(begun, local);
  return begun;
}
export function tick(steps: FirstSteps, step: FirstStep): FirstSteps {
  return steps.done.includes(step) ? steps : { ...steps, done: FIRST_STEPS.filter((s) => s === step || steps.done.includes(s)) };
}
/** What the editor shows has been done. An undo counts after an edit, and a save when nothing waits. */
export function observe(steps: FirstSteps, now: { canUndo: boolean; canRedo: boolean; saving: boolean; exporting: boolean }): FirstSteps {
  let next = steps;
  if (now.canUndo || now.canRedo) next = tick(next, "edit");
  if (now.canRedo) next = tick(next, "undo");
  if (next.done.includes("edit") && !now.saving) next = tick(next, "saved");
  if (now.exporting) next = tick(next, "export");
  return next;
}
export const currentStep = (steps: FirstSteps): FirstStep | null => FIRST_STEPS.find((s) => !steps.done.includes(s)) ?? null;
