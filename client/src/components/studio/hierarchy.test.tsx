import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, expect, it, vi } from "vitest";
import axe from "axe-core";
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

it("gives a blank-named row a visible fallback name, and keeps same-named rows apart by selection", () => {
  const blank = { ...object("blank", null), name: "  " };
  const chairs = ["a", "b"].map((id) => ({ ...object(id, null), name: "Chair" }));
  const onSelect = vi.fn();
  render(<Outliner scene={{ ...scene, objects: [blank, ...chairs] }} selected={["b"]} onSelect={onSelect} onEdit={vi.fn()} disabled={false} />);
  const row = screen.getByRole("button", { name: "Unnamed box" });
  expect(row.textContent).toContain("Unnamed box");
  expect(screen.getByRole("button", { name: "Hide Unnamed box" })).toBeTruthy();
  expect(screen.getByRole("button", { name: "Lock Unnamed box" })).toBeTruthy();
  fireEvent.click(row);
  expect(onSelect).toHaveBeenLastCalledWith("blank", false);
  const same = screen.getAllByRole("button", { name: "Chair" });
  expect(same.map((b) => b.getAttribute("aria-pressed"))).toEqual(["false", "true"]);
});

it("reveals externally selected descendants without taking focus or discarding an active filter", () => {
  const props = { scene, onSelect: vi.fn(), onEdit: vi.fn(), disabled: false };
  const { rerender } = render(<Outliner {...props} selected={[]} />);
  const filter = screen.getByLabelText('Filter objects');
  fireEvent.click(screen.getByRole('button', { name: 'Collapse root' }));
  filter.focus();
  rerender(<Outliner {...props} selected={['grandchild']} />);
  expect(screen.getByRole('button', { name: 'grandchild' }).getAttribute('aria-pressed')).toBe('true');
  expect(document.activeElement).toBe(filter);
  fireEvent.change(filter, { target: { value: 'other' } });
  expect(screen.queryByRole('button', { name: 'grandchild' })).toBeNull();
  expect((filter as HTMLInputElement).value).toBe('other');
  const reveal = screen.getByRole('button', { name: 'Show selected objects' });
  reveal.focus();
  fireEvent.click(reveal);
  expect(document.activeElement).toBe(filter);
  expect(screen.getByRole('button', { name: 'grandchild' }).getAttribute('aria-pressed')).toBe('true');
});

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

const dressScene: Scene = {
  ...scene,
  settings: { dress: { triangleTarget: 500000, style: "art deco" } },
  objects: [
    { ...object("bar", null), name: "Bar counter" },
    { ...object("table", null), name: "Table" },
    { ...object("stool", null), name: "Stool", status: "draft", provenance: "visual only", asset: "users/u/a.glb" },
    { ...object("lamp", "table"), name: "Lamp" },
  ],
};
const job = (id: string, objectId: string, extra: Record<string, unknown>) => ({
  id, kind: "object", objectId, status: "succeeded", progress: 100, supersededBy: null,
  assetKey: null, error: null, ...extra,
}) as never;

it("filters outliner rows by name, keeps ancestors, counts groups and tags provenance", () => {
  render(<Outliner scene={dressScene} selected={[]} onSelect={vi.fn()} onEdit={vi.fn()} disabled={false} />);
  expect(screen.getByRole("heading", { name: "set 4 objects" })).toBeTruthy();
  // Dressed rows are tagged visual only outside Dress mode; grey rows are not.
  expect(screen.getAllByText("visual only")).toHaveLength(1);
  fireEvent.change(screen.getByLabelText("Filter objects"), { target: { value: "lam" } });
  expect(screen.getByRole("button", { name: "Lamp" })).toBeTruthy();
  expect(screen.getByRole("button", { name: "Table" })).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Stool" })).toBeNull();
  expect(screen.getByRole("heading", { name: "set 2 objects" })).toBeTruthy();
  fireEvent.change(screen.getByLabelText("Filter objects"), { target: { value: "zzz" } });
  expect(screen.getByRole("status").textContent).toContain("No objects match “zzz”");
});

