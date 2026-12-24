import { expect, it } from "vitest";
import { currentStep, observe, openedScene, readFirstSteps, startFirstRun, writeFirstSteps } from "./first-steps-model";

const store = () => { const kept = new Map<string, string>(); return { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v), removeItem: (k: string) => void kept.delete(k) }; };
const idle = { canUndo: false, canRedo: false, saving: false, exporting: false };

it("begins with the scene opened from the empty Scenes page, once, and not with any other", () => {
  const session = store(), local = store();
  expect(openedScene("a", session, local)).toBeNull();
  startFirstRun(session);
  expect(openedScene("a", session, local)).toEqual({ sceneId: "a", done: ["open"], hidden: false });
  expect(openedScene("b", session, local)).toBeNull();
  expect(readFirstSteps(local)?.sceneId).toBe("a");
});

it("ticks what was done, in any order, and a reopening only after the edit was saved", () => {
  const session = store(), local = store();
  startFirstRun(session);
  let steps = openedScene("a", session, local)!;
  expect(observe(steps, idle)).toBe(steps);
  steps = observe(steps, { ...idle, canUndo: true, saving: true });
  expect(steps.done).toEqual(["open", "edit"]);
  writeFirstSteps(steps, local);
  // A reload while the edit was still on its way is not a reopening.
  expect(openedScene("a", session, local)!.done).toEqual(["open", "edit"]);
  steps = observe(steps, { ...idle, canRedo: true });
  expect(steps.done).toEqual(["open", "edit", "undo", "saved"]);
  expect(currentStep(steps)).toBe("reopen");
  writeFirstSteps(steps, local);
  steps = openedScene("a", session, local)!;
  expect(steps.done).toContain("reopen");
  steps = observe(steps, { ...idle, exporting: true });
  expect(currentStep(steps)).toBeNull();
});

it("works without storage, and with what it cannot read", () => {
  const broken = { getItem: () => { throw new Error("blocked"); }, setItem: () => { throw new Error("blocked"); }, removeItem: () => {} };
  expect(() => startFirstRun(broken)).not.toThrow();
  expect(openedScene("a", broken, broken)).toBeNull();
  const local = store();
  local.setItem("scenographist.first-steps", '{"sceneId":4}');
  expect(readFirstSteps(local)).toBeNull();
});
