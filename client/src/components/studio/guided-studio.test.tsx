import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useContext, useEffect, useState, type ReactNode } from "react";
import { afterEach, expect, it, vi } from "vitest";
import type { Scene, SceneObject, SceneOp } from "@shared/scene";
import { handleShortcut, useShortcuts } from "@/lib/shortcuts";
import { AskShown } from "./ask-voice";
import { CommandRail, ProposalVisit } from "./command-rail";
import { type GuidedView, walkedScenes } from "./guided-studio";
import { Guided, guidedTools } from "./guided-studio.fixture";
import type { PrecisionAt } from "./precision-panel";
import type { ViewportExtras } from "./viewport";
import { viewportBridge } from "./viewport-bridge";
import {
  STUDIO_WORKSPACE_KEY,
  guidedNextAction,
  movedToSimple,
  nudge,
  readStudioWorkspace,
  requestedStudioWorkspace,
  storeStudioWorkspace,
} from "./guided-model";

// WebGL is not available here; the stand-in records what Guided hands it.
const viewports: { view?: string; onPlanPoint?: (point: { x: number; z: number }) => void; onCamera?: unknown; goTo?: unknown; extras?: unknown; onSelect?: (id: string, extend: boolean) => void; scene?: Scene; onEdit?: unknown; selected?: string[] }[] = [];
vi.mock("./viewport", () => ({
  Viewport: (props: (typeof viewports)[number]) => {
    viewports.push(props);
    return props.onPlanPoint ? <button onClick={() => props.onPlanPoint?.({ x: 2, z: -1 })}>Click plan</button> : null;
  },
}));

const object = (id: string, extra: Partial<SceneObject> = {}): SceneObject => ({
  id, parentId: null, name: id, group: "set", role: "", kind: "box", params: {},
  position: { x: 0, y: 0.25, z: 3 }, size: { width: 3, height: 0.5, depth: 0.6 },
  rotation: { x: 0, y: 0, z: 0 }, status: "draft", provenance: "exact",
  asset: null, material: null, notes: null, visible: true, locked: false, ...extra,
});
const scene = (objects: SceneObject[], discipline: Scene["discipline"] = "stage"): Scene => ({
  id: "scene", projectId: "project", title: "Orbital Opera, main stage", discipline, revision: 3,
  settings: {}, bounds: { width: 24, depth: 18, height: 12 }, objects,
});
afterEach(() => {
  walkedScenes.clear();
  cleanup();
  vi.unstubAllGlobals();
  viewports.length = 0;
});

it("starts new users in Guided and never overwrites a stored choice", () => {
  const store = new Map<string, string>();
  const storage = { getItem: (key: string) => store.get(key) ?? null, setItem: (key: string, value: string) => void store.set(key, value) };
  expect(readStudioWorkspace(storage)).toBe("guided");
  storeStudioWorkspace("advanced", storage);
  expect(store.get(STUDIO_WORKSPACE_KEY)).toBe("advanced");
  expect(readStudioWorkspace(storage)).toBe("advanced");
  expect(readStudioWorkspace({ getItem: () => "something else" })).toBe("guided");
  expect(readStudioWorkspace({ getItem: () => { throw new Error("blocked"); } })).toBe("guided");
  expect(() => storeStudioWorkspace("guided", { setItem: () => { throw new Error("blocked"); } })).not.toThrow();
});

it("opens an existing account in Guided too, unless it chose Advanced, and knows who had only Advanced", () => {
  const empty = { getItem: () => null }, blocked = { getItem: () => { throw new Error("blocked"); } };
  // The owner's decision: accounts created before Guided existed get it as well.
  for (const [created, storage] of [["2026-03-04 10:00:00", empty], ["2026-12-18T23:59:59Z", empty], ["2025-01-01 00:00:00", blocked]] as const) {
    expect(readStudioWorkspace(storage, created)).toBe("guided");
    expect(movedToSimple(created, storage)).toBe(true);
  }
  // Who chose, either way, has seen the switch; a new account never had only Advanced.
  for (const value of ["advanced", "guided"]) expect(movedToSimple("2025-01-01 00:00:00", { getItem: () => value })).toBe(false);
  for (const created of ["2026-12-19 00:00:00", null, "not a date"]) expect(movedToSimple(created, empty)).toBe(false);
  // Their stored Advanced is kept.
  expect(readStudioWorkspace({ getItem: () => "advanced" }, "2025-01-01 00:00:00")).toBe("advanced");
  // New accounts, and an unknown age, start in Guided.
  expect(readStudioWorkspace(empty, "2026-12-19 00:00:00")).toBe("guided");
  expect(readStudioWorkspace(empty, null)).toBe("guided");
  expect(readStudioWorkspace(empty, "not a date")).toBe("guided");
  // A stored choice always wins over the account's age.
  expect(readStudioWorkspace({ getItem: () => "guided" }, "2025-01-01 00:00:00")).toBe("guided");
  expect(readStudioWorkspace({ getItem: () => "advanced" }, "2026-12-19 12:00:00")).toBe("advanced");
});

it("opens a ?workspace= link in that workspace for the visit, without storing it", () => {
  expect(requestedStudioWorkspace("?workspace=advanced")).toBe("advanced");
  expect(requestedStudioWorkspace("field=1&workspace=guided")).toBe("guided");
  expect(requestedStudioWorkspace(new URLSearchParams({ workspace: "advanced" }))).toBe("advanced");
  // Absent or unknown values ask for nothing: the usual order applies.
  for (const search of ["", "?workspace=", "?workspace=Advanced", "?workspace=expert", undefined, null])
    expect(requestedStudioWorkspace(search)).toBeNull();
  const store = new Map<string, string>();
  const reads: string[] = [];
  const storage = { getItem: (key: string) => { reads.push(key); return store.get(key) ?? null; }, setItem: (key: string, value: string) => void store.set(key, value) };
  // The link wins over the new-account default and over a stored choice...
  expect(readStudioWorkspace(storage, "2026-12-19 12:00:00", "advanced")).toBe("advanced");
  storeStudioWorkspace("guided", storage);
  expect(readStudioWorkspace(storage, "2026-12-19 12:00:00", "advanced")).toBe("advanced");
  expect(readStudioWorkspace({ getItem: () => "advanced" }, "2025-01-01 00:00:00", "guided")).toBe("guided");
  // ...without reading or rewriting storage, so the next visit opens as before.
  expect(reads).toEqual([]);
  expect(store.get(STUDIO_WORKSPACE_KEY)).toBe("guided");
  expect(readStudioWorkspace(storage, "2026-12-19 12:00:00", null)).toBe("guided");
});

