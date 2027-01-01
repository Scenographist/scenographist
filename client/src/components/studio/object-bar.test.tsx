import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useRef, useState } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { applyOps, blockoutSettings, type Scene, type SceneObject, type SceneOp } from "@shared/scene";
import { useShortcuts } from "@/lib/shortcuts";
import { Guided, guidedTools } from "./guided-studio.fixture";

// The bar a selected object has on the scene (a wide screen), drawn by the simple Studio itself.
const drawn: { focusIds?: string[]; names?: { objectId?: string }[] }[] = [];
vi.mock("./viewport", () => ({ Viewport: (props: (typeof drawn)[number]) => { drawn.push(props); return null; } }));
const object = (id: string, extra: Partial<SceneObject> = {}): SceneObject => ({
  id, parentId: null, name: id, group: "set", role: "", kind: "box", params: {},
  position: { x: 0, y: 1.25, z: 0 }, size: { width: 3, height: 0.5, depth: 0.6 }, rotation: { x: 0, y: 0, z: 0 },
  status: "draft", provenance: "exact", asset: null, material: null, notes: null, visible: true, locked: false, ...extra,
});
const scene = (objects: SceneObject[], settings: Scene["settings"] = {}): Scene => ({
  id: "scene", projectId: "project", title: "Quay", discipline: "stage", revision: 3, settings, bounds: { width: 24, depth: 18, height: 12 }, objects,
});
afterEach(() => { cleanup(); drawn.length = 0; });

function show(objects: SceneObject[], selected: string[], settings?: Scene["settings"]) {
  const edits: SceneOp[][] = [], setSelected = vi.fn();
  const props = {
    scene: scene(objects, settings), selected, tool: "select" as const, mobile: false, onSelect: vi.fn(), setSelected, onEdit: (ops: SceneOp[]) => edits.push(ops),
    disabled: false, assetUrl: (key: string) => key, history: { pending: false, canUndo: false, canRedo: false, undo: async () => {}, redo: async () => {} },
    connection: "live", view: "plan" as const, onViewChange: vi.fn(), onCamera: vi.fn(), onWorkspace: vi.fn(), onNext: vi.fn(),
    tools: guidedTools(), placeKeyAvailable: true, guidedRef: { current: null },
  };
  return { ...render(<Guided {...props} />), props, edits, setSelected };
}
const field = (name: string) => screen.getByLabelText(name) as HTMLInputElement;
const note = () => screen.getByTestId("guided-size-note").textContent;

it("says what a typed size will do, saves it on Enter and keeps the old one on Escape", () => {
  const { edits } = show([object("Bench")], ["Bench"]);
  expect(screen.getByRole("toolbar", { name: "Bench" }).textContent).toContain("draft");
  field("Width").focus();
  fireEvent.change(field("Width"), { target: { value: "3.2" } });
  expect(note()).toBe("Width 3.00 m → 3.20 m. Enter sets it. Escape keeps 3.00 m.");
  fireEvent.change(field("Width"), { target: { value: "wide" } });
  expect(note()).toBe("Width is not a length yet. Escape keeps 3.00 m.");
  fireEvent.keyDown(field("Width"), { key: "Escape" });
  expect([field("Width").value, note(), edits]).toEqual(["3", "", []]);
  field("Width").focus();
  fireEvent.change(field("Width"), { target: { value: "3.2" } });
  fireEvent.keyDown(field("Width"), { key: "Enter" });
  expect(edits).toEqual([[{ type: "resize", id: "Bench", size: { width: 3.2, height: 0.5, depth: 0.6 } }]]);
  expect(note()).toBe("");
});

