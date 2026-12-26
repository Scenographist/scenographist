import { expect, it } from "vitest";
import { proposedSceneName } from "./scene-name";

it("proposes a name the destination does not already hold", () => {
  expect(proposedSceneName([])).toBe("Scene 1");
  // As the #353 board shows: a project with one scene is offered Scene 2, whatever the first is called.
  expect(proposedSceneName(["Entry court"])).toBe("Scene 2");
  expect(proposedSceneName(["Entry court", " scene 3 "])).toBe("Scene 4");
  expect(proposedSceneName(["Entry court"], "Three-room exhibition")).toBe("Three-room exhibition");
  expect(proposedSceneName(["three-room exhibition", "Three-room exhibition 2"], "Three-room exhibition")).toBe("Three-room exhibition 3");
});
