import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { applyOps, PARTS_MATERIALS_KEY, type Scene, type SceneObject, type SceneOp } from "@shared/scene";
import { revisionDelta } from "@shared/revision-components";
import { ComponentChanges } from "./component-changes";

afterEach(cleanup);
const palette = (oak = "#aa3300") => ({ locked: false, materials: [
  { id: "oak", name: "Oak", color: oak, roughness: 0.6, metalness: 0 }, { id: "ash", name: "Ash", color: "#ddccaa", roughness: 0.5, metalness: 0 }] });
const chair = (n: number, over: Partial<SceneObject> = {}) => ({ id: `chair-${n}`, name: `Chair ${n}`, parentId: null, kind: "box", group: "props", role: "chair", params: {}, position: { x: n * 2 - 4, y: 0.5, z: 0 },
  size: { width: 1, height: 1, depth: 1 }, rotation: { x: 0, y: 0, z: 0 }, status: "blockout", provenance: "exact", asset: null, material: "oak", notes: null, visible: true, locked: false, ...over }) as SceneObject;
const base: Scene = { id: "s", projectId: "p", title: "Foyer", discipline: "interior", revision: 3, bounds: { width: 24, depth: 18, height: 12 }, settings: { [PARTS_MATERIALS_KEY]: palette() }, objects: [0, 1, 2, 3, 4].map((n) => chair(n)) };
const show = (ops: SceneOp[], { a = base, scene, onShow }: { a?: Scene; scene?: Scene; onShow?: (id: string) => void } = {}) => {
  const b = { ...applyOps(a, ops), revision: a.revision + 1 };
  return render(<ComponentChanges a={{ id: "A", number: 1, snapshot: a }} b={{ id: "B", number: 2, snapshot: b }} delta={revisionDelta({ takeId: "A", scene: a }, { takeId: "B", scene: b })} scene={scene ?? b} onShow={onShow} />);
};

it("says which one of five matching finishes changed, and keeps the other four", () => {
  const onShow = vi.fn();
  show([{ type: "set material", id: "chair-2", material: "ash" }], { onShow });
  expect(screen.getByText(/^1 changed · 4 unchanged from Take 1 to Take 2/)).toBeTruthy();
  const lines = within(screen.getByRole("list", { name: "Components that differ" }));
  expect(lines.getByText("Chair 2")).toBeTruthy();
  expect(lines.getByText((_, el) => el?.tagName === "LI" && el.textContent === "Finish · Oak → Ash")).toBeTruthy();
  expect(lines.getByText("In Take 1 and Take 2")).toBeTruthy();
  fireEvent.click(lines.getByRole("button", { name: "Show in scene: Chair 2" }));
  expect(onShow).toHaveBeenCalledWith("chair-2");
  expect(within(screen.getByRole("list", { name: "Unchanged components", hidden: true })).getAllByRole("listitem", { hidden: true })).toHaveLength(4);
});

it("separates a new name and size, a new surface on the same finish, and pieces in one take only", () => {
  show([{ type: "rename", id: "chair-0", name: "Armchair" }, { type: "resize", id: "chair-0", size: { width: 2, height: 1, depth: 1 } }, { type: "remove", id: "chair-3" }], { onShow: () => {} });
  const text = (id: string) => screen.getByText(id).closest("[data-change]")!;
  expect(text("Armchair").textContent).toContain("Name · Chair 0 → Armchair");
  expect(text("Armchair").textContent).toContain("Size · Length 1000 mm → 2000 mm");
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
  expect(screen.getByText(/^No furniture or props on the schedule in either take. Walls, platforms, stairs/)).toBeTruthy();
});

it("says a small change plainly, and a renamed finish apart from another one", () => {
  show([{ type: "resize", id: "chair-0", size: { width: 1.02, height: 1, depth: 1 } }]);
  const text = () => screen.getByRole("list", { name: "Components that differ" }).textContent!;
  expect(text()).not.toMatch(/Length (.+) → \1/);
  expect(text()).toContain("Length");expect(text()).not.toContain("Depth");
  cleanup();
  const renamed = palette("#112233");
  renamed.materials[0].name = "Dark oak";
  show([{ type: "set scene setting", key: PARTS_MATERIALS_KEY, value: renamed }]);
  expect(text()).toContain("Oak renamed Dark oak · #aa3300, roughness 0.6, metalness 0 → #112233");
  cleanup();
  const twins = palette();
  twins.materials[1] = { ...twins.materials[0], id: "ash" };
  show([{ type: "set material", id: "chair-1", material: "ash" }], { a: { ...base, settings: { [PARTS_MATERIALS_KEY]: twins } } });
  expect(text()).toContain("another finish named Oak · it looks the same");
});

