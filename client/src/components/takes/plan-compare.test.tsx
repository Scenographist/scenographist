import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import type { Scene, SceneObject } from "@shared/scene";
import { diffScenes } from "@shared/takes";
import { PlanCompare } from "./plan-compare";
import { verdict } from "./takes-panel";

const piece = (id: string, name: string, x = 0, over: Partial<SceneObject> = {}) => ({
  id, name, kind: "box", parentId: null, group: "props", role: "bench", params: {}, position: { x, y: 0.5, z: 0 }, size: { width: 1, height: 1, depth: 1 },
  rotation: { x: 0, y: 0, z: 0 }, status: "blockout", asset: null, material: null, notes: null, visible: true, locked: false, provenance: "exact", ...over,
}) as SceneObject;
const of = (...objects: SceneObject[]) => ({ id: "s", settings: {}, bounds: { width: 12, depth: 8, height: 4 }, objects }) as unknown as Scene;
const said = (a: Scene, b: Scene) => verdict(a, b, diffScenes(a, b));
const wall = piece("wall", "Wall", 5);
afterEach(cleanup);

it("says only what the two documents prove", () => {
  const a = of(piece("b1", "Bench 1"), piece("b2", "Bench 2", 2), wall);
  const b = of(piece("b1", "Bench 1", -0.9), piece("b2", "Bench 2", 0.5), wall);
  expect(said(a, b)).toBe("Only Bench 1 and Bench 2 differ.");
  expect(said(a, a)).toBe("Nothing differs.");
  // 3 cm is not listed, and is not called the same either.
  const nudged = { ...wall, position: { ...wall.position, x: 5.03 } };
  expect(said(a, of(...b.objects.slice(0, 2), nudged))).toMatch(/^Bench 1 and Bench 2 differ\. No other change of 5 cm or more, but something smaller/);
  expect(said(a, of(...a.objects.slice(0, 2), nudged))).toMatch(/^No change of 5 cm or more, but something smaller/);
  expect(said(of(), of(...["1", "2", "3", "4"].map((n) => piece(n, n))))).toBe("Only 4 pieces differ.");
});
it("says how much the scene's own size changed, and what else did", () => {
  const a = of(piece("b1", "Bench 1"), wall), wider = (s: Scene, width = 16) => ({ ...s, bounds: { ...s.bounds, width } });
  const size = "The scene's size changed from 12.00 m × 8.00 m × 4.00 m to 16.00 m × 8.00 m × 4.00 m (width × depth × height).";
  const nudged = { ...wall, position: { ...wall.position, x: 5.03 } };
  expect(said(a, wider(a))).toBe(`${size} Nothing else differs.`);
  expect(said(a, wider(of(piece("b1", "Bench 1", 2), wall)))).toBe(`${size} Apart from that, only Bench 1 differs.`);
  expect(said(a, wider(of(piece("b1", "Bench 1"), nudged)))).toBe(`${size} No other change of 5 cm or more, but something smaller or of another kind differs: a finish, a detail or a setting.`);
  expect(said(a, wider(a, 12.03))).toMatch(/^No change of 5 cm or more, but .* or the scene's size\.$/);
});
it("says a new name of the scene apart from what differs in it", () => {
  const a = { ...of(piece("b1", "Bench 1"), wall), title: "Gallery A" }, b = { ...of(piece("b1", "Bench 1", 2), wall), title: "Gallery B" };
  const name = "The scene's name changed from “Gallery A” to “Gallery B”.";
  expect(said(a, { ...a, title: "Gallery B" })).toBe(`${name} Nothing else differs.`);
  expect(said(a, b)).toBe(`${name} Apart from that, only Bench 1 differs.`);
});
it("puts a long label on more lines, so that a phone does not cut it off", () => {
  const long = "A plinth with a very long name";
  const a = of(piece("p", long), wall);
  const b = of(piece("p", long, 2.33, { position: { x: 2.33, y: 1.5, z: 0 }, rotation: { x: 0, y: 90, z: 0 }, size: { width: 2, height: 1, depth: 1 } }), wall);
  const { container } = render(<PlanCompare a={a} b={b} from="Take 1" to="Take 2" differences={diffScenes(a, b)} />);
  const rows = Array.from(container.querySelectorAll("text tspan"), (row) => row.textContent!);
  expect(rows.join(" · ")).toBe("A plinth with a very lo… · 2.33 m · raised 1.00 m · turned 90.0° · resized");
  // 24 px letters, 0.6 as wide, in a drawing 680 wide.
  for (const row of rows) expect(row.length * 14.4).toBeLessThan(680);
});
it("draws the old place dashed, the new one solid, and an arrow with the distance only for a move across the floor", () => {
  const a = of(piece("moved", "Bench"), piece("up", "Lamp", 2), piece("gone", "Stool", 4), wall);
  const b = of(piece("moved", "Bench", -1.5), piece("up", "Lamp", 2, { position: { x: 2, y: 1.5, z: 0 } }), piece("new", "Plinth", -4), wall);
  const { container } = render(<PlanCompare a={a} b={b} from="Take 1" to="Take 2" differences={diffScenes(a, b)} />);
  const drawn = (id: string) => { const g = container.querySelector(`[data-change="${id}"]`)!; return ["before", "after"].filter((s) => g.querySelector(`[data-side="${s}"]`)).concat(g.querySelector("[data-arrow]") ? "arrow" : []); };
  expect(drawn("moved")).toEqual(["before", "after", "arrow"]);
  expect(drawn("up")).toEqual(["before", "after"]);
  expect(drawn("gone")).toEqual(["before"]);
  expect(drawn("new")).toEqual(["after"]);
  expect(container.querySelector('[data-side="before"]')!.getAttribute("stroke-dasharray")).toBeTruthy();
  for (const text of ["Bench · 1.50 m", "Lamp · raised 1.00 m", "Stool · removed", "Plinth · added"]) expect(screen.getByText(text)).toBeTruthy();
  expect(screen.getByRole("img", { name: /Take 1 dashed, Take 2 solid/ })).toBeTruthy();
});