it("shows Dress generation states in the outliner with a legend only in Dress mode", () => {
  const jobs = [
    job("j1", "bar", { status: "running", progress: 40 }),
    job("j2", "table", { status: "failed", error: "Provider timed out" }),
    job("j3", "lamp", { assetKey: "users/u/lamp.glb" }),
  ];
  const { rerender } = render(
    <Outliner scene={dressScene} selected={[]} onSelect={vi.fn()} onEdit={vi.fn()} disabled={false} mode="Dress" jobs={jobs} />,
  );
  expect(screen.getByRole("button", { name: "Bar counter · generating 40%" }).textContent).toContain("40%");
  expect(screen.getByRole("button", { name: "Table · failed" }).querySelector('[data-status="failed"]')).toBeTruthy();
  expect(screen.getByRole("button", { name: "Lamp · candidates ready" })).toBeTruthy();
  // The provenance tag sits beside the select button, inside the same row.
  const row = (name: string) => screen.getByRole("button", { name }).parentElement as HTMLElement;
  expect(within(row("Stool")).getByText("visual only")).toBeTruthy();
  expect(within(row("Table · failed")).getByText("exact")).toBeTruthy();
  expect(screen.getByRole("list", { name: "Dress legend" })).toBeTruthy();
  rerender(<Outliner scene={dressScene} selected={[]} onSelect={vi.fn()} onEdit={vi.fn()} disabled={false} mode="Blockout" jobs={jobs} />);
  expect(screen.queryByRole("list", { name: "Dress legend" })).toBeNull();
  expect(screen.getByRole("button", { name: "Table" })).toBeTruthy();
});

it("summarises the scene with history newest first when nothing is selected", async () => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  client.setQueryData(["/api/scenes/scene/ops?since=0"], [
    { revision: 1, ops: [{ type: "rename", id: "bar", name: "Bar counter" }], source: "http", time: "2026-01-01T10:00:00Z", userId: "u", provenance: {} },
    { revision: 2, ops: [{ type: "set status", id: "stool", status: "draft" }], source: "rail", time: "2026-01-01T10:05:00Z", userId: "u", provenance: {} },
  ]);
  render(<QueryClientProvider client={client}>
    <Inspector scene={dressScene} onEdit={vi.fn()} disabled={false} />
  </QueryClientProvider>);
  const summary = screen.getByRole("complementary", { name: "Scene summary" });
  expect(summary.textContent).toContain("Hierarchy");
  expect(summary.textContent).toContain("stage");
  expect(summary.textContent).toContain("24.0 m × 18.0 m × 12.0 m");
  expect(screen.getByLabelText("Status counts").textContent).toMatch(/3 blockout.*1 draft.*0 final/);
  expect(screen.getByLabelText("Provenance counts").textContent).toMatch(/3.*exact.*1.*visual only/);
  const items = within(screen.getByRole("region", { name: "Scene history" })).getAllByRole("listitem");
  expect(items[0].textContent).toContain("set status Stool");
  expect(items[1].textContent).toContain("rename Bar counter");
  client.clear();
});

it("shows the scene history empty and failed states", async () => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  vi.stubGlobal("fetch", vi.fn(async () => new Response("Log unavailable", { status: 503 })));
  render(<QueryClientProvider client={client}>
    <Inspector scene={dressScene} onEdit={vi.fn()} disabled={false} />
  </QueryClientProvider>);
  expect(screen.getByText("Loading history…")).toBeTruthy();
  expect((await screen.findByRole("alert")).textContent).toContain("History unavailable");
  cleanup();
  client.setQueryData(["/api/scenes/scene/ops?since=0"], []);
  render(<QueryClientProvider client={client}>
    <Inspector scene={dressScene} onEdit={vi.fn()} disabled={false} />
  </QueryClientProvider>);
  expect(screen.getByText("No accepted operations yet.")).toBeTruthy();
  vi.unstubAllGlobals();
  client.clear();
});

it("gives Dress mode guidance with the scene style when nothing is selected", () => {
  render(<QueryClientProvider client={new QueryClient()}>
    <Inspector scene={dressScene} mode="Dress" onEdit={vi.fn()} disabled={false} />
  </QueryClientProvider>);
  expect(screen.getByText("Click a grey object to dress it.")).toBeTruthy();
  expect(screen.getByText(/plus the scene style, art deco/)).toBeTruthy();
});