it("moves an object to a height from the floor in one edit, and does not offer it for a tilted one", () => {
  const turned = object("Bench", { rotation: { x: 0, y: 30, z: 0 } }), { edits, unmount } = show([turned], ["Bench"]);
  expect(field("From floor").value).toBe("1");
  fireEvent.change(field("From floor"), { target: { value: "0.3" } });
  fireEvent.blur(field("From floor"));
  expect(edits).toEqual([[{ type: "move", id: "Bench", position: { x: 0, y: 0.55, z: 0 } }]]);
  const [moved] = applyOps(scene([turned]), edits[0]).objects;
  expect(moved.position.y - moved.size.height / 2).toBeCloseTo(0.3, 9);
  unmount();
  show([object("Bench", { rotation: { x: 20, y: 0, z: 0 } })], ["Bench"]);
  expect(field("Height")).toBeTruthy();
  expect(screen.queryByLabelText("From floor")).toBeNull();
});

it("locks and unlocks, and says why a locked object's size is off", () => {
  const { edits, unmount } = show([object("Bench")], ["Bench"]);
  fireEvent.click(screen.getByRole("button", { name: "Lock" }));
  expect(edits).toEqual([[{ type: "set locked", id: "Bench", locked: true }]]);
  unmount();
  const locked = show([object("Bench", { locked: true })], ["Bench"]);
  expect(field("Width").matches(":disabled")).toBe(true);
  expect((screen.getByRole("button", { name: /^Place/ }) as HTMLButtonElement).disabled).toBe(true);
  expect(note()).toBe("Locked. Unlock it to change its size or place.");
  fireEvent.click(screen.getByRole("button", { name: "Lock", pressed: true }));
  expect(locked.edits).toEqual([[{ type: "set locked", id: "Bench", locked: false }]]);
});

it("takes Lock and Place while the last size saves, but not while edits are held for another account", () => {
  const { edits, props, rerender } = show([object("Bench")], ["Bench"]);
  const press = () => { for (const name of [/^Place/, /^Lock/]) fireEvent.click(screen.getByRole("button", { name })); };
  rerender(<Guided {...props} disabled history={{ ...props.history, pending: true, unsaved: "account" }} />);
  press();
  expect([edits, screen.queryByText(/^Placing/)]).toEqual([[], null]);
  rerender(<Guided {...props} disabled history={{ ...props.history, pending: true }} />);
  press();
  expect(edits).toEqual([[{ type: "set locked", id: "Bench", locked: true }]]);
  expect(screen.getByText(/^Placing Bench/)).toBeTruthy();
});

it("says once, in the bar's own line, that a typed size cannot be saved", () => {
  const { edits } = show([object("Bench")], ["Bench"]);
  field("Width").focus();
  fireEvent.change(field("Width"), { target: { value: "0" } });
  fireEvent.blur(field("Width"));
  expect([note(), edits, screen.queryByRole("alert")]).toEqual(["Width must be more than 0. Escape keeps 3.00 m.", [], null]);
  expect(field("Width").getAttribute("aria-invalid")).toBe("true");
  expect(document.getElementById(field("Width").getAttribute("aria-describedby")!)!.textContent).toBe(note());
});

it("explains a structure lock, which this bar cannot take off", () => {
  show([object("Bench")], ["Bench"], { blockout: { ...blockoutSettings({ settings: {} }), structureLocked: true } });
  expect(field("Width").matches(":disabled")).toBe(true);
  expect(note()).toContain("The structure is locked. Unlock it in the full workspace");
});

