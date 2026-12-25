import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { applyOps, PARTS_MATERIALS_KEY, type Scene, type SceneObject, type SceneOp } from "@shared/scene";
import { ComponentChanges } from "./component-changes";

afterEach(cleanup);
const palette = (oak = "#aa3300") => ({ locked: false, materials: [
  { id: "oak", name: "Oak", color: oak, roughness: 0.6, metalness: 0 }, { id: "ash", name: "Ash", color: "#ddccaa", roughness: 0.5, metalness: 0 }] });
const chair = (n: number, over: Partial<SceneObject> = {}) => ({ id: `chair-${n}`, name: `Chair ${n}`, parentId: null, kind: "box", group: "props", role: "chair", params: {}, position: { x: n * 2 - 4, y: 0.5, z: 0 },
  size: { width: 1, height: 1, depth: 1 }, rotation: { x: 0, y: 0, z: 0 }, status: "blockout", provenance: "exact", asset: null, material: "oak", notes: null, visible: true, locked: false, ...over }) as SceneObject;
const base: Scene = { id: "s", projectId: "p", title: "Foyer", discipline: "interior", revision: 3, bounds: { width: 24, depth: 18, height: 12 }, settings: { [PARTS_MATERIALS_KEY]: palette() }, objects: [0, 1, 2, 3, 4].map((n) => chair(n)) };
const show = (ops: SceneOp[], { a = base, scene, onShow }: { a?: Scene; scene?: Scene; onShow?: (id: string) => void } = {}) => {
  const b = { ...applyOps(a, ops), revision: a.revision + 1 };
  return render(<ComponentChanges a={{ id: "A", number: 1, snapshot: a }} b={{ id: "B", number: 2, snapshot: b }} scene={scene ?? b} onShow={onShow} />);
};

it("says which one of five matching finishes changed, and keeps the other four", () => {
  const onShow = vi.fn();
  show([{ type: "set material", id: "chair-2", material: "ash" }], { onShow });
  expect(screen.getByText(/^1 changed · 4 unchanged from Take 1 to Take 2/)).toBeTruthy();
  const lines = within(screen.getByRole("list", { name: "Components that differ" }));
  expect(lines.getByText("Chair 2")).toBeTruthy();
  expect(lines.getByText((_, el) => el?.tagName === "LI" && el.textContent === "Finish · Oak → Ash")).toBeTruthy();
  expect(lines.getByText("In Take 1 and Take 2")).toBeTruthy();
  fireEvent.click(lines.getByRole("button", { name: "Show Chair 2 in the scene" }));
  expect(onShow).toHaveBeenCalledWith("chair-2");
  expect(within(screen.getByRole("list", { name: "Unchanged components", hidden: true })).getAllByRole("listitem", { hidden: true })).toHaveLength(4);
});

it("separates a new name and size, a new surface on the same finish, and pieces in one take only", () => {
  show([{ type: "rename", id: "chair-0", name: "Armchair" }, { type: "resize", id: "chair-0", size: { width: 2, height: 1, depth: 1 } }, { type: "remove", id: "chair-3" }], { onShow: () => {} });
  const text = (id: string) => screen.getByText(id).closest("[data-change]")!;
  expect(text("Armchair").textContent).toContain("Name · Chair 0 → Armchair");
  expect(text("Armchair").textContent).toMatch(/Size · 1\.0+ m × .* → 2\.0+ m/);
  expect(text("Chair 3").getAttribute("data-change")).toBe("removed");
  expect(text("Chair 3").textContent).toContain("Only in Take 1");
  // It is not there to be shown.
  expect(text("Chair 3").textContent).toContain("Not in the working scene");
  cleanup();
  show([{ type: "set scene setting", key: PARTS_MATERIALS_KEY, value: palette("#112233") }]);
  expect(screen.getAllByText(/Oak · #aa3300, roughness 0.6, metalness 0 → #112233/, { exact: false })).toHaveLength(5);
  expect(screen.queryByRole("button")).toBeNull();
});

it("does not count a move, and says when there is nothing to list", () => {
  show([{ type: "move", id: "chair-0", position: { x: -4, y: 0.5, z: 3 } }]);
  expect(screen.getByText(/^5 unchanged from/)).toBeTruthy();
  expect(screen.queryByRole("list", { name: "Components that differ" })).toBeNull();
  cleanup();
  show([], { a: { ...base, objects: [] } });
  expect(screen.getByText("No furniture, props, set pieces or lights in either take.")).toBeTruthy();
});