it("offers one contextual next action", () => {
  expect(guidedNextAction(scene([])).id).toBe("place");
  expect(guidedNextAction(scene([object("Part", { kind: "part" })])).id).toBe("place");
  expect(guidedNextAction(scene([object("Bench 2")], "game")).id).toBe("walk");
  expect(guidedNextAction(scene([object("Bench 2")]))).toMatchObject({ id: "walk", label: "Walk the stage" });
  expect(guidedNextAction(scene([object("Bench 2")]), { walked: true }).id).toBe("export");
  expect(guidedNextAction(scene([object("Bench 2")]), { canWalk: false }).id).toBe("export");
  expect(guidedNextAction(scene([object("Bench 2")], "interior")).id).toBe("export");
});

it("nudges in plan by 0.1 m, or 1.0 m with Shift", () => {
  const bench = object("Bench 2");
  expect(nudge(bench, "right")).toEqual({ x: 0.1, y: 0.25, z: 3 });
  expect(nudge(bench, "left", true)).toEqual({ x: -1, y: 0.25, z: 3 });
  expect(nudge(bench, "back")).toEqual({ x: 0, y: 0.25, z: 2.9 });
  expect(nudge(bench, "forward", true)).toEqual({ x: 0, y: 0.25, z: 4 });
});

function renderGuided(options: { objects?: SceneObject[]; selected?: string[]; view?: GuidedView; disabled?: boolean; goTo?: unknown; mobile?: boolean; precision?: PrecisionAt; ask?: ReactNode; extras?: ViewportExtras } = {}) {
  const edits: SceneOp[][] = [], selections: string[][] = [], views: GuidedView[] = [], workspaces: string[] = [], next: string[] = [];
  const ref = { current: null as HTMLButtonElement | null };
  const props = {
    scene: scene(options.objects ?? [object("Bench 1"), object("Bench 2", { position: { x: 1, y: 0.25, z: 3 } })]),
    selected: options.selected ?? [],
    tool: "select" as const,
    mobile: options.mobile ?? false,
    onSelect: (id: string) => selections.push([id]),
    setSelected: (ids: string[]) => selections.push(ids),
    onEdit: (ops: SceneOp[]) => edits.push(ops),
    disabled: options.disabled ?? false,
    assetUrl: (key: string) => key,
    history: { pending: false, canUndo: true, canRedo: false, undo: async () => {}, redo: async () => {} },
    connection: "live",
    view: options.view ?? ("perspective" as GuidedView),
    onViewChange: (view: GuidedView) => views.push(view),
    onCamera: () => {},
    goTo: options.goTo as never,
    onWorkspace: (value: string) => workspaces.push(value),
    onNext: (action: { id: string }) => next.push(action.id),
    tools: guidedTools(),
    placeKeyAvailable: true,
    guidedRef: ref,
    precision: options.precision,
    ask: options.ask,
    extras: options.extras,
  };
  const view = render(<Guided {...props} />);
  return { ...view, props, edits, selections, views, workspaces, next };
}

it("shows one view, the header and one next action, and keeps the rest in Precision", () => {
  const { next, props } = renderGuided();
  expect(screen.getByRole("heading", { name: "Orbital Opera, main stage" })).toBeTruthy();
  expect(viewports.at(-1)?.view).toBe("perspective");
  expect(screen.getByText(/All changes saved/)).toBeTruthy();
  expect(screen.queryByRole("tree")).toBeNull();
  // A stage is walked first; the handoff follows, and walking asks nothing of the page around it.
  fireEvent.click(screen.getByRole("button", { name: "Walk the stage" }));
  fireEvent.click(screen.getByRole("button", { name: "Stop walking" }));
  expect(next).toEqual([]);
  fireEvent.click(screen.getByRole("button", { name: "Export handoff" }));
  expect(next).toEqual(["export"]);
  fireEvent.click(screen.getByRole("button", { name: "Share" }));
  expect(props.tools.onShare).toHaveBeenCalledTimes(1);
  // Nothing lies over the scene until something is selected or asked for.
  expect(screen.queryByRole("listbox", { name: "Scene objects" })).toBeNull();
  expect(screen.getByTestId("guided-selection-bar").textContent).toBe("Nothing selected");
  const precision = screen.getByRole("button", { name: "Precision" });
  expect(precision.getAttribute("aria-expanded")).toBe("false");
  fireEvent.click(precision);
  const panel = screen.getByRole("complementary", { name: "Precision" });
  expect(document.activeElement).toBe(screen.getByRole("heading", { name: "Precision" }));
  fireEvent.keyDown(panel, { key: "Escape" });
  expect(screen.queryByRole("complementary", { name: "Precision" })).toBeNull();
});

it("closes a phone's Scene tools with Escape", () => {
  renderGuided({ mobile: true });
  fireEvent.click(screen.getByRole("button", { name: "Scene tools" }));
  const tools = screen.getByRole("region", { name: "Scene tools" });
  expect(tools.contains(document.activeElement)).toBe(true);
  fireEvent.keyDown(tools, { key: "Escape" });
  expect(screen.queryByRole("region", { name: "Scene tools" })).toBeNull();
});

