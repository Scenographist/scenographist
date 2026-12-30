import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, expect, it, vi } from "vitest";
import { type Scene, type SceneObject, type SceneOp } from "@shared/scene";
import { newWorldObject } from "@shared/world";
import { useShortcuts } from "@/lib/shortcuts";
import { Inspector } from "./inspector";
import { Outliner } from "./outliner";
import { Guided, guidedTools } from "./guided-studio.fixture";
import { GuidedStudio } from "./guided-studio";
import type { PrecisionAt } from "./precision-panel";

// Precision with the real outliner and inspector in it, as the page puts them there.
const viewports: { onUnavailable?: (lost: boolean) => void; isolatedId?: string | null }[] = [];
vi.mock("./viewport", () => ({ Viewport: (props: (typeof viewports)[number]) => { viewports.push(props); return null; } }));
const object = (id: string, extra: Partial<SceneObject> = {}): SceneObject => ({
  id, parentId: null, name: id, group: "set", role: "", kind: "box", params: {},
  position: { x: 0, y: 0.25, z: 0 }, size: { width: 3, height: 0.5, depth: 0.6 }, rotation: { x: 0, y: 0, z: 0 },
  status: "draft", provenance: "exact", asset: null, material: null, notes: null, visible: true, locked: false, ...extra,
});
const bounds = { width: 24, depth: 18, height: 6 };
const world = { ...newWorldObject("world", bounds), provenance: "exact" } as SceneObject;
const scene: Scene = { id: "scene", projectId: "project", title: "Quay", discipline: "stage", revision: 3, settings: {}, bounds,
  objects: [object("Wall"), object("Opening", { parentId: "Wall" }), world, object("Bar 2", { kind: "lighting_position", group: "lights", position: { x: 0, y: 8, z: 0 } })] };
afterEach(() => { cleanup(); viewports.length = 0; });

function show(options: { selected?: string[]; precision?: PrecisionAt; mobile?: boolean; isolated?: string } = {}) {
  const edits: SceneOp[][] = [], tools = guidedTools(), setSelected = vi.fn(), onWorkspace = vi.fn(), onIsolate = vi.fn(), selected = options.selected ?? [];
  const chosen = scene.objects.filter((o) => selected.includes(o.id)), onEdit = (ops: SceneOp[]) => edits.push(ops);
  const props = {
    scene, selected, tool: "select" as const, mobile: options.mobile ?? false, onSelect: vi.fn(), setSelected, onEdit, disabled: false, assetUrl: (key: string) => key,
    history: { pending: false, canUndo: false, canRedo: false, undo: async () => {}, redo: async () => {} }, connection: "live", view: "perspective" as const,
    onViewChange: vi.fn(), onCamera: vi.fn(), onWorkspace, onNext: vi.fn(), tools, placeKeyAvailable: true, guidedRef: { current: null }, precision: options.precision,
    parts: { isolated: options.isolated ?? null, hovered: null, explode: 0, onIsolate, onExplode: vi.fn() },
    panels: {
      groups: <Outliner scene={scene} selected={selected} onSelect={vi.fn()} onEdit={onEdit} disabled={false} />,
      fields: (active: boolean) => <Inspector active={active} scene={scene} object={chosen[0]} selection={chosen} onEdit={onEdit} disabled={false} />,
      keepFields: false, units: <label>Display units<select /></label>, siteCount: 0,
    },
  };
  const client = new QueryClient({ defaultOptions: { queries: { queryFn: async () => [], retry: false } } });
  const view = render(<Guided {...props} />, { wrapper: ({ children }) => <QueryClientProvider client={client}>{children}</QueryClientProvider> });
  return { ...view, props, edits, tools, setSelected, onWorkspace, onIsolate };
}
const row = (name: string) => screen.getByRole("button", { name: new RegExp(`^${name}`) });
const rows = ["From the site", "Objects and layers", "All fields", "What a visitor sees"];

it("opens one row at a time, and each has what it names", () => {
  show({ selected: ["Opening"], precision: { at: "top" } });
  const seen: Record<string, () => unknown> = {
    "From the site": () => screen.getByText(/Nothing measured or noted/),
    "Objects and layers": () => [screen.getByRole("listbox", { name: "Scene objects" }), screen.getByRole("navigation", { name: "Scene outliner" })],
    "All fields": () => screen.getByLabelText("rotation y"),
    "What a visitor sees": () => screen.getByRole("button", { name: "Walk in at eye height" }),
  };
  for (const name of rows) {
    fireEvent.click(row(name));
    expect(rows.filter((other) => row(other).getAttribute("aria-expanded") === "true")).toEqual([name]);
    expect(seen[name]()).toBeTruthy();
  }
  fireEvent.click(row(rows[3]));
  expect(rows.filter((other) => row(other).getAttribute("aria-expanded") === "true")).toEqual([]);
  expect(screen.getByText(/in Wall · at/)).toBeTruthy();
});

