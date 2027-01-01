import { expect, it } from "vitest";
import { leaveStudio, returnToStudio } from "./studio-visit";

const pose = { position: { x: 1, y: 2, z: 3 }, target: { x: 0, y: 0, z: 0 } };
const visit = () => ({ account: "user-a", sceneId: "s-1", selected: ["a", "b"], mode: "Dress" as const, view: "plan" as const, camera: { current: null as typeof pose | null } });

it("goes on once with the selection and the pose reported last", () => {
  const left = visit();
  leaveStudio(left);
  left.camera.current = pose; // the viewport reports after Studio has unmounted
  expect(returnToStudio("user-a", "s-1")).toEqual({ selected: ["a", "b"], mode: "Dress", view: "plan", pose });
  expect(returnToStudio("user-a", "s-1")).toBeNull();
});

it("comes back to Front with the pose of 3D, which Front never changes", () => {
  leaveStudio({ ...visit(), view: "front", camera: { current: pose } });
  expect(returnToStudio("user-a", "s-1")).toMatchObject({ view: "front", pose });
});

it("is for the same account and scene only, and leaves out objects deleted meanwhile", () => {
  leaveStudio(visit());
  expect(returnToStudio("user-b", "s-1")).toBeNull();
  leaveStudio(visit());
  expect(returnToStudio("user-a", "s-2")).toBeNull();
  // Opening another scene ended the visit.
  expect(returnToStudio("user-a", "s-1")).toBeNull();
  leaveStudio(visit());
  expect(returnToStudio("user-a", "s-1", { objects: [{ id: "b" }] as never })?.selected).toEqual(["b"]);
  leaveStudio({ ...visit(), sceneId: undefined });
  expect(returnToStudio("user-a", undefined)).toBeNull();
});