it("has Ask in a sheet on a phone: it stays as it was while closed, and says that a proposal waits", () => {
  const askRef = { current: null as (() => void) | null };
  const { props, next, rerender } = renderGuided({ mobile: true, ask: <input aria-label="Command" /> });
  const show = (extra: object) => rerender(<Guided {...props} askRef={askRef} {...extra} />);
  const field = screen.getByLabelText("Command") as HTMLInputElement, seen = () => !field.closest("[hidden]");
  expect(seen()).toBe(false);
  fireEvent.click(screen.getByRole("button", { name: "Ask" }));
  expect([seen(), document.activeElement === field]).toEqual([true, true]);
  field.value = "lower the bench";
  fireEvent.keyDown(field, { key: "Escape" });
  show({ askWaiting: true });
  expect([seen(), field.isConnected, field.value]).toEqual([false, true, "lower the bench"]);
  expect(announced()).toBe("A proposal waits under Ask. Nothing has changed yet.");
  // A question or examples: nothing there can be applied, so it is not called a proposal.
  show({ askWaiting: "answer" });
  expect(announced()).toBe("An answer waits under Ask. Nothing has changed yet.");
  fireEvent.click(screen.getByRole("button", { name: "Ask · 1 waiting" }));
  expect(document.activeElement).toBe(screen.getByRole("heading", { name: "Ask for a change" }));
  // One sheet at a time, also from the page's C key; a pick on the scene opens nothing over Ask.
  show({ askWaiting: true, selected: ["Bench 2"] });
  expect(screen.queryByRole("complementary")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Adjust" }));
  expect([seen(), !!screen.queryByRole("complementary", { name: "Bench 2 size and position" })]).toEqual([false, true]);
  act(() => askRef.current!());
  expect([seen(), !!screen.queryByRole("complementary", { name: "Bench 2 size and position" })]).toEqual([true, false]);
  // The next action is at the top of Scene tools, and a walk leaves no way to Ask.
  fireEvent.click(screen.getByRole("button", { name: "Scene tools" }));
  expect(seen()).toBe(false);
  fireEvent.click(screen.getByRole("button", { name: "Walk the stage" }));
  expect(askRef.current).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Stop walking" }));
  expect(next).toEqual([]);
  // The same field goes on under the scene when a tablet is turned.
  show({ mobile: false });
  expect([seen(), field.isConnected, field.value]).toEqual([true, true, "lower the bench"]);
});

it("says on a phone that a request failed while Ask was closed, and why", () => {
  const { props, rerender } = renderGuided({ mobile: true, objects: [], ask: <input aria-label="Command" /> });
  const show = (extra: object) => rerender(<Guided {...props} {...extra} />);
  show({ askFailed: "The wall is locked.", askWaiting: true });
  expect(announced()).toBe("Ask failed. The wall is locked. Your text is kept under Ask.");
  // An empty scene's next action is in Scene tools while Ask has its place.
  fireEvent.click(screen.getByRole("button", { name: "Scene tools" }));
  expect(screen.getByRole("button", { name: "Place a platform" })).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Ask · failed" }));
  expect(document.activeElement).toBe(screen.getByRole("heading", { name: "Ask for a change" }));
  show({ askWaiting: true });
  expect(screen.getByRole("button", { name: "Ask · 1 waiting" })).toBeTruthy();
});

it("does not open the sizes behind a phone's open Ask when the selected object is tapped again", () => {
  const { selections } = renderGuided({ mobile: true, selected: ["Bench 2"], ask: <input aria-label="Command" /> });
  const tap = () => act(() => viewports.at(-1)!.onSelect!("Bench 2", false));
  const sizes = () => screen.queryByRole("complementary", { name: "Bench 2 size and position" });
  fireEvent.click(screen.getByRole("button", { name: "Ask" }));
  tap();
  fireEvent.click(screen.getByRole("button", { name: "Close" }));
  expect(sizes()).toBeNull();
  tap();
  expect([!!sizes(), selections.length]).toEqual([true, 2]);
});

it("goes on in Ask when a tablet is turned: its sheet opens, and the field keeps the focus and the caret", () => {
  const { props, rerender } = renderGuided({ ask: <input aria-label="Command" /> });
  const field = screen.getByLabelText("Command") as HTMLInputElement;
  field.focus();
  for (const mobile of [true, false, true]) {
    rerender(<Guided {...props} mobile={mobile} />);
    expect([document.activeElement === field, !!field.closest("[hidden]")]).toEqual([true, false]);
  }
});

it("keeps Place a platform on a phone with an empty scene, unless a proposal waits", () => {
  const { props, rerender } = renderGuided({ mobile: true, objects: [], ask: <input aria-label="Command" /> });
  expect(screen.getByRole("button", { name: "Place a platform" })).toBeTruthy();
  expect(screen.queryByRole("button", { name: /^Ask/ })).toBeNull();
  rerender(<Guided {...props} askWaiting />);
  expect(screen.getByRole("button", { name: "Ask · 1 waiting" })).toBeTruthy();
});

it("sets or puts back a typed size on a phone, whose number keys have no Enter or Escape", () => {
  const { edits } = renderGuided({ mobile: true, selected: ["Bench 2"] });
  fireEvent.click(screen.getByRole("button", { name: "Adjust" }));
  const width = () => screen.getByLabelText("Width") as HTMLInputElement;
  expect(width().inputMode).toBe("decimal");
  const type = (value: string) => { width().focus(); fireEvent.change(width(), { target: { value } }); };
  type("3,4");
  const back = screen.getByRole("button", { name: "Back to 3.00 m" });
  // The press does not leave the field first, which would save.
  expect(fireEvent.pointerDown(back)).toBe(false);
  fireEvent.click(back);
  expect([width().value, edits.length, screen.queryByRole("button", { name: /^Set width/ })]).toEqual(["3", 0, null]);
  type("3,4");
  fireEvent.click(screen.getByRole("button", { name: "Set width 3.40 m" }));
  expect(edits).toEqual([[{ type: "resize", id: "Bench 2", size: { width: 3.4, height: 0.5, depth: 0.6 } }]]);
  type("wide");
  expect((screen.getByRole("button", { name: "Not a length yet" }) as HTMLButtonElement).disabled).toBe(true);
});

it("gives a phone's bottom row to the keyboard, and takes it back with the page's height or once no field is in use", () => {
  const tall = window.innerHeight, height = (value: number) => act(() => { Object.defineProperty(window, "innerHeight", { value, configurable: true, writable: true }); window.dispatchEvent(new Event("resize")); });
  try {
    height(844);
    renderGuided({ mobile: true, selected: ["Bench 2"] });
    fireEvent.click(screen.getByRole("button", { name: "Adjust" }));
    const row = () => !!screen.queryByRole("navigation", { name: "Studio actions" });
    expect(row()).toBe(true);
    height(499);
    expect(row()).toBe(false);
    act(() => (document.activeElement as HTMLElement).blur());
    height(500);
    expect(row()).toBe(false);
    height(844);
    expect(row()).toBe(true);
    // Lower without a field in use, as a window is: it stays.
    height(499);
    expect(row()).toBe(true);
    // Beside another app the window stays low: the row is back a moment after the field is left, not under that press.
    height(844);
    vi.useFakeTimers();
    act(() => screen.getByLabelText("Width").focus());
    height(420);
    expect(row()).toBe(false);
    act(() => (document.activeElement as HTMLElement).blur());
    expect(row()).toBe(false);
    act(() => { vi.advanceTimersByTime(600); });
    expect(row()).toBe(true);
  } finally { vi.useRealTimers(); height(tall); }
});

it("has Front beside Plan and 3D: it only looks, and the camera of 3D is neither given nor reported", () => {
  const goTo = { position: { x: 1, y: 2, z: 3 }, target: { x: 0, y: 0, z: 0 }, key: "kept" };
  const { views, props, rerender, selections } = renderGuided({ goTo });
  expect(screen.getByRole("group", { name: "View" }).textContent).toBe("Plan3DFrontVisitor");
  fireEvent.click(screen.getByRole("button", { name: "Front" }));
  expect(views).toEqual(["front"]);
  rerender(<Guided {...props} view="front" />);
  expect(screen.getByRole("button", { name: "Front" }).getAttribute("aria-pressed")).toBe("true");
  expect(viewports.at(-1)).toMatchObject({ view: "front", goTo: undefined, onCamera: undefined });
  viewports.at(-1)!.onSelect!("Bench 1", false);
  expect(selections).toEqual([["Bench 1"]]);
  // A walk needs 3D, and comes back here.
  fireEvent.click(screen.getByRole("button", { name: "Visitor" }));
  rerender(<Guided {...props} view="perspective" />);
  fireEvent.click(screen.getByRole("button", { name: "Stop walking" }));
  expect(views).toEqual(["front", "perspective", "front"]);
  expect(announced()).toBe("Stopped walking. Front is open.");
  rerender(<Guided {...props} view="perspective" />);
  expect(viewports.at(-1)).toMatchObject({ goTo, onCamera: props.onCamera });
});

it("has Front in a phone's Scene tools, whose header has room for two views beside the selection", () => {
  const { views, props, rerender } = renderGuided({ mobile: true });
  expect(screen.getByRole("group", { name: "View" }).textContent).toBe("Plan3D");
  fireEvent.click(screen.getByRole("button", { name: "Scene tools" }));
  fireEvent.click(screen.getByRole("button", { name: "Front view" }));
  expect([views, screen.queryByRole("region", { name: "Scene tools" })]).toEqual([["front"], null]);
  rerender(<Guided {...props} view="front" />);
  expect(screen.getByRole("button", { name: "Front", pressed: true })).toBeTruthy();
});

it("says in every view that Ask is out of sight, which ends Voice: a closed sheet and a walk", () => {
  function Shown() { return <output>{String(useContext(AskShown))}</output>; }
  const { props, rerender } = renderGuided({ ask: <Shown /> }), shown = () => document.querySelector("output")!.textContent;
  expect(shown()).toBe("true");
  fireEvent.click(screen.getByRole("button", { name: "Visitor" }));
  expect(shown()).toBe("false");
  fireEvent.click(screen.getByRole("button", { name: "Stop walking" }));
  rerender(<Guided {...props} mobile />);
  expect(shown()).toBe("false");
  fireEvent.click(screen.getByRole("button", { name: "Ask" }));
  expect(shown()).toBe("true");
  fireEvent.click(screen.getByRole("button", { name: "Close" }));
  expect(shown()).toBe("false");
});

it("walks inside Guided from Visitor: controls give way, Plan becomes 3D and stops the walk, nothing is edited", () => {
  const { edits, selections, views, next, props, rerender } = renderGuided({ view: "plan", selected: ["Bench 2"] });
  const walk = screen.getByRole("button", { name: "Visitor" }) as HTMLButtonElement;
  expect(walk.disabled).toBe(false);
  fireEvent.click(walk);
  expect(views).toEqual(["perspective"]);
  rerender(<Guided {...props} view="perspective" />);
  if (!screen.queryByRole("group", { name: "Walking the scene" })) throw new Error("the walk ended with the change of view");
  expect(viewportBridge.get().view).toMatchObject({ restore: true, position: { y: 1.6 } });
  expect(document.activeElement).toBe(screen.getByRole("button", { name: "Stop walking" }));
  expect(screen.queryByRole("toolbar", { name: "Scene controls" })).toBeNull();
  expect(screen.queryByTestId("guided-selection-bar")).toBeNull();
  fireEvent.keyDown(window, { key: "Escape" });
  expect(screen.queryByRole("group", { name: "Walking the scene" })).toBeNull();
  expect(viewportBridge.get().view).toBeNull();
  // It began in Plan, so it ends there, and says so.
  expect(views).toEqual(["perspective", "plan"]);
  expect(screen.getByTestId("guided-announcer").textContent).toBe("Stopped walking. Plan is as you left it.");
  expect(screen.getByRole("button", { name: "Export handoff" })).toBeTruthy();
  expect([edits, selections, next]).toEqual([[], [], []]);
});

it("only looks while walking: the canvas has no selection to drag or pick, and shortcuts of hidden controls do nothing", () => {
  const { views, props, rerender } = renderGuided({ selected: ["Bench 2"] });
  fireEvent.click(screen.getByRole("button", { name: "Walk the stage" }));
  expect(viewports.at(-1)).toMatchObject({ selected: [], onSelect: undefined, onEdit: undefined });
  for (const key of ["p", "X", "K", "N"]) fireEvent.keyDown(document.body, { key, shiftKey: key !== "p" });
  expect(views).toEqual([]);
  expect(screen.queryByRole("complementary", { name: "Precision" })).toBeNull();
  expect(screen.getByRole("group", { name: "Walking the scene" })).toBeTruthy();
  // Plan, chosen in the middle of a walk, ends it out loud.
  rerender(<Guided {...props} view="plan" />);
  expect(screen.queryByRole("group", { name: "Walking the scene" })).toBeNull();
  expect(screen.getByTestId("guided-announcer").textContent).toBe("Stopped walking. Plan is open.");
  expect(viewports.at(-1)).toMatchObject({ selected: ["Bench 2"] });
  // Coming back from Advanced or Field, the stage is still walked.
  cleanup();
  renderGuided();
  expect(screen.getByRole("button", { name: "Export handoff" })).toBeTruthy();
});

it("takes a step for a click with no pointer, as a screen reader sends", async () => {
  renderGuided();
  fireEvent.click(screen.getByRole("button", { name: "Walk the stage" }));
  const from = viewportBridge.get().view!.position.z;
  fireEvent.click(screen.getByRole("button", { name: "Walk forward" }));
  await waitFor(() => expect(viewportBridge.get().view!.position.z).toBeLessThan(from - 0.2));
  // One step, then still: two looks a moment apart agree, less than a metre on.
  let last = NaN;
  await waitFor(() => { const now = viewportBridge.get().view!.position.z, same = now === last; last = now; expect(same).toBe(true); }, { interval: 300, timeout: 4000 });
  // 1.4 m/s for a quarter of a second, however slow the frames were.
  expect(from - last).toBeCloseTo(0.35, 5);
});

it("says when there is nowhere to stand, closes with Escape, and does not count it as walked", () => {
  renderGuided({ objects: [object("Block", { kind: "box", position: { x: 0, y: 5, z: 0 }, size: { width: 500, height: 10, depth: 500 } })] });
  fireEvent.click(screen.getByRole("button", { name: "Walk the stage" }));
  expect(screen.getByRole("alert").textContent).toContain("no free place to stand");
  expect(screen.queryByRole("button", { name: "Walk forward" })).toBeNull();
  fireEvent.keyDown(window, { key: "Escape" });
  expect(screen.queryByRole("group", { name: "Walking the scene" })).toBeNull();
  expect(screen.getByRole("button", { name: "Walk the stage" })).toBeTruthy();
});

it("hands the kept camera only to 3D: Plan stays a north-up top view", () => {
  const goTo = { position: { x: 6, y: 3, z: 6 }, target: { x: 0, y: 0, z: 0 }, key: "layout-1" };
  renderGuided({ view: "plan", goTo });
  expect(viewports.at(-1)).toMatchObject({ view: "plan", goTo: undefined, onCamera: undefined });
  cleanup();
  renderGuided({ view: "perspective", goTo });
  expect(viewports.at(-1)).toMatchObject({ view: "perspective", goTo });
  expect(viewports.at(-1)?.onCamera).toBeTypeOf("function");
});

it("places a 0-credit platform in an empty scene and selects it", () => {
  const { edits, selections } = renderGuided({ objects: [] });
  fireEvent.click(screen.getByRole("button", { name: "Place a platform" }));
  const op = edits[0][0];
  expect(op.type).toBe("add");
  if (op.type === "add") {
    expect(op.object.kind).toBe("platform");
    expect(selections.at(-1)).toEqual([op.object.id]);
  }
});

it("keeps the scene in view after the first add on a phone, and Adjust opens the size sheet", () => {
  for (const mobile of [true, false]) {
    const { edits, props, rerender } = renderGuided({ objects: [], mobile });
    expect(screen.getByTestId("guided-selection-bar").textContent).toContain("Empty scene");
    fireEvent.click(screen.getByRole("button", { name: "Place a platform" }));
    const op = edits[0][0];
    if (op.type !== "add") throw new Error("expected an add");
    const added = op.object as SceneObject;
    // The selection can land a render before the object does.
    rerender(<Guided {...props} selected={[added.id]} />);
    rerender(<Guided {...props} selected={[added.id]} scene={scene([added])} />);
    const sheet = () => screen.queryByRole("complementary", { name: `${added.name} size and position` });
    expect(sheet()).toBeNull();
    // A wide screen has its bar on the scene.
    expect(!!screen.queryByRole("toolbar", { name: added.name })).toBe(!mobile);
    if (mobile) {
      expect(screen.getByTestId("guided-selection-bar").textContent).toContain(`Selected ${added.name}`);
      fireEvent.click(screen.getByRole("button", { name: "Adjust" }));
      expect(sheet()).toBeTruthy();
      expect(document.activeElement).toBe(screen.getByLabelText("Width"));
      // Undo then Redo brings it back without covering the scene; a later pick opens the sheet.
      rerender(<Guided {...props} selected={[added.id]} scene={scene([])} />);
      rerender(<Guided {...props} selected={[added.id]} scene={scene([added])} />);
      expect(sheet()).toBeNull();
      rerender(<Guided {...props} selected={[]} scene={scene([added])} />);
      rerender(<Guided {...props} selected={[added.id]} scene={scene([added])} />);
      expect(sheet()).toBeTruthy();
    }
    cleanup();
  }
});

it("says a held edit is not saved yet, on a phone and on a desktop", () => {
  for (const mobile of [true, false]) {
    const { props, rerender } = renderGuided({ mobile });
    expect(screen.getByTestId("guided-save-state").textContent).toContain("saved");
    rerender(<Guided {...props} history={{ ...props.history, unsaved: "offline" }} />);
    expect(screen.getByTestId("guided-save-state").textContent).toContain("Not saved yet");
    expect(screen.getByTestId("guided-save-state").textContent).not.toContain("All changes saved");
    cleanup();
  }
});

it("opens a phone's size sheet for a scene pick after an arrow key stayed on the selected row", () => {
  const { props, rerender } = renderGuided({ selected: ["Bench 1"], mobile: true });
  fireEvent.keyDown(screen.getByRole("option", { name: "Bench 1" }), { key: "Home" });
  rerender(<Guided {...props} selected={["Bench 1", "Bench 2"]} />);
  rerender(<Guided {...props} selected={["Bench 1"]} />);
  expect(screen.getByRole("complementary", { name: "Bench 1 size and position" })).toBeTruthy();
});

it("edits the selected bench's size, nudges it with arrow keys and places it from the plan", () => {
  const { edits, views, rerender, props } = renderGuided({ selected: ["Bench 2"], precision: { at: "top" } });
  const panel = panelOf();
  const length = screen.getByLabelText("Width") as HTMLInputElement;
  expect(length.value).toBe("3");
  fireEvent.change(length, { target: { value: "3.2" } });
  fireEvent.blur(length);
  expect(edits.at(-1)).toEqual([{ type: "resize", id: "Bench 2", size: { width: 3.2, height: 0.5, depth: 0.6 } }]);
  fireEvent.keyDown(screen.getByRole("button", { name: "Move right 0.1 m" }), { key: "ArrowRight" });
  expect(edits.at(-1)).toEqual([{ type: "move", id: "Bench 2", position: { x: 1.1, y: 0.25, z: 3 } }]);
  fireEvent.keyDown(screen.getByRole("button", { name: "Move right 0.1 m" }), { key: "ArrowUp", shiftKey: true });
  expect(edits.at(-1)).toEqual([{ type: "move", id: "Bench 2", position: { x: 1, y: 0.25, z: 2 } }]);
  fireEvent.click(screen.getByRole("button", { name: /^Place/ }));
  expect(views).toEqual(["plan"]);
  rerender(<Guided {...props} view="plan" />);
  fireEvent.click(screen.getByRole("button", { name: "Click plan" }));
  expect(edits.at(-1)).toEqual([{ type: "move", id: "Bench 2", position: { x: 2, y: 0.25, z: -1 } }]);
  expect(panel.isConnected).toBe(true);
});

it("keeps a locked object's controls disabled and says why", () => {
  renderGuided({ objects: [object("Bench 2", { locked: true })], selected: ["Bench 2"], precision: { at: "top" } });
  expect(screen.getByLabelText("Width").matches(":disabled")).toBe(true);
  expect(screen.getByText("Size · locked")).toBeTruthy();
  expect((screen.getByRole("button", { name: /^Place/ }) as HTMLButtonElement).disabled).toBe(true);
});

it("registers every Guided control in the command palette", () => {
  let commands: ReturnType<typeof useShortcuts> = [];
  function Probe() { commands = useShortcuts(); return null; }
  render(<Probe />);
  renderGuided({ selected: ["Bench 2"] });
  const keys = Object.fromEntries(commands.filter((c) => c.id.startsWith("studio-guided")).map((c) => [c.id, c.key]));
  expect(keys).toMatchObject({
    "studio-guided-view": "shift+x",
    "studio-guided-tools": "shift+k",
    "studio-guided-next": "shift+n",
    "studio-guided-adjust": "shift+i",
    "studio-guided-place": "p",
    "studio-guided-nudge-left": "",
  });
});

const panelOf = () => screen.getByRole("region", { name: "Bench 2 size and position" });
const announced = () => screen.getByTestId("guided-announcer").textContent;
const widened = (width: number, revision = 3): Scene => ({ ...scene([object("Bench 1"), object("Bench 2", { size: { width: 3, height: 0.5, depth: width } })]), revision });
function resize(value: string) {
  const depth = screen.getByLabelText("Depth");
  fireEvent.change(depth, { target: { value } });
  fireEvent.blur(depth);
}

it("renames in Precision with the scene's own rename rule, and Esc keeps the name", () => {
  const { edits, rerender, props } = renderGuided({ selected: ["Bench 2"], precision: { at: "top" } });
  fireEvent.click(screen.getByRole("button", { name: "Rename Bench 2" }));
  const name = () => screen.getByLabelText("Name") as HTMLInputElement;
  expect(document.activeElement).toBe(name());
  fireEvent.change(name(), { target: { value: "Quay" } });
  fireEvent.keyDown(name(), { key: "Escape" });
  expect(screen.queryByLabelText("Name")).toBeNull();
  expect(panelOf()).toBeTruthy();
  expect(edits).toEqual([]);
  fireEvent.click(screen.getByRole("button", { name: "Rename Bench 2" }));
  for (const [value, reason] of [["", "at least one character"], ["x".repeat(201), "200 characters or fewer"]] as const) {
    fireEvent.change(name(), { target: { value } });
    fireEvent.keyDown(name(), { key: "Enter" });
    expect(screen.getByRole("alert").textContent).toContain(reason);
    expect(name().value).toBe(value);
  }
  expect(edits).toEqual([]);
  fireEvent.change(name(), { target: { value: "Quay bench" } });
  fireEvent.keyDown(name(), { key: "Enter" });
  expect(edits).toEqual([[{ type: "rename", id: "Bench 2", name: "Quay bench" }]]);
  expect(announced()).toBe("");
  const renamed = { ...props.scene, revision: 4, objects: props.scene.objects.map((o) => o.id === "Bench 2" ? { ...o, name: "Quay bench" } : o) };
  rerender(<Guided {...props} scene={renamed} />);
  expect(announced()).toBe("Renamed to Quay bench.");
});

it("shows a peer's rename in an untouched name field and never puts the old name back", () => {
  const { edits, rerender, props } = renderGuided({ selected: ["Bench 2"], precision: { at: "top" } });
  const named = (name: string, revision: number) => rerender(<Guided {...props} scene={{ ...props.scene, revision, objects: props.scene.objects.map((o) => o.id === "Bench 2" ? { ...o, name } : o) }} />);
  const name = () => screen.getByLabelText("Name") as HTMLInputElement;
  const warns = () => !window.dispatchEvent(new Event("beforeunload", { cancelable: true }));
  fireEvent.click(screen.getByRole("button", { name: "Rename Bench 2" }));
  named("Peer name", 4);
  expect(name().value).toBe("Peer name");
  expect([name().selectionStart, name().selectionEnd]).toEqual([0, 9]);
  expect(warns()).toBe(false);
  fireEvent.blur(name());
  expect(edits).toEqual([]);
  expect(announced()).toBe("");
  // A typed name stays, and is what is sent.
  fireEvent.click(screen.getByRole("button", { name: "Rename Peer name" }));
  fireEvent.change(name(), { target: { value: "Mine" } });
  named("Peer again", 5);
  expect(name().value).toBe("Mine");
  expect(warns()).toBe(true);
  fireEvent.blur(name());
  expect(edits).toEqual([[{ type: "rename", id: "Bench 2", name: "Mine" }]]);
});

it("offers rename as a command that opens Precision on the name, only with one object selected", () => {
  let commands: ReturnType<typeof useShortcuts> = [];
  function Probe() { commands = useShortcuts(); return null; }
  render(<Probe />);
  const { rerender, props } = renderGuided();
  const command = () => commands.find((c) => c.id === "studio-guided-rename")!;
  expect(command().enabled!()).toBe(false);
  rerender(<Guided {...props} selected={["Bench 2"]} />);
  expect(screen.queryByRole("complementary")).toBeNull();
  expect(command().enabled!()).toBe(true);
  act(() => command().run());
  expect(document.activeElement).toBe(screen.getByLabelText("Name"));
});

it("never says applied for an edit that was refused, met a conflict or is still held", () => {
  const { rerender, props } = renderGuided({ selected: ["Bench 2"], precision: { at: "top" } });
  const show = (depth: number, revision: number, history: object = {}, refusedMessage?: string) =>
    rerender(<Guided {...props} scene={widened(depth, revision)} refusedMessage={refusedMessage} history={{ ...props.history, ...history }} />);
  // Saved: said once, then a refusal takes it back.
  resize("0.9");
  show(0.9, 3, { pending: true });
  expect(announced()).toBe("");
  show(0.9, 4);
  expect(announced()).toBe("Depth 0.90 m applied.");
  expect(screen.getByTestId("guided-applied").textContent).toContain("was 0.60 m at revision 3");
  resize("1.2");
  expect(announced()).toBe("");
  show(1.2, 4, { pending: true });
  show(0.9, 4, { refused: { message: "Outside" } }, "Outside");
  expect(announced()).toBe("");
  expect(screen.queryByTestId("guided-applied")).toBeNull();
  // Held offline, then a conflict with a newer revision.
  resize("1.3");
  show(1.3, 4, { unsaved: "offline" });
  expect(announced()).toBe("");
  show(0.7, 5, { conflict: { batches: [] } });
  show(0.7, 6);
  expect(announced()).toBe("");
  // Held, then saved after reconnecting.
  resize("1.4");
  show(1.4, 6, { unsaved: "offline" });
  expect(announced()).toBe("");
  show(1.4, 7);
  expect(announced()).toBe("Depth 1.40 m applied.");
  // A conflict, then "Save my change": said once that is saved, not before.
  resize("1.5");
  const conflict = { batches: [] };
  show(0.7, 8, { conflict });
  expect(announced()).toBe("");
  show(1.5, 8, { pending: true });
  expect(announced()).toBe("");
  show(1.5, 9);
  expect(announced()).toBe("Depth 1.50 m applied.");
});

it("warns before a reload while a typed size or name is not applied, and Esc clears it", () => {
  renderGuided({ selected: ["Bench 2"], precision: { at: "top" } });
  const warns = () => !window.dispatchEvent(new Event("beforeunload", { cancelable: true }));
  const length = screen.getByLabelText("Width") as HTMLInputElement;
  expect(warns()).toBe(false);
  length.focus();
  fireEvent.change(length, { target: { value: "3.4" } });
  expect(warns()).toBe(true);
  fireEvent.keyDown(length, { key: "Escape" });
  expect(length.value).toBe("3");
  expect(warns()).toBe(false);
  // Precision stays: Esc only put the saved size back.
  fireEvent.click(screen.getByRole("button", { name: "Rename Bench 2" }));
  fireEvent.change(screen.getByLabelText("Name"), { target: { value: "Quay" } });
  expect(warns()).toBe(true);
  fireEvent.keyDown(screen.getByLabelText("Name"), { key: "Escape" });
  expect(warns()).toBe(false);
});

it("has the ask bar under the scene, and keeps it mounted out of sight during a walk", () => {
  renderGuided({ ask: <input aria-label="Command" defaultValue="lower the bench" /> });
  const field = screen.getByLabelText("Command");
  expect(screen.getByTestId("guided-scene").contains(field)).toBe(false);
  fireEvent.click(screen.getByRole("button", { name: "Walk the stage" }));
  expect(field.isConnected).toBe(true);
  expect(field.closest("[hidden]")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Stop walking" }));
  expect(field.closest("[hidden]")).toBeNull();
});

it("draws a proposal's outlines, and not during a walk", () => {
  const outlines: ViewportExtras = () => {};
  const { edits } = renderGuided({ extras: outlines });
  expect(viewports.at(-1)?.extras).toBe(outlines);
  fireEvent.click(screen.getByRole("button", { name: "Walk the stage" }));
  expect(viewports.at(-1)?.extras).toBeUndefined();
  fireEvent.click(screen.getByRole("button", { name: "Stop walking" }));
  expect(viewports.at(-1)?.extras).toBe(outlines);
  expect(edits).toEqual([]);
});

it("keeps a typed size and name, and the focus, when a tablet is turned over the width of a phone", () => {
  const { edits, props, rerender } = renderGuided({ selected: ["Bench 2"], mobile: true });
  const turn = (mobile: boolean) => rerender(<Guided {...props} mobile={mobile} />);
  const sheet = () => screen.queryByRole("complementary", { name: "Bench 2 size and position" });
  fireEvent.click(screen.getByRole("button", { name: "Adjust" }));
  const width = () => screen.getByLabelText("Width") as HTMLInputElement;
  width().focus();
  fireEvent.change(width(), { target: { value: "3.7" } });
  for (const mobile of [false, true, false]) {
    turn(mobile);
    expect([!!sheet(), width().value, document.activeElement === width()]).toEqual([mobile, "3.7", true]);
  }
  expect(edits).toEqual([]);
  fireEvent.keyDown(width(), { key: "Escape" });
  expect(width().value).toBe("3");
  turn(true);
  if (!sheet()) fireEvent.click(screen.getByRole("button", { name: "Adjust" }));
  fireEvent.click(screen.getByRole("button", { name: "Rename Bench 2" }));
  const name = () => screen.getByLabelText("Name") as HTMLInputElement;
  fireEvent.change(name(), { target: { value: "Quay" } });
  for (const mobile of [false, true]) { turn(mobile); expect(name().value).toBe("Quay"); }
  expect(edits).toEqual([]);
  fireEvent.keyDown(name(), { key: "Escape" });
  fireEvent.click(screen.getByRole("button", { name: "Rename Bench 2" }));
  expect(name().value).toBe("Bench 2");
});

/** A waiting proposal in the real Ask bar: both benches move, and one gets a model that is still to be made. */
function proposedMove(options: { mobile?: boolean; view?: GuidedView } = {}) {
  const row = (index: number, id: string, x: number | null) => ({
    kind: "operation", index, tool: x === null ? "regenerate" : "move", call: { tool: "move", input: { id } }, objectId: id, objectName: id,
    op: x === null ? null : { type: "move", id, position: { x, y: 0.25, z: 3 } }, changes: [{ field: "x", before: 0, after: x ?? 1, unit: "m" }], credits: x === null ? 30 : 0, free: x !== null,
  });
  const sent: string[] = [], told: boolean[] = [], tell = (walking: boolean) => void told.push(walking), client = new QueryClient();
  let rows = [row(0, "Bench 1", 3), row(1, "Bench 2", -3)];
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
    if (init?.method && init.method !== "GET") sent.push(url);
    return new Response(JSON.stringify(url.endsWith("/propose") ? { revision: 3, discarded: 0, rows } : { viewpoints: [] }), { headers: { "Content-Type": "application/json" } });
  }));
  const guided = renderGuided({ ...options, selected: ["Bench 2"] });
  function Page({ now, view, saving }: { now: Scene; view: GuidedView; saving: boolean }) {
    const [waiting, setWaiting] = useState<boolean | "answer" | "changed">(false);
    return <QueryClientProvider client={client}><Guided {...guided.props} scene={now} view={view} disabled={saving} askWaiting={waiting} onProposalWalk={tell}
      ask={<CommandRail variant="bar" sheet={options.mobile} scene={now} onGhosts={() => {}} onApplied={() => {}} onProposal={setWaiting} />} /></QueryClientProvider>;
  }
  const show = (now = guided.props.scene, view = guided.props.view, saving = false) => guided.rerender(<Page now={now} view={view} saving={saving} />);
  show();
  const ask = async () => {
    const field = screen.getByLabelText("Command");
    fireEvent.change(field, { target: { value: "move the benches" } });
    fireEvent.submit(field.closest("form")!);
    return screen.findByRole("button", { name: "Show it as a visitor" });
  };
  return { ...guided, show, ask, sent, told, paid: () => { rows = [...rows, row(2, "Bench 1", null)]; }, places: () => viewports.at(-1)?.scene?.objects.map((o) => o.position.x) };
}
const inside = () => screen.queryByRole("group", { name: "Walking the proposal" });