it("reaches every other tool, each on its own place", () => {
  const { tools, onWorkspace } = show({ precision: { at: "top" } });
  for (const [name, run, ...args] of [
    ["Takes and history", tools.onTakes], ["Export", tools.onExport], ["Build sheet", tools.onBuildSheet], ["Field mode", tools.onField], ["New scene", tools.onNewScene],
    ["Dress mode", tools.onMode, "Dress"], ["Light mode", tools.onMode, "Light"], ["Camera shots", tools.onMode, "Shoot"], ["Rehearsal", tools.onRehearse], ["Draw", tools.onDraw],
    ["Console", tools.onDock, "Console"], ["Scene JSON", tools.onDock, "Scene"], ["Full workspace", onWorkspace, "advanced"],
  ] as const) {
    fireEvent.click(row(name));
    expect(run, name).toHaveBeenLastCalledWith(...(args.length ? args : [expect.anything()]));
  }
  expect(screen.getByLabelText("Display units")).toBeTruthy();
});

it("shows a World and its fields without a second owner for any key", () => {
  let commands: ReturnType<typeof useShortcuts> = [];
  function Probe() { commands = useShortcuts(); return null; }
  render(<Probe />);
  show({ selected: ["world"], precision: { at: "fields" } });
  const keys = commands.map((c) => c.key).filter(Boolean);
  expect(new Set(keys).size).toBe(keys.length);
  expect(screen.queryByLabelText("Width")).toBeNull();
});

it("says which rigging is outside the playing area, and selects it", () => {
  const { setSelected } = show({ precision: { at: "top" } });
  expect(screen.getByTestId("precision-problem").textContent).toContain("Outside the playing area: Bar 2 (2.25 m above).");
  fireEvent.click(screen.getByRole("button", { name: "Show it" }));
  expect(setSelected).toHaveBeenCalledWith(["Bar 2"]);
});

it("moves by the chosen arrow step, and by a metre with Shift", () => {
  const { edits } = show({ selected: ["Opening"], precision: { at: "top" } });
  fireEvent.change(screen.getByLabelText("Arrow step"), { target: { value: "0.01" } });
  fireEvent.keyDown(screen.getByRole("button", { name: "Move right 10 mm" }), { key: "ArrowRight" });
  fireEvent.keyDown(screen.getByRole("button", { name: "Move right 10 mm" }), { key: "ArrowLeft", shiftKey: true });
  expect(edits.map(([op]) => op.type === "move" && op.position.x)).toEqual([0.01, -1]);
  fireEvent.click(screen.getByLabelText("Lock size and position"));
  expect(edits.at(-1)).toEqual([{ type: "set locked", id: "Opening", locked: true }]);
});

it("closes with Escape and gives the focus back, but not from a field in a row, nor with a typed size", () => {
  show({ selected: ["Opening"] });
  const open = screen.getByRole("button", { name: "Precision" });
  open.focus();
  vi.useFakeTimers();
  try {
    fireEvent.click(open);
    expect(document.activeElement).toBe(screen.getByRole("heading", { name: "Precision" }));
    fireEvent.click(row("Objects and layers"));
    fireEvent.keyDown(screen.getByLabelText("Find objects by name"), { key: "Escape" });
    const width = screen.getByLabelText("Width") as HTMLInputElement;
    width.focus();
    fireEvent.change(width, { target: { value: "4" } });
    fireEvent.keyDown(width, { key: "Escape" });
    expect([width.value, !!screen.queryByRole("complementary", { name: "Precision" })]).toEqual(["3", true]);
    fireEvent.keyDown(row("Objects and layers"), { key: "Escape" });
    vi.runAllTimers();
  } finally { vi.useRealTimers(); }
  expect(screen.queryByRole("complementary", { name: "Precision" })).toBeNull();
  expect(document.activeElement).toBe(open);
});

it("opens at the object list when 3D is lost, and leaves the focus where it was", () => {
  show();
  const share = screen.getByRole("button", { name: "Share" });
  share.focus();
  act(() => viewports.at(-1)!.onUnavailable!(true));
  expect(screen.getByRole("listbox", { name: "Scene objects" })).toBeTruthy();
  expect(document.activeElement).toBe(share);
  expect((screen.getByRole("button", { name: "Visitor" }) as HTMLButtonElement).disabled).toBe(true);
  expect(screen.getByText("Visitor needs the 3D view")).toBeTruthy();
});

