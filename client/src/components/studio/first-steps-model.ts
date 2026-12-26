/**
 * The first scene's steps, carried on in Studio (#362). They belong to the
 * first scene an account creates, and are ticked by what was done, not by
 * pressing Next. Kept in this browser; nothing is sent.
 */
export const FIRST_STEPS = ["open", "edit", "undo", "saved", "reopen", "export"] as const;
export type FirstStep = (typeof FIRST_STEPS)[number];
export interface FirstSteps { sceneId: string; done: FirstStep[]; hidden: boolean }

const MARK = "scenographist.first-run", keyFor = (account: string) => `scenographist.first-steps.${account}`;
type Store = Pick<Storage, "getItem" | "setItem" | "removeItem">;
const safe = (kind: "localStorage" | "sessionStorage"): Store | undefined => { try { return window[kind]; } catch { return undefined; } };

/** What the loaded Scenes list says: this account has no scene yet, or it has. */
export function markFirstRun(account: string | null | undefined, empty: boolean, session = safe("sessionStorage")) {
  if (!account) return;
  try {
    if (empty) session?.setItem(MARK, account);
    else session?.removeItem(MARK);
  } catch { /* No steps in Studio then. */ }
}
/** A scene was created: the first one of an account whose list was empty begins its steps. */
export function beginFirstSteps(account: string | null | undefined, sceneId: string, session = safe("sessionStorage"), local = safe("localStorage")) {
  try {
    if (!account || session?.getItem(MARK) !== account) return;
    session.removeItem(MARK);
  } catch { return; }
  if (!readFirstSteps(account, local)) writeFirstSteps(account, { sceneId, done: ["open"], hidden: false }, local);
}
export function readFirstSteps(account: string, local = safe("localStorage")): FirstSteps | null {
  try {
    const saved = JSON.parse(local?.getItem(keyFor(account)) ?? "null") as FirstSteps | null;
    if (!saved || typeof saved.sceneId !== "string" || !Array.isArray(saved.done)) return null;
    return { sceneId: saved.sceneId, done: FIRST_STEPS.filter((s) => saved.done.includes(s)), hidden: saved.hidden === true };
  } catch { return null; }
}
export function writeFirstSteps(account: string, steps: FirstSteps, local = safe("localStorage")) {
  try { local?.setItem(keyFor(account), JSON.stringify(steps)); } catch { /* This visit only. */ }
}
/** This scene's first steps when it is opened, or null. Opened again after its edit was saved is the reopening; a reload is not. */
export function openedScene(account: string | null | undefined, sceneId: string, reloaded: boolean, local = safe("localStorage")): FirstSteps | null {
  const saved = account ? readFirstSteps(account, local) : null;
  if (!account || saved?.sceneId !== sceneId) return null;
  const next = saved.done.includes("saved") && !reloaded ? tick(saved, "reopen") : saved;
  if (next !== saved) writeFirstSteps(account, next, local);
  return next;
}
export function tick(steps: FirstSteps, step: FirstStep): FirstSteps {
  return steps.done.includes(step) ? steps : { ...steps, done: FIRST_STEPS.filter((s) => s === step || steps.done.includes(s)) };
}
/** What another tab has ticked since stays ticked. */
export const together = (mine: FirstSteps, stored: FirstSteps | null): FirstSteps =>
  stored?.sceneId === mine.sceneId ? { ...mine, done: FIRST_STEPS.filter((s) => mine.done.includes(s) || stored.done.includes(s)) } : mine;
/**
 * What the editor shows has been done. An edit counts once the server has it:
 * the revision moved on, nothing waits, and it is still there to undo. One
 * that was refused, or dropped for a newer version, was not saved.
 */
export function observe(steps: FirstSteps, now: { canUndo: boolean; canRedo: boolean; saving: boolean; exporting: boolean; advanced: boolean }): FirstSteps {
  let next = steps;
  if (now.advanced && !now.saving && (now.canUndo || now.canRedo)) next = tick(tick(next, "edit"), "saved");
  if (now.canRedo && !now.saving && next.done.includes("edit")) next = tick(next, "undo");
  if (now.exporting) next = tick(next, "export");
  return next;
}
export const currentStep = (steps: FirstSteps): FirstStep | null => FIRST_STEPS.find((s) => !steps.done.includes(s)) ?? null;