it("walks a waiting proposal as the scene it would be, saves nothing, and comes back to it", async () => {
  const { ask, sent, edits, selections, places, props } = proposedMove(), undo = vi.spyOn(props.history, "undo");
  const button = await ask();
  expect(places()).toEqual([0, 1]);
  button.focus();
  fireEvent.click(button);
  expect(places()).toEqual([3, -3]);
  expect(screen.getByTestId("walk-proposal").textContent).toBe("Proposal, not saved.");
  expect(announced()).toMatch(/^Walking the proposal, which is not saved\./);
  expect(document.activeElement).toBe(screen.getByRole("button", { name: "Back to the proposal" }));
  // Nothing in it saves or edits, and the keys of the page do not reach the saved scene.
  for (const name of ["Save this view for reviewers", "Start walks here"]) expect(screen.queryByRole("button", { name })).toBeNull();
  for (const name of ["Undo scene edit", "Share"]) expect((screen.getByRole("button", { name }) as HTMLButtonElement).disabled).toBe(true);
  handleShortcut(new KeyboardEvent("keydown", { key: "z", ctrlKey: true }));
  expect(undo).not.toHaveBeenCalled();
  expect(viewports.at(-1)).toMatchObject({ onEdit: undefined, onSelect: undefined });
  fireEvent.keyDown(window, { key: "Escape" });
  expect(inside()).toBeNull();
  expect(places()).toEqual([0, 1]);
  expect(viewports.at(-1)?.selected).toEqual(["Bench 2"]);
  expect(announced()).toBe("Back to the proposal. It still waits, and nothing was saved. The view is as you left it.");
  expect(document.activeElement).toBe(button);
  expect(screen.getByRole("button", { name: /^Apply selected/ })).toBeTruthy();
  // The scene itself was not walked, so that is still the next thing to do.
  expect(screen.getByRole("button", { name: "Walk the stage" })).toBeTruthy();
  expect([sent, edits, selections]).toEqual([["/api/scenes/scene/commands/propose"], [], []]);
});