it("offers several objects together, and a part its own fields, without a size of their own", () => {
  const { setSelected, unmount } = show([object("Bench"), object("Case")], ["Bench", "Case"]);
  expect(screen.queryByLabelText("Width")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Clear" }));
  expect(setSelected).toHaveBeenCalledWith([]);
  fireEvent.click(screen.getByRole("button", { name: "Edit together" }));
  expect(screen.getByRole("button", { name: /^All fields/ }).getAttribute("aria-expanded")).toBe("true");
  unmount();
  show([object("Bench"), object("leg", { kind: "part", parentId: "Bench", params: { name: "Left leg", meshRef: null, confidence: null } })], ["leg"]);
  expect(screen.getByRole("toolbar", { name: "Left leg" })).toBeTruthy();
  expect(screen.queryByLabelText("Width")).toBeNull();
});

it("goes to Width with its key, and gives the focus back to More when Precision closes", () => {
  let commands: ReturnType<typeof useShortcuts> = [];
  function Probe() { commands = useShortcuts(); return null; }
  render(<Probe />);
  show([object("Bench")], ["Bench"]);
  const adjust = () => act(() => commands.find((c) => c.id === "studio-guided-adjust")!.run());
  adjust();
  expect(document.activeElement).toBe(field("Width"));
  vi.useFakeTimers();
  try {
    fireEvent.click(screen.getByRole("button", { name: "More" }));
    // One set of fields at a time.
    expect(screen.queryByRole("toolbar", { name: "Bench" })).toBeNull();
    expect(screen.getAllByLabelText("Width")).toHaveLength(1);
    adjust();
    expect(document.activeElement).toBe(field("Width"));
    fireEvent.click(screen.getByRole("button", { name: "Close Precision" }));
    vi.runAllTimers();
  } finally { vi.useRealTimers(); }
  expect(document.activeElement).toBe(screen.getByRole("button", { name: "More" }));
});

/** The bar with the page around it: what is edited is in the scene, and can be refused or undone. */
function Page({ objects, start, edits, selections, mobile = false }: { objects: SceneObject[]; start: string[]; edits: SceneOp[][]; selections?: string[][]; mobile?: boolean }) {
  const [now, setNow] = useState(() => scene(objects)), [selected, setSelected] = useState(start), before = useRef<Scene[]>([]);
  return <>
    <button onClick={() => setNow(before.current.pop()!)}>Take it back</button>
    <Guided scene={now} selected={selected} tool="select" mobile={mobile} onSelect={(id) => setSelected([id])} setSelected={(ids) => { selections?.push(ids); setSelected(ids); }}
      onEdit={(ops) => { edits.push(ops); void Promise.resolve().then(() => { before.current.push(now); setNow({ ...applyOps(now, ops), revision: now.revision + 1 }); }); }}
      disabled={false} assetUrl={(key) => key} history={{ pending: false, canUndo: false, canRedo: false, undo: async () => {}, redo: async () => {} }} connection="live" view="perspective" onViewChange={() => {}} onCamera={() => {}}
      onWorkspace={() => {}} onNext={() => {}} tools={guidedTools()} placeKeyAvailable guidedRef={{ current: null }} />
  </>;
}
const press = async (name: string | RegExp) => { await act(async () => { fireEvent.click(screen.getByRole("button", { name })); }); };

it("duplicates with one added object, selects the copy with the focus still on the button, and goes back to the original with it", async () => {
  const edits: SceneOp[][] = [];
  render(<Page objects={[object("Bench")]} start={["Bench"]} edits={edits} />);
  const button = screen.getByRole("button", { name: "Duplicate" });
  button.focus();
  await press("Duplicate");
  expect(edits).toHaveLength(1);
  expect(edits[0]).toMatchObject([{ type: "add", object: { name: "Bench 2" } }]);
  expect(screen.getByRole("toolbar", { name: "Bench 2" }).contains(document.activeElement)).toBe(true);
  expect(document.activeElement).toBe(button);
  expect(screen.getByTestId("guided-announcer").textContent).toBe("Bench 2 added beside Bench, and selected.");
  // Undone, or refused by the server.
  await press("Take it back");
  expect(screen.getByRole("toolbar", { name: "Bench" })).toBeTruthy();
});

it.each([false, true])("hands the focus on when the copy has no Duplicate of its own (phone: %s)", async (mobile) => {
  const wall = object("Wall", { kind: "wall", size: { width: 3, height: 3, depth: 0.2 }, position: { x: 0, y: 1.5, z: 0 } });
  const door = object("Door", { kind: "opening", parentId: "Wall", params: { type: "door" }, size: { width: 1, height: 2, depth: 0.3 }, position: { x: -0.9, y: 1, z: 0 } });
  render(<Page objects={[wall, door]} start={["Door"]} edits={[]} mobile={mobile} />);
  if (mobile) await press("Scene tools");
  screen.getByRole("button", { name: "Duplicate" }).focus();
  await press("Duplicate");
  await act(() => new Promise<void>((done) => requestAnimationFrame(() => done())));
  expect(screen.queryByRole("button", { name: "Duplicate" })).toBeNull();
  expect(screen.getByRole(mobile ? "group" : "toolbar", { name: "Door 2" }).contains(document.activeElement)).toBe(true);
});

it("has no Duplicate for what it cannot copy whole, and no way to show a world alone", () => {
  const offered = (o: SceneObject, others: SceneObject[] = []) => {
    const { unmount } = show([o, ...others], [o.id]), found = [screen.queryByRole("button", { name: "Duplicate" }), screen.queryByRole("button", { name: "Show only this" })].map(Boolean);
    unmount();
    return found;
  };
  expect(offered(object("Bench"))).toEqual([true, true]);
  expect(offered(object("Bench", { locked: true }))).toEqual([false, true]);
  expect(offered(object("Bench", { asset: "a.glb" }))).toEqual([false, true]);
  expect(offered(object("Bench"), [object("Lamp", { parentId: "Bench" })])).toEqual([false, true]);
  expect(offered(object("Bench", { visible: false }))).toEqual([true, false]);
  expect(offered(object("Sky", { kind: "world" }))).toEqual([false, false]);
});

it("draws only the selection on this screen, says so, and sends nothing", async () => {
  const edits: SceneOp[][] = [], selections: string[][] = [];
  render(<Page objects={[object("Bench"), object("Case", { position: { x: 5, y: 1.25, z: 0 } })]} start={["Bench"]} edits={edits} selections={selections} />);
  expect(drawn.at(-1)!.focusIds).toBeUndefined();
  await press("Show only this");
  expect(screen.getByRole("button", { name: "Show only this", pressed: true })).toBeTruthy();
  expect(drawn.at(-1)!.focusIds).toEqual(["Bench"]);
  expect(drawn.at(-1)!.names?.map((n) => n.objectId)).toEqual(["Bench"]);
  expect(screen.getByRole("group", { name: "Only the selection is drawn" }).textContent).toContain("Only Bench shown");
  // A walk is through the whole scene.
  await press("Visitor");
  expect(drawn.at(-1)!.focusIds).toBeUndefined();
  await press("Stop walking");
  await press("Show all");
  expect([drawn.at(-1)!.focusIds, screen.queryByRole("group", { name: "Only the selection is drawn" })]).toEqual([undefined, null]);
  expect([edits, selections]).toEqual([[], []]);
});

it("ends with the selection", async () => {
  const { props, rerender } = show([object("Bench"), object("Case", { position: { x: 5, y: 1.25, z: 0 } })], ["Bench", "Case"]);
  const at = (selected: string[]) => rerender(<Guided {...props} selected={selected} />);
  await press("Show only these");
  expect(drawn.at(-1)!.focusIds).toEqual(["Bench", "Case"]);
  at(["Case"]);
  expect(drawn.at(-1)!.focusIds).toEqual(["Case"]);
  at([]);
  at(["Bench"]);
  expect(drawn.at(-1)!.focusIds).toBeUndefined();
});

it("has both in a phone's Scene tools, for one object or several", async () => {
  const edits: SceneOp[][] = [], { unmount } = render(<Page objects={[object("Bench")]} start={["Bench"]} edits={edits} mobile />);
  await press("Scene tools");
  await press("Show only this");
  await press("Duplicate");
  expect(screen.getByRole("group", { name: "Bench 2" }).contains(screen.getByRole("button", { name: "Duplicate" }))).toBe(true);
  expect(drawn.at(-1)!.focusIds).toEqual([(edits[0][0] as Extract<SceneOp, { type: "add" }>).object.id]);
  unmount();
  render(<Page objects={[object("Bench"), object("Case", { position: { x: 5, y: 1.25, z: 0 } })]} start={["Bench", "Case"]} edits={[]} mobile />);
  await press("Scene tools");
  await press("Show only these");
  expect(drawn.at(-1)!.focusIds).toEqual(["Bench", "Case"]);
});