it("edits a multiple selection, locked objects included, as one batch and narrows it to one object", () => {
  const onEdit = vi.fn(), onSelect = vi.fn();
  const selection = [dressScene.objects[0], dressScene.objects[1], { ...dressScene.objects[2], locked: true }];
  render(<QueryClientProvider client={new QueryClient()}>
    <Inspector scene={dressScene} object={selection[0]} selection={selection} onEdit={onEdit} onSelect={onSelect} disabled={false} />
  </QueryClientProvider>);
  expect(screen.getByText("Selection · 3 objects")).toBeTruthy();
  expect(screen.getByText(/W 1\.0 m · D 1\.0 m · H 2\.0 m/)).toBeTruthy();
  fireEvent.change(screen.getByLabelText("Set status for all"), { target: { value: "final" } });
  expect(onEdit).toHaveBeenCalledTimes(1);
  expect(onEdit.mock.calls[0][0]).toEqual([
    { type: "set status", id: "bar", status: "final" },
    { type: "set status", id: "table", status: "final" },
    // Locks refuse moves and removals, not status edits.
    { type: "set status", id: selection[2].id, status: "final" },
  ]);
  fireEvent.click(screen.getByRole("button", { name: "Hide all" }));
  expect(onEdit.mock.calls[1][0]).toHaveLength(3);
  fireEvent.click(screen.getByRole("button", { name: "Lock all" }));
  expect(onEdit.mock.calls[2][0][0]).toEqual({ type: "set locked", id: "bar", locked: true });
  fireEvent.click(screen.getByRole("button", { name: "Edit Table" }));
  expect(onSelect).toHaveBeenCalledWith(["table"]);
  fireEvent.click(screen.getByRole("button", { name: "Clear selection" }));
  expect(onSelect).toHaveBeenLastCalledWith([]);
});

it("disables multiple-selection edits while an edit is pending", () => {
  const selection = dressScene.objects.slice(0, 2);
  render(<QueryClientProvider client={new QueryClient()}>
    <Inspector scene={dressScene} object={selection[0]} selection={selection} onEdit={vi.fn()} onSelect={vi.fn()} disabled />
  </QueryClientProvider>);
  expect((screen.getByLabelText("Set status for all") as HTMLSelectElement).disabled).toBe(true);
  expect((screen.getByRole("button", { name: "Hide all" }) as HTMLButtonElement).disabled).toBe(true);
  expect((screen.getByRole("button", { name: "Lock all" }) as HTMLButtonElement).disabled).toBe(true);
});

it("offers a keyboard route into the part view for one selected object", () => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  client.setQueryData(["/api/scenes/scene/ops?since=0&objectId=bar"], []);
  const onIsolate = vi.fn();
  render(<QueryClientProvider client={client}>
    <Inspector scene={dressScene} object={dressScene.objects[0]} onEdit={vi.fn()} onIsolate={onIsolate} disabled={false} />
  </QueryClientProvider>);
  fireEvent.click(screen.getByRole("button", { name: /Isolate parts/ }));
  expect(onIsolate).toHaveBeenCalledWith("bar");
  client.clear();
});

