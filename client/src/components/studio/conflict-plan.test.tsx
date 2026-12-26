import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { applyOps, type Scene, type SceneObject, type SceneOp } from "@shared/scene";
import { workspaceHelp } from "@shared/workspace-repairs";
import { workspacePlan, type WorkspaceAction } from "@shared/workspace-edit";
import { ConflictPlan } from "./conflict-plan";

const box = (id: string, x: number, z = 0) => ({
  id, parentId: null, name: `Plinth ${id.toUpperCase()}`, group: "set", role: "", kind: "box", params: {},
  position: { x, y: 0.5, z }, size: { width: 1, height: 1, depth: 1 }, rotation: { x: 0, y: 0, z: 0 },
  status: "blockout", provenance: "exact", asset: null, material: null, notes: null, visible: true, locked: false,
}) as SceneObject;
const scene = { id: "s", projectId: "p", title: "Hall", discipline: "stage", revision: 4, bounds: { width: 20, depth: 10, height: 5 },
  objects: [box("a", -2), box("b", 2), box("c", -2, 4)],
  settings: { "authoring-requirements/v1": [
    { id: "route", requirement: "Keep the visitor route open", kind: "minimum-centre-distance", objects: ["a", "b"], metres: 3 },
    { id: "exit", requirement: "Keep the exit clear", kind: "minimum-centre-distance", objects: ["a", "c"], metres: 2 },
  ] } } as unknown as Scene;
const quantity = (text: string) => ({ text, locale: "en" as const, evidence: "designer-supplied" as const });
const moveX = (text: string): WorkspaceAction => ({ kind: "position", axis: "x", target: "a", quantity: quantity(text) });
function draw(action: WorkspaceAction, from = scene) {
  const plan = workspacePlan(from, action), help = workspaceHelp(from, action);
  if (plan.state !== "blocked") throw new Error("Expected a blocked edit");
  const closest = help?.state === "alternatives" ? help.alternatives[0] : undefined;
  render(<ConflictPlan scene={from} asked={plan.op} violations={plan.violations} closest={closest?.op} />);
  return closest;
}
const middle = (state: string) => {
  const r = document.querySelector(`[data-state="${state}"]`)!;
  return Number(r.getAttribute("x")) + Number(r.getAttribute("width")) / 2;
};
afterEach(cleanup);

it("draws the object now, as asked and at the closest passing value, with the broken distance", () => {
  const closest = draw(moveX("0 m"));
  expect([middle("now"), middle("asked"), middle("closest")]).toEqual([-2, 0, -1]);
  // The dashed box is the change the button would preview, and it passes every check.
  expect(() => applyOps(scene, [closest!.op])).not.toThrow();
  expect(workspacePlan(scene, closest!.action)).toMatchObject({ state: "ready", op: closest!.op });
  const line = document.querySelector('[data-rule="route"]')!;
  expect([line.getAttribute("x1"), line.getAttribute("x2")]).toEqual(["0", "2"]);
  expect(document.querySelector('[data-rule="exit"]')).toBeNull();
  expect(screen.getByRole("list", { name: "Requirements still met" }).textContent).toBe("✓ Still met: Keep the exit clear.");
  expect(screen.getByText(/Filled: Plinth B\./)).toBeTruthy();
  expect(screen.getByRole("img").getAttribute("aria-label")).toContain("Also involved: Plinth B.");
});

it("promises no passing place when there is none", () => {
  const locked = { ...scene, objects: scene.objects.map((o) => (o.id === "a" ? { ...o, locked: true } : o)) };
  draw(moveX("0 m"), locked);
  expect(document.querySelector('[data-state="asked"]')).not.toBeNull();
  expect(document.querySelector('[data-state="closest"]')).toBeNull();
  expect(screen.queryByText(/closest that passes/)).toBeNull();
});

it("draws nothing for a change in height, which a plan can't show", () => {
  const op: SceneOp = { type: "move", id: "a", position: { x: -2, y: 9, z: 0 } };
  const { container } = render(<ConflictPlan scene={scene} asked={op} violations={[]} />);
  expect(container.innerHTML).toBe("");
});
