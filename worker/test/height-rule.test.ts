import { describe, expect, it } from "vitest";
import { catalogueReplaceOps, scheduleRows } from "../../shared/lens/arch/schedule";
import { resizeOps } from "../../shared/resize";
import { applyOps, objectBox, type Scene, type SceneObject } from "../../shared/scene";
import { workspacePlan, type WorkspaceAction } from "../../shared/workspace-edit";
import { primitive } from "./scene-fixtures";

// #5, #556: asking for the same height puts the object in the same place, whichever way it is asked.
const scene = (...objects: Scene["objects"]): Scene => ({
  id: "fixture", projectId: "fixture", title: "Venue", discipline: "stage", bounds: { width: 40, height: 20, depth: 40 }, revision: 1, settings: {}, objects,
});
const box = (patch: Partial<SceneObject>) => ({ ...primitive("box", "a", { position: { x: 2, y: 0.5, z: -3 }, size: { width: 1, height: 1, depth: 1 }, ...patch }), provenance: "exact" as const });
const height = (text: string): WorkspaceAction => ({ kind: "resize", axis: "height", mode: "absolute", target: "a", quantity: { text, locale: "en", evidence: "designer-supplied" } });
const only = (s: Scene) => s.objects.find(o => o.id === "a")!;

const upright = { x: 0, y: 0, z: 0 };
const cases: [string, Partial<SceneObject>][] = [
  ["on the floor", {}],
  ["hanging in the air", { position: { x: 2, y: 9, z: -3 } }],
  ["turned on the floor", { rotation: { x: 0, y: 37, z: 0 } }],
  ["upside down", { rotation: { x: 180, y: 0, z: 0 } }],
  ["lying on its side", { rotation: { x: 0, y: 0, z: 90 } }],
  ["leaning, off the floor", { position: { x: 2, y: 4, z: -3 }, rotation: { x: 20, y: 50, z: -30 } }],
];
describe.each(cases)("a new height for an object %s", (name, patch) => {
  const before = scene(box(patch));
  it.each([2.5, 0.4])("is the same edit in the panels and in the edit proposal (%f m)", (value) => {
    const panel = only(applyOps(before, resizeOps(only(before), "height", value)));
    const plan = workspacePlan(before, height(`${value} m`));
    if (plan.state !== "ready") throw new Error(JSON.stringify(plan));
    expect(only(applyOps(before, plan.ops))).toEqual(panel);
    // Undo gives back exactly what was there.
    expect(applyOps(applyOps(before, plan.ops), plan.inverse).objects).toEqual(before.objects);
    const was = objectBox(only(before)), now = objectBox(panel);
    if (name === "lying on its side") {
      // It gets longer along the floor, not into the air.
      expect(now.min.y).toBeCloseTo(was.min.y, 8);
      expect(now.max.y).toBeCloseTo(was.max.y, 8);
    } else expect(now.min.y).toBeCloseTo(was.min.y, 8);
    expect(panel.rotation).toEqual(only(before).rotation);
  });
});
it.each(["width", "depth", "height"] as const)("keeps a leaning object on its lowest point for a new %s, in both", (axis) => {
  const before = scene(box(cases[5][1])), panel = only(applyOps(before, resizeOps(only(before), axis, 2.5)));
  const plan = workspacePlan(before, { ...height("2.5 m"), axis } as WorkspaceAction);
  if (plan.state !== "ready") throw new Error(JSON.stringify(plan));
  expect(only(applyOps(before, plan.ops))).toEqual(panel);
  expect(objectBox(panel).min.y).toBeCloseTo(objectBox(only(before)).min.y, 8);
  expect([panel.position.x, panel.position.z]).toEqual([only(before).position.x, only(before).position.z]);
});
it("keeps the sill of a window in its wall, and replaces it from the catalogue at the same sill", () => {
  const wall = { ...primitive("wall", "wall", { position: { x: 0, y: 1.5, z: 0 }, size: { width: 6, height: 3, depth: 0.2 } }), provenance: "exact" as const };
  const window = { ...primitive("opening", "a", { params: { type: "window" }, position: { x: 0, y: 1.5, z: 0 }, size: { width: 1, height: 1, depth: 0.2 } }), parentId: "wall", provenance: "exact" as const };
  const before = scene(wall, window), plan = workspacePlan(before, height("1.5 m"));
  if (plan.state !== "ready") throw new Error(JSON.stringify(plan));
  const taller = only(applyOps(before, plan.ops));
  expect(objectBox(taller).min.y).toBeCloseTo(1, 9);
  const item = { id: "w", name: "Tall window", width: 1, depth: 0.2, height: 1.5, finish: "oak" } as unknown as Parameters<typeof catalogueReplaceOps>[2];
  const row = { objectIds: ["a"] } as unknown as ReturnType<typeof scheduleRows>[number];
  const swap = catalogueReplaceOps(before.objects, [row], item).filter(op => "id" in op && op.id === "a" && op.type === "move");
  expect(swap).toEqual([{ type: "move", id: "a", position: taller.position }]);
});
it("leaves a constrained object to the requirements, measured from where it would stand", () => {
  const before = scene(box({}), { ...box({ position: { x: 2, y: 6, z: -3 } }), id: "b", name: "b" });
  // Five and a half metres touch b's underside; six would go through it.
  expect(workspacePlan(before, height("5.5 m")).state).toBe("ready");
  expect(workspacePlan(before, height("6 m"))).toMatchObject({ state: "blocked", violations: [{ code: "overlap" }] });
});
it("does not move an upright object for a new width or depth", () => {
  expect(resizeOps(box({}), "width", 2).map(op => op.type)).toEqual(["resize"]);
});