it("walks only the checked changes, and says what is not there", async () => {
  const { ask, paid, places } = proposedMove();
  paid();
  const button = await ask();
  fireEvent.click(screen.getByRole("checkbox", { name: "move Bench 2" }));
  fireEvent.click(button);
  expect(places()).toEqual([3, 1]);
  expect(screen.getByTestId("walk-proposal").textContent).toBe("Proposal, not saved. Only the checked changes are in it. Models that are still to be made are not in it.");
  fireEvent.click(screen.getByRole("button", { name: "Back to the proposal" }));
  // A model alone has nothing to show.
  fireEvent.click(screen.getByRole("checkbox", { name: "move Bench 1" }));
  expect(screen.queryByRole("button", { name: "Show it as a visitor" })).toBeNull();
});

it("ends the walk of a proposal when the scene changes under it, and says so", async () => {
  const { ask, show, props, places } = proposedMove();
  fireEvent.click(await ask());
  viewports.length = 0;
  show({ ...props.scene, revision: 4 });
  expect(inside()).toBeNull();
  // Not for one frame is the old proposal drawn as the scene that is there now.
  expect(viewports.every((v) => v.scene?.objects[0].position.x === 0)).toBe(true);
  expect(places()).toEqual([0, 1]);
  const why = "The walk ended: a newer revision was saved after the proposal you walked was made.";
  expect(screen.getByTestId("visit-ended").textContent).toBe(why);
  expect(announced()).toBe(`${why} The view is as you left it.`);
  expect(screen.queryByRole("button", { name: "Show it as a visitor" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Reject" }));
  expect(screen.queryByTestId("visit-ended")).toBeNull();
});

it("takes the words about an ended walk away with the next request, the next edit, or Close", async () => {
  const { ask, show, props } = proposedMove(), said = () => screen.queryByTestId("visit-ended");
  const end = async (revision: number) => {
    fireEvent.click(await ask());
    show({ ...props.scene, revision });
    expect(said()).toBeTruthy();
  };
  await end(4);
  fireEvent.click(screen.getByRole("button", { name: "Ask again" }));
  expect(said()).toBeNull();
  show();
  await end(4);
  show({ ...props.scene, revision: 4 }, props.view, true);
  expect(said()).toBeNull();
  show();
  await end(4);
  fireEvent.click(screen.getByRole("button", { name: "Close the note about the walk" }));
  expect(said()).toBeNull();
  expect(document.activeElement).toBe(screen.getByLabelText("Command"));
});

it("tells the page while a proposal is walked, and not for a walk of the scene", async () => {
  const { ask, told, unmount } = proposedMove();
  fireEvent.click(screen.getByRole("button", { name: "Walk the stage" }));
  fireEvent.click(screen.getByRole("button", { name: "Stop walking" }));
  expect(told).toEqual([]);
  fireEvent.click(await ask());
  expect(told).toEqual([true]);
  fireEvent.click(screen.getByRole("button", { name: "Back to the proposal" }));
  expect(told).toEqual([true, false]);
  fireEvent.click(screen.getByRole("button", { name: "Show it as a visitor" }));
  unmount();
  expect(told).toEqual([true, false, true, false]);
});

it.each([
  ["decided", null, false, "the proposal does not wait any more."],
  ["replaced", "other", true, "another proposal took its place."],
  ["answered over", null, "answer", "an answer came in place of the proposal."],
] as const)("ends the walk of a proposal that is %s", (_, next, waiting, why) => {
  const { rerender, props } = renderGuided();
  const moved = (key: string) => ({ key, missing: "", scene: { ...props.scene, title: key } });
  let change = (_next: string | null) => {};
  function Ask() {
    const visitor = useContext(ProposalVisit)!, [key, setKey] = useState<string | null>("first");
    change = setKey;
    useEffect(() => visitor.onProposed(key ? moved(key) : null), [visitor, key]);
    return <button onClick={(e) => visitor.start!(moved("first"), e.currentTarget)}>Visit</button>;
  }
  const ask = <Ask />, show = (askWaiting: boolean | "answer") => rerender(<Guided {...props} ask={ask} askWaiting={askWaiting} />);
  show(true);
  fireEvent.click(screen.getByRole("button", { name: "Visit" }));
  expect(inside()).toBeTruthy();
  act(() => { change(next); show(waiting); });
  expect(inside()).toBeNull();
  expect(screen.getByTestId("visit-ended").textContent).toBe(`The walk ended: ${why}`);
});

it("goes back to Plan, and to a phone's Ask sheet with the same button, after the walk of a proposal", async () => {
  const { ask, show, views, props } = proposedMove({ mobile: true, view: "plan" });
  fireEvent.click(screen.getByRole("button", { name: "Ask" }));
  const button = await ask();
  fireEvent.click(button);
  expect(views).toEqual(["perspective"]);
  show(props.scene, "perspective");
  expect(inside()).toBeTruthy();
  expect(button.closest("[hidden]")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Back to the proposal" }));
  expect(views).toEqual(["perspective", "plan"]);
  expect(button.closest("[hidden]")).toBeNull();
  expect(document.activeElement).toBe(button);
});