it("does not call a piece removed that is only listed otherwise, and says one is hidden", () => {
  const a = base, b: Scene = { ...base, revision: 4, objects: base.objects.map((o) => (o.id === "chair-1" ? { ...o, role: "wall" } : o.id === "chair-2" ? { ...o, material: "ash" } : o)) };
  render(<ComponentChanges a={{ id: "A", number: 1, snapshot: a }} b={{ id: "B", number: 2, snapshot: b }} delta={revisionDelta({ takeId: "A", scene: a }, { takeId: "B", scene: b })} onShow={() => {}}
    scene={{ ...b, objects: b.objects.map((o) => (o.id === "chair-2" ? { ...o, visible: false } : o)) }} />);
  expect(screen.getByText(/^1 changed · 1 on the schedule in one take only · 3 unchanged/)).toBeTruthy();
  const chair1 = screen.getByText("Chair 1").closest("[data-change]")!;
  expect(chair1.textContent).toContain("In both takes · on the furniture schedule only in Take 1");
  expect(chair1.textContent).not.toMatch(/removed/i);
  expect(screen.getByText("Chair 2").closest("[data-change]")!.textContent).toContain("Hidden in the working scene");
});

it("names the finishes of an added piece's parts", () => {
  const part = { ...chair(9), id: "legs", parentId: "chair-9", kind: "part", params: { name: "Legs", meshRef: 0, source: "manual", confidence: null, hidden: false, materialId: "ash" }, material: null } as unknown as SceneObject;
  const b: Scene = { ...base, revision: 4, objects: [...base.objects, chair(9), part] };
  render(<ComponentChanges a={{ id: "A", number: 1, snapshot: base }} b={{ id: "B", number: 2, snapshot: b }} delta={revisionDelta({ takeId: "A", scene: base }, { takeId: "B", scene: b })} scene={b} />);
  expect(screen.getByText("Chair 9").closest("[data-change]")!.textContent).toContain("Oak, Legs: Ash");
});

it("lists what was built and rigged apart from the furniture, with what changed on it", () => {
  const built = (id: string, kind: string, params: Record<string, unknown>, over = {}) => chair(0, { id, name: id, kind, params, role: "", group: "set", ...over });
  const recipe = (sha: string, volumeM3: number, operationId: string) => ({ recipeSha256: sha, volumeM3, operationId });
  const light = { type: "profile", mode: "8 bit", channel: 1, universe: 1, address: 1, colour: "#ffffff", purpose: "", positionId: "bar-1", offset: 1, focus: { x: 0, y: 0, z: 0 }, beamAngle: 19 };
  const objects = (b: boolean) => [chair(1), built("North wall", "wall", {}), built("Main stair", "stair", { riser: b ? 0.17 : 0.15, going: 0.3 }), built("Spot 1", "fixture", { ...light, address: b ? 25 : 1, focus: { z: 0, y: 0, x: b ? 1 : 0 } }),
    built("Display frame", "native-cad", b ? recipe("22", 0.27, "op-2") : recipe("11", 0.3, "op-1")), built("Plinth", "native-cad", recipe("33", 1, b ? "op-4" : "op-3")), built("Visitor", "figure", {}, { group: "people" }), ...(b ? [built("Door", "opening", { type: "door" }, { parentId: "North wall" })] : [])];
  const a: Scene = { ...base, objects: objects(false) }, b: Scene = { ...base, revision: 4, objects: objects(true) };
  const draw = (list: "furniture" | "building") => render(<ComponentChanges list={list} a={{ id: "A", number: 1, snapshot: a }} b={{ id: "B", number: 2, snapshot: b }} scene={b} delta={revisionDelta({ takeId: "A", scene: a }, { takeId: "B", scene: b }, list)} />);
  draw("building");
  expect(screen.getByRole("heading", { name: "Building and stage" })).toBeTruthy();
  expect(screen.getByText(/^2 changed · 1 added · 1 unchanged from Take 1 to Take 2/)).toBeTruthy();
  const text = (id: string) => screen.getByText(id).closest("[data-change]")!.textContent;
  expect(text("Main stair")).toContain("Build · riser 150 mm → 170 mm");
  expect(text("Spot 1")).toContain("Build · address 1 → 25Build · focus changed");
  expect(text("Door")).toContain("Only in Take 2");
  expect(screen.queryByText("Visitor")).toBeNull();
  cleanup();
  // A wider opening inside a CAD part leaves its outer size alone. Saving the same recipe again is no change.
  draw("furniture");
  expect(screen.getByText(/^1 changed · 2 unchanged/)).toBeTruthy();
  expect(text("Display frame")).toContain("Build · recipe changedBuild · volume 0.30 m³ → 0.27 m³");
});