it("keeps outliner row names equal to their visible text and dots free of prohibited labels", async () => {
  const jobs = [
    job("j1", "bar", { status: "running", progress: 40 }),
    job("j2", "table", { status: "failed", error: "Provider timed out" }),
    job("j3", "lamp", { assetKey: "users/u/lamp.glb" }),
  ];
  const { container } = render(
    <Outliner scene={dressScene} selected={[]} onSelect={vi.fn()} onEdit={vi.fn()} disabled={false} mode="Dress" jobs={jobs} />,
  );
  const result = await axe.run(container, {
    runOnly: { type: "rule", values: ["aria-prohibited-attr", "label-content-name-mismatch", "button-name"] },
  });
  expect(result.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.html).join(" | ")}`)).toEqual([]);
});

// #139: in jsdom axe-core reports label-content-name-mismatch as "incomplete"
// (it cannot compute visible text without layout), so the axe assertion above
// cannot fail here. This compares each row's accessible name with the text it
// shows directly, for every Dress state and for a part row.
it("announces every outliner row, part rows included, by the text it shows", () => {
  const part = {
    ...object("leg", "stool"), kind: "part", name: "part-1",
    params: { name: "Front leg", meshRef: 0, source: "manual", confidence: null, hidden: false, materialId: null },
  } as SceneObject;
  const jobs = [
    job("j1", "bar", { status: "running", progress: 40 }),
    job("j2", "table", { status: "failed", error: "Provider timed out" }),
    job("j3", "lamp", { assetKey: "users/u/lamp.glb" }),
  ];
  render(
    <Outliner scene={{ ...dressScene, objects: [...dressScene.objects, part] }} selected={[]} onSelect={vi.fn()} onEdit={vi.fn()} disabled={false} mode="Dress" jobs={jobs} />,
  );
  const rows = screen.getAllByRole("treeitem").map((item) => item.querySelector("button[aria-label]:not([aria-label^='Collapse']):not([aria-label^='Expand'])")!);
  const pairs = rows.map((button) => [
    button.getAttribute("aria-label"),
    Array.from(button.querySelectorAll("span"), (s) => s.textContent?.trim()).filter(Boolean).join(" · "),
  ]);
  for (const [name, shown] of pairs) expect(name).toBe(shown);
  expect(pairs.map(([name]) => name)).toEqual(expect.arrayContaining([
    "Bar counter · generating 40%", "Table · failed", "Lamp · candidates ready", "Front leg",
  ]));
  expect(screen.getByRole("button", { name: "Hide Front leg" })).toBeTruthy();
  expect(screen.getByRole("button", { name: "Lock Front leg" })).toBeTruthy();
});

it("separates object and state words in the DOM as well as visually", () => {
  const jobs = [
    job("j1", "bar", { status: "running", progress: 40 }),
    job("j2", "table", { status: "failed", error: "Fixture failure" }),
    job("j3", "lamp", { assetKey: "users/audit/fixture.glb" }),
  ];
  render(<Outliner scene={dressScene} selected={[]} onSelect={vi.fn()} onEdit={vi.fn()} disabled={false} mode="Dress" jobs={jobs} />);
  for (const name of ["Bar counter · generating 40%", "Table · failed", "Lamp · candidates ready"]) {
    const button = screen.getByRole("button", { name });
    expect(button.textContent?.replace(/\s+/g, " ").trim()).toBe(name.replace(" · ", " "));
  }
});

it("does not call an object failed whose outcome nobody knows", () => {
  render(<Outliner scene={dressScene} selected={[]} onSelect={vi.fn()} onEdit={vi.fn()} disabled={false} mode="Dress"
    jobs={[job("j1", "table", { status: "failed", error: "Timed out", reconciliationRequired: true })]} />);
  expect(screen.getByRole("button", { name: "Table · result not known" })).toBeTruthy();
});

it("keeps one separator, a matching name and the focused row through names and status changes", () => {
  // Punctuation, a blank fallback, a name containing a status word and a
  // right-to-left name with a numeric suffix.
  const names = { bar: "Bar counter.", table: " ", stool: "failed stool", lamp: "طاولة 2" };
  const objects = Object.entries(names).map(([id, name]) => ({ ...object(id, null), name }));
  const props = { selected: ["stool"], onSelect: vi.fn(), onEdit: vi.fn(), disabled: false, mode: "Dress" as const };
  const rows = () => objects.map((o) => document.querySelector<HTMLElement>(`[data-object-row="${o.id}"]`)!);
  // Visible words must be the accessible name, with exactly one " · " turned into one space.
  const expectRows = (labels: string[]) => {
    expect(rows().map((r) => r.getAttribute("aria-label"))).toEqual(labels);
    for (const row of rows()) {
      const label = row.getAttribute("aria-label")!;
      expect(label.split(" · ").length).toBeLessThanOrEqual(2);
      expect(row.textContent).toBe(label.replace(" · ", " "));
    }
  };
  const view = (jobs: ReturnType<typeof job>[], renamed = objects) =>
    <Outliner {...props} scene={{ ...dressScene, objects: renamed }} jobs={jobs} />;
  const running = ["bar", "table", "stool", "lamp"].map((id) => job(`r-${id}`, id, { status: "running", progress: 40 }));
  const { rerender } = render(view(running));
  expectRows(["Bar counter. · generating 40%", "Unnamed box · generating 40%", "failed stool · generating 40%", "طاولة 2 · generating 40%"]);
  const stool = screen.getByRole("button", { name: "failed stool · generating 40%" });
  stool.focus();

  const failed = ["bar", "table", "stool", "lamp"].map((id) => job(`f-${id}`, id, { status: "failed", error: "Fixture failure" }));
  rerender(view(failed));
  expectRows(["Bar counter. · failed", "Unnamed box · failed", "failed stool · failed", "طاولة 2 · failed"]);
  // A status change re-labels the same row: focus and selection stay on it.
  expect(document.activeElement).toBe(stool);
  expect(stool.getAttribute("aria-pressed")).toBe("true");

  rerender(view([]));
  expectRows(["Bar counter.", "Unnamed box", "failed stool", "طاولة 2"]);
  expect(document.activeElement).toBe(stool);

  // An Inspector rename that is undone renders the original row again.
  const renamed = objects.map((o) => (o.id === "stool" ? { ...o, name: "Stool renamed" } : o));
  rerender(view(failed, renamed));
  expectRows(["Bar counter. · failed", "Unnamed box · failed", "Stool renamed · failed", "طاولة 2 · failed"]);
  rerender(view(failed));
  expectRows(["Bar counter. · failed", "Unnamed box · failed", "failed stool · failed", "طاولة 2 · failed"]);
  expect(document.activeElement).toBe(stool);
});