it("draws part view with its way out, on a wide screen and on a phone", () => {
  for (const mobile of [false, true]) {
    const { onIsolate } = show({ isolated: "Wall", mobile });
    expect(viewports.at(-1)!.isolatedId).toBe("Wall");
    fireEvent.click(screen.getByRole("button", { name: "Exit part view" }));
    expect(onIsolate).toHaveBeenCalledWith(null);
    cleanup();
  }
});

it("has the same rows and tools in a phone's Scene tools, with Measure, Note and Share", () => {
  const { tools, onWorkspace, setSelected } = show({ mobile: true, selected: ["Opening"] });
  const open = () => { if (!screen.queryByRole("region", { name: "Scene tools" })) fireEvent.click(screen.getByRole("button", { name: "Scene tools" })); };
  open();
  const seen: Record<string, () => unknown> = {
    "From the site": () => screen.getByText(/Nothing measured or noted/),
    "Groups, hide and lock": () => screen.getByRole("navigation", { name: "Scene outliner" }),
    "All fields": () => screen.getByLabelText("rotation y"),
    "What a visitor sees": () => screen.getByRole("button", { name: "Walk in at eye height" }),
  };
  for (const name of Object.keys(seen)) {
    fireEvent.click(row(name));
    expect(row(name).getAttribute("aria-expanded")).toBe("true");
    expect(seen[name]()).toBeTruthy();
  }
  expect(screen.getByLabelText("Display units")).toBeTruthy();
  for (const [name, run, ...args] of [
    ["Measure", tools.onMeasure], ["Note", tools.onNote], ["Share", tools.onShare], ["Takes and history", tools.onTakes], ["Export", tools.onExport], ["Build sheet", tools.onBuildSheet],
    ["Field mode", tools.onField], ["New scene", tools.onNewScene], ["Dress mode", tools.onMode, "Dress"], ["Light mode", tools.onMode, "Light"], ["Camera shots", tools.onMode, "Shoot"],
    ["Rehearsal", tools.onRehearse], ["Draw", tools.onDraw], ["Console", tools.onDock, "Console"], ["Scene JSON", tools.onDock, "Scene"], ["Full workspace", onWorkspace, "advanced"],
  ] as const) {
    fireEvent.click(row(name));
    expect(run, name).toHaveBeenCalledTimes(name === "Light mode" ? 2 : name === "Camera shots" ? 3 : name === "Scene JSON" ? 2 : 1);
    if (args.length) expect(run, name).toHaveBeenLastCalledWith(...args);
  }
  fireEvent.click(screen.getByRole("button", { name: "Show it" }));
  expect(setSelected).toHaveBeenCalledWith(["Bar 2"]);
  expect(screen.queryByRole("region", { name: "Scene tools" })).toBeNull();
});

it("opens the row that O or I asks for in a phone's Scene tools, and no sheet by itself", () => {
  const { props } = show({ mobile: true, selected: ["Opening"], precision: { at: "top" } });
  expect(screen.queryByRole("region", { name: "Scene tools" })).toBeNull();
  cleanup();
  const asked = vi.fn(), at = (precision: PrecisionAt | null) => <QueryClientProvider client={new QueryClient()}><GuidedStudio {...props} precision={precision} onPrecision={asked} /></QueryClientProvider>;
  const { rerender } = render(at(null));
  rerender(at({ at: "fields" }));
  expect(asked).toHaveBeenLastCalledWith(null);
  expect(document.activeElement).toBe(row("All fields"));
  expect(row("All fields").getAttribute("aria-expanded")).toBe("true");
  // Esc in one of its fields keeps the sheet.
  fireEvent.keyDown(screen.getByLabelText("rotation y"), { key: "Escape" });
  expect(screen.getByRole("region", { name: "Scene tools" })).toBeTruthy();
});

it("keeps what is typed in a row when a tablet is turned, with the row open and the focus in it, both ways", () => {
  const { props, edits, rerender } = show({ selected: ["Opening"], precision: { at: "fields" } });
  const name = screen.getByLabelText("Name") as HTMLInputElement;
  name.focus();
  name.value = "Doorway";
  for (const mobile of [true, false, true]) {
    rerender(<Guided {...props} mobile={mobile} />);
    expect(screen.getByLabelText("Name")).toBe(name);
    expect([name.value, document.activeElement === name, !!name.closest("[hidden]")]).toEqual(["Doorway", true, false]);
    expect(!!screen.queryByRole("region", { name: "Scene tools" })).toBe(mobile);
  }
  expect(edits).toEqual([]);
  act(() => name.blur());
  expect(edits).toEqual([[{ type: "rename", id: "Opening", name: "Doorway" }]]);
});
