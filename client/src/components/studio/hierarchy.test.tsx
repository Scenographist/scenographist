import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, expect, it, vi } from "vitest";
import type { Scene, SceneObject } from "@shared/scene";
import { Outliner } from "./outliner";
import { Inspector } from "./inspector";

const object = (id: string, parentId: string | null): SceneObject => ({
  id, parentId, name: id, kind: "box", group: "set", role: "", params: {},
  position: { x: 0, y: 1, z: 0 }, size: { width: 1, depth: 1, height: 2 },
  rotation: { x: 0, y: 0, z: 0 }, status: "blockout", provenance: "exact",
  asset: null, material: null, notes: null, visible: true, locked: false,
});
const scene: Scene = {
  id: "scene", projectId: "project", title: "Hierarchy", discipline: "stage", revision: 1,
  bounds: { width: 24, depth: 18, height: 12 }, settings: {},
  // Deliberately stored out of tree order.
  objects: [object("grandchild", "child"), object("child", "root"), object("root", null), object("other", null)],
};
afterEach(cleanup);

it("renders arbitrary hierarchy depth, collapse and shared multi-selection", () => {
  const onSelect = vi.fn(), onEdit = vi.fn();
  render(<Outliner scene={scene} selected={["child"]} onSelect={onSelect} onEdit={onEdit} disabled={false} />);
  const tree = screen.getByRole("tree", { name: "set objects" });
  const rows = within(tree).getAllByRole("treeitem");
  expect(rows.map((row) => row.getAttribute("aria-level"))).toEqual(["1", "2", "3", "1"]);
  expect(rows[1].getAttribute("aria-selected")).toBe("true");
  fireEvent.click(screen.getByRole("button", { name: "grandchild" }), { shiftKey: true });
  expect(onSelect).toHaveBeenCalledWith("grandchild", true);
  fireEvent.click(screen.getByRole("button", { name: "Hide child" }));
  expect(onEdit).toHaveBeenCalledWith([{ type: "set visible", id: "child", visible: false }]);
  fireEvent.click(screen.getByRole("button", { name: "Lock child" }));
  expect(onEdit).toHaveBeenCalledWith([{ type: "set locked", id: "child", locked: true }]);
  fireEvent.click(screen.getByRole("button", { name: "Collapse root" }));
  expect(screen.queryByRole("button", { name: "grandchild" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Expand root" }));
  expect(screen.getByRole("button", { name: "grandchild" })).toBeTruthy();
});

it("reparents through the shared operation and excludes descendants", () => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  client.setQueryData(["/api/scenes/scene/ops?since=0&objectId=root"], []);
  const onEdit = vi.fn();
  const { rerender } = render(<QueryClientProvider client={client}>
    <Inspector scene={scene} object={scene.objects[2]} onEdit={onEdit} disabled={false} />
  </QueryClientProvider>);
  const parent = screen.getByLabelText("Parent");
  expect(within(parent).getAllByRole("option").map((o) => o.textContent)).toEqual(["Scene root", "other"]);
  fireEvent.change(parent, { target: { value: "other" } });
  expect(onEdit).toHaveBeenCalledWith([{ type: "reparent", id: "root", parentId: "other" }]);
  rerender(<QueryClientProvider client={client}>
    <Inspector scene={scene} object={{ ...scene.objects[2], locked: true }} onEdit={onEdit} disabled={false} />
  </QueryClientProvider>);
  expect((screen.getByLabelText("Parent") as HTMLSelectElement).disabled).toBe(true);
  client.clear();
});
