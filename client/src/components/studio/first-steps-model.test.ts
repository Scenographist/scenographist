import { expect, it } from "vitest";
import { beginFirstSteps, currentStep, markFirstRun, observe, openedScene, readFirstSteps, together, writeFirstSteps, type FirstSteps } from "./first-steps-model";

const store = () => { const kept = new Map<string, string>(); return { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v), removeItem: (k: string) => void kept.delete(k) }; };
const idle = { canUndo: false, canRedo: false, saving: false, exporting: false, advanced: false };
const begun: FirstSteps = { sceneId: "a", done: ["open"], hidden: false };

it("begins with the first scene an account creates, and no other scene or account takes it over", () => {
  const session = store(), local = store();
  beginFirstSteps("me", "x", session, local);
  expect(readFirstSteps("me", local)).toBeNull();
  markFirstRun("me", true, session);
  // Somebody else signs in, in the same tab.
  beginFirstSteps("you", "y", session, local);
  expect(readFirstSteps("you", local)).toBeNull();
  beginFirstSteps("me", "a", session, local);
  expect(readFirstSteps("me", local)).toEqual(begun);
  beginFirstSteps("me", "b", session, local);
  // Even marked again, the first scene keeps its steps.
  markFirstRun("me", true, session);
  beginFirstSteps("me", "c", session, local);
  expect(readFirstSteps("me", local)?.sceneId).toBe("a");
  expect(openedScene("me", "b", false, local)).toBeNull();
  expect(openedScene("you", "a", false, local)).toBeNull();
  // The list has scenes now: nothing is waiting to begin.
  markFirstRun("you", true, session); markFirstRun("you", false, session);
  beginFirstSteps("you", "z", session, local);
  expect(readFirstSteps("you", local)).toBeNull();
});

it("counts an edit only once it is saved", () => {
  expect(observe(begun, { ...idle, canUndo: true, saving: true })).toBe(begun);
  // Refused, and the message dismissed: the revision never moved.
  expect(observe(begun, { ...idle, canUndo: true })).toBe(begun);
  // Dropped for somebody else's newer version: there is nothing of ours to undo.
  expect(observe(begun, { ...idle, advanced: true })).toBe(begun);
  const saved = observe(begun, { ...idle, canUndo: true, advanced: true });
  expect(saved.done).toEqual(["open", "edit", "saved"]);
  expect(currentStep(saved)).toBe("undo");
  const undone = observe(saved, { ...idle, canRedo: true, advanced: true });
  expect(currentStep(undone)).toBe("reopen");
  expect(currentStep(observe({ ...undone, done: [...undone.done, "reopen"] }, { ...idle, exporting: true }))).toBeNull();
});

it("takes leaving and opening again for the reopening, not a reload", () => {
  const local = store();
  writeFirstSteps("me", { ...begun, done: ["open", "edit", "saved"] }, local);
  expect(openedScene("me", "a", true, local)!.done).not.toContain("reopen");
  expect(openedScene("me", "a", false, local)!.done).toContain("reopen");
});

it("keeps what another tab ticked, and works without storage or with what it cannot read", () => {
  expect(together({ ...begun, hidden: true }, { ...begun, done: ["open", "export"] })).toEqual({ sceneId: "a", done: ["open", "export"], hidden: true });
  const broken = { getItem: () => { throw new Error("blocked"); }, setItem: () => { throw new Error("blocked"); }, removeItem: () => {} };
  expect(() => { markFirstRun("me", true, broken); beginFirstSteps("me", "a", broken, broken); }).not.toThrow();
  expect(openedScene("me", "a", false, broken)).toBeNull();
  const local = store();
  local.setItem("scenographist.first-steps.me", '{"sceneId":4}');
  expect(readFirstSteps("me", local)).toBeNull();
});
