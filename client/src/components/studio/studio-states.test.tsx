import { act, cleanup, fireEvent, render, renderHook, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import * as THREE from "three";
import type { Scene, SceneObject, SceneOp } from "@shared/scene";
import type { PlanDraw, ViewportExtras } from "./viewport";
import { DressEmptyNote, RefusedEditBanner, SceneLoadFailed, describeOp } from "./studio-states";
import { useStudioShortcuts, focusOwnsKeys } from "./studio-shortcuts";
import { handleShortcut, useShortcuts } from "@/lib/shortcuts";
import { serverReason } from "@/hooks/use-scene";
import { BlockoutWorkspace } from "./blockout";
import {QueryClient,QueryClientProvider} from '@tanstack/react-query';

// The plan viewport needs WebGL; a stand-in records what Blockout hands it.
const viewports: { extras?: ViewportExtras; onDraw?: (draw: PlanDraw) => void; view?: string; onUnavailable?: (unavailable: boolean) => void }[] = [];
vi.mock("./viewport", () => ({
  Viewport: (props: { extras?: ViewportExtras; onDraw?: (draw: PlanDraw) => void; view?: string }) => {
    viewports.push(props);
    return props.view === "plan" ? (
      <button onClick={() => props.onDraw?.({ kind: "platform", x0: 0, z0: 0, x1: 4, z1: 3 })}>
        Draw in plan
      </button>
    ) : null;
  },
}));

const object = (id: string, extra: Partial<SceneObject> = {}): SceneObject => ({
  id, parentId: null, name: id, group: "set", role: "", kind: "box", params: {},
  position: { x: 0, y: 0.5, z: 0 }, size: { width: 1, height: 1, depth: 1 },
  rotation: { x: 0, y: 0, z: 0 }, status: "blockout", provenance: "exact",
  asset: null, material: null, notes: null, visible: true, locked: false, ...extra,
});
const scene = (objects: SceneObject[]): Scene => ({
  id: "scene", projectId: "project", title: "Orbital Opera", discipline: "stage", revision: 3,
  settings: {}, bounds: { width: 24, depth: 18, height: 12 }, objects,
});
afterEach(() => {
  cleanup();
  viewports.length = 0;
});

it("explains a failed scene load with Retry, All scenes and New empty scene", () => {
  const onRetry = vi.fn(), onNewScene = vi.fn();
  render(<SceneLoadFailed error={new Error("502: Storage unavailable")} onRetry={onRetry} onNewScene={onNewScene} />);
  const heading = screen.getByRole("heading", { name: "Scene could not be opened" });
  expect(document.activeElement).toBe(heading);
  expect(screen.getByText("Storage unavailable")).toBeTruthy();
  expect(screen.queryByText(/502/)).toBeNull();
  expect(screen.getByText("Nothing was changed. Retrying usually works.")).toBeTruthy();
  expect(screen.getByRole("link", { name: "All scenes" }).getAttribute("href")).toBe("/dashboard?show=scenes");
  fireEvent.click(screen.getByRole("button", { name: "Retry" }));
  fireEvent.click(screen.getByRole("button", { name: "New empty scene" }));
  expect(onRetry).toHaveBeenCalledTimes(1);
  expect(onNewScene).toHaveBeenCalledTimes(1);
});

it.each([403, 404])("says the scene cannot be opened after a %i and disables Retry while retrying", (status) => {
  render(<SceneLoadFailed error={new Error(`${status}: Not found`)} onRetry={vi.fn()} onNewScene={vi.fn()} retrying />);
  expect(screen.getByRole("heading", { name: "You cannot open this scene" })).toBeTruthy();
  expect(screen.getByText("It was deleted, or it belongs to another account.")).toBeTruthy();
  expect(screen.getByRole("link", { name: "All projects" }).getAttribute("href")).toBe("/dashboard?show=projects");
  expect(screen.getByRole("link", { name: "Recently deleted" }).getAttribute("href")).toBe("/recently-deleted");
  expect(screen.queryByText(/not saved yet/)).toBeNull();
  expect((screen.getByRole("button", { name: "Retrying…" }) as HTMLButtonElement).disabled).toBe(true);
});

it("does not call a scene gone when no answer has come", () => {
  render(<SceneLoadFailed error={null} onRetry={vi.fn()} onNewScene={vi.fn()} />);
  expect(screen.getByRole("heading", { name: "Scene could not be opened" })).toBeTruthy();
  expect(screen.getByText("Scenographist could not be reached. Check your connection.")).toBeTruthy();
});

it("says that held edits are kept when the scene is not open to this account", () => {
  render(<SceneLoadFailed error={new Error("404: Not found")} onRetry={vi.fn()} onNewScene={vi.fn()} unsaved />);
  expect(screen.getByRole("heading", { name: "You cannot open this scene" })).toBeTruthy();
  expect(screen.getByText(/not saved yet are kept on this page\. Sign back in/)).toBeTruthy();
});

it.each([
  ["with no connection", null],
  ["after a server failure", new Error("503: Storage unavailable")],
])("says that held edits are kept %s, not that nothing was changed", (_, error) => {
  render(<SceneLoadFailed error={error} onRetry={vi.fn()} onNewScene={vi.fn()} unsaved />);
  expect(screen.getByRole("heading", { name: "Scene could not be opened" })).toBeTruthy();
  expect(screen.getByText("Your changes that are not saved yet are kept on this page. Retrying usually works.")).toBeTruthy();
  expect(screen.queryByText(/Nothing was changed|Sign back in/)).toBeNull();
});

it("keeps keyboard focus on the page when one kind of failure becomes the other", () => {
  const page = (error: string) => <><input aria-label="Elsewhere" /><SceneLoadFailed error={new Error(error)} onRetry={vi.fn()} onNewScene={vi.fn()} /></>;
  const { rerender } = render(page("503: Storage unavailable"));
  const other = screen.getByRole("button", { name: "New empty scene" });
  other.focus();
  rerender(page("502: Bad gateway"));
  expect(document.activeElement).toBe(other);
  rerender(page("404: Not found"));
  expect(document.activeElement).toBe(screen.getByRole("heading", { name: "You cannot open this scene" }));
  screen.getByRole("button", { name: "Retry" }).focus();
  rerender(page("503: Storage unavailable"));
  expect(document.activeElement).toBe(screen.getByRole("heading", { name: "Scene could not be opened" }));
  // Someone typing outside this page is not pulled into it.
  const elsewhere = screen.getByRole("textbox", { name: "Elsewhere" });
  elsewhere.focus();
  rerender(page("404: Not found"));
  expect(document.activeElement).toBe(elsewhere);
});

it("shows a rolled-back edit over the viewport with the server reason", () => {
  const onConsole = vi.fn(), onDismiss = vi.fn();
  const s = scene([object("box", { name: "Platform" })]);
  const ops: SceneOp[] = [{ type: "move", id: "box", position: { x: 999, y: 0.5, z: 0 } }];
  render(
    <RefusedEditBanner
      scene={s}
      refused={{ ops, message: "Object lies outside the footprint", time: "t" }}
      onConsole={onConsole}
      onDismiss={onDismiss}
    />,
  );
  const alert = screen.getByRole("alert");
  expect(alert.textContent).toContain("Edit rolled back · Platform");
  expect(alert.textContent).toContain("Move Platform to 999.0 m, 0.0 m");
  expect(alert.textContent).toContain("Object lies outside the footprint");
  fireEvent.click(screen.getByRole("button", { name: "Open console" }));
  fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));
  expect(onConsole).toHaveBeenCalled();
  expect(onDismiss).toHaveBeenCalled();
  expect(describeOp(s, { type: "set scene setting", key: "blockout", value: {} })).toBe("Change scene setting blockout");
  // The scene keeps degrees.
  expect(describeOp(s, { type: "rotate", id: "box", rotation: { x: 0, y: 90, z: 0 } })).toBe("Rotate Platform to 90°");
  expect(describeOp(s, { type: "set scene setting", key: "assumed-sizes", value: {} })).toBe("Update assumed sizes");
  expect(serverReason('422: {"error":"Object lies outside the footprint"}')).toBe("Object lies outside the footprint");
  expect(serverReason("503: Store unavailable")).toBe("Store unavailable");
});

it("notes a scene with nothing dressed and hides once one object is dressed", () => {
  const onDressAll = vi.fn(), onSelect = vi.fn();
  const { rerender } = render(
    <DressEmptyNote scene={scene([object("Table"), object("Bar")])} onDressAll={onDressAll} onSelect={onSelect} />,
  );
  expect(screen.getByText("Nothing dressed yet · 0 of 2")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Dress all…" }));
  fireEvent.click(screen.getByRole("button", { name: "Select Table" }));
  expect(onDressAll).toHaveBeenCalled();
  expect(onSelect).toHaveBeenCalledWith("Table");
  // In the page flow, never an overlay over the viewport's own controls.
  expect(screen.getByRole("note").className).not.toContain("absolute");
  rerender(
    <DressEmptyNote scene={scene([object("Table", { status: "draft" }), object("Bar")])} onDressAll={onDressAll} onSelect={onSelect} />,
  );
  expect(screen.queryByText(/Nothing dressed yet/)).toBeNull();
});

const workspace = (props: Partial<Parameters<typeof BlockoutWorkspace>[0]> = {}) => (
  <QueryClientProvider client={new QueryClient()}>
  <BlockoutWorkspace
    scene={scene([])}
    selected={[]}
    tool="select"
    onSelect={vi.fn()}
    onEdit={vi.fn()}
    disabled={false}
    assetUrl={(k) => k}
    onDress={vi.fn()}
    {...props}
  />
  </QueryClientProvider>
);

it("guides an empty blockout to the Platform, Wall and Volume tools", () => {
  const onNewScene = vi.fn();
  render(workspace({ onNewScene }));
  expect(screen.getByText("Nothing drawn yet")).toBeTruthy();
  expect(screen.getByText("Grey, true scale, 0 credits.")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "New scene…" }));
  expect(onNewScene).toHaveBeenCalled();
  const empty = screen.getByTestId("blockout-empty");
  for (const name of [/^platform/i, /^wall/i, /^volume/i])
    expect(empty.querySelector("button") && Array.from(empty.querySelectorAll("button")).some((b) => name.test(b.textContent ?? ""))).toBe(true);
  fireEvent.click(Array.from(empty.querySelectorAll("button")).find((b) => /^platform/i.test(b.textContent ?? ""))!);
  // The overlay steps aside once a tool is picked, so the plan takes the pointer.
  expect(screen.queryByTestId("blockout-empty")).toBeNull();
  const tools = screen.getByRole("toolbar", { name: "Blockout tools" });
  const platform = Array.from(tools.querySelectorAll("button")).find((b) => /^platform/i.test(b.textContent ?? ""))!;
  expect(platform.getAttribute("aria-pressed")).toBe("true");
});

it("hides the empty guidance once the scene has a primitive", () => {
  render(workspace({ scene: scene([object("Platform 1", { kind: "platform" })]) }));
  expect(screen.queryByText("Nothing drawn yet")).toBeNull();
});

it("gives a refused draw the corner of an empty plan, then brings the empty guidance back", () => {
  const refused = { ops: [{ type: "add" as const, object: object("object-new", { kind: "platform" }) }], message: "Object lies outside the footprint", time: "t1" };
  const view = render(workspace({ refused }));
  expect(screen.getByRole("alert").textContent).toContain("Not added");
  expect(screen.queryByTestId("blockout-empty")).toBeNull();
  view.rerender(workspace({ refused: null }));
  expect(screen.getByTestId("blockout-empty")).toBeTruthy();
});

it("leaves the plan to its own alert while its canvas is unavailable", () => {
  render(workspace());
  const plan = viewports.filter((v) => v.view === "plan").at(-1)!;
  act(() => plan.onUnavailable!(true));
  expect(screen.queryByTestId("blockout-empty")).toBeNull();
  expect(screen.getByRole("toolbar", { name: "Blockout tools" })).toBeTruthy();
  act(() => plan.onUnavailable!(false));
  expect(screen.getByTestId("blockout-empty")).toBeTruthy();
});

it("shows a refused draw as 'Not added' with a rejected outline until Dismiss or the next draw", () => {
  const onDismissRefused = vi.fn(), onEdit = vi.fn();
  const refused = {
    ops: [{
      type: "add" as const,
      object: object("object-new", { kind: "platform", name: "Platform 1", position: { x: 20, y: 0.5, z: 1.5 }, size: { width: 6, depth: 3, height: 1 } }),
    }],
    message: "Object lies outside the footprint",
    time: "t1",
  };
  render(workspace({ scene: scene([object("Wall 1", { kind: "wall" })]), refused, onDismissRefused, onEdit }));
  const alert = screen.getByRole("alert");
  expect(alert.textContent).toContain("Not added · Object lies outside the footprint");
  expect(alert.textContent).toContain("platform 6.0 m × 3.0 m at 20.0 m, 1.5 m");
  // The footer count is unchanged: nothing was added.
  expect(screen.getByLabelText("Blockout summary").textContent).toContain("1 element");
  const world = new THREE.Scene();
  const extras = viewports.at(-1)!.extras!;
  const dispose = extras({ world } as never);
  expect(world.children.some((c) => c.userData.rejected)).toBe(true);
  (dispose as () => void)();
  expect(world.children.length).toBe(0);
  const dismiss = screen.getByRole("button", { name: "Dismiss" });
  dismiss.focus();
  expect(document.activeElement).toBe(dismiss);
  fireEvent.click(dismiss);
  expect(onDismissRefused).toHaveBeenCalledTimes(1);
  fireEvent.click(screen.getByRole("button", { name: "Draw in plan" }));
  expect(onDismissRefused).toHaveBeenCalledTimes(2);
  expect(onEdit.mock.calls[0][0][0].type).toBe("add");
});

it("registers Studio selection and part view shortcuts that stay out of fields and controls", () => {
  const s = scene([
    object("table"),
    object("hidden", { visible: false }),
    object("locked", { locked: true }),
    object("top", { kind: "part", parentId: "table" }),
  ]);
  const setSelected = vi.fn(), setIsolated = vi.fn(), openDressAll = vi.fn();
  let explode = 0;
  const setExplode = (fn: (v: number) => number) => (explode = fn(explode));
  const { rerender } = renderHook(
    (props: { isolated: string | null; mode: "Blockout" | "Dress" }) => {
      useStudioShortcuts({ scene: s, selected: ["table"], ...props, setSelected, setIsolated, setExplode, openDressAll });
      return useShortcuts();
    },
    { initialProps: { isolated: null, mode: "Blockout" } },
  );
  const press = (key: string, init: KeyboardEventInit = {}) =>
    act(() => handleShortcut(new KeyboardEvent("keydown", { key, ...init })));
  press("D", { shiftKey: true });
  expect(openDressAll).not.toHaveBeenCalled();
  rerender({ isolated: null, mode: "Dress" });
  press("D", { shiftKey: true });
  expect(openDressAll).toHaveBeenCalledTimes(1);
  press("a", { ctrlKey: true });
  expect(setSelected).toHaveBeenCalledWith(["table"]);
  // In a field, ⌘A selects text instead.
  const input = document.createElement("input");
  document.body.appendChild(input);
  input.focus();
  setSelected.mockClear();
  press("a", { ctrlKey: true });
  expect(setSelected).not.toHaveBeenCalled();
  input.remove();
  // Enter on a focused button activates the button, not isolation.
  const button = document.createElement("button");
  document.body.appendChild(button);
  button.focus();
  expect(focusOwnsKeys(document.activeElement)).toBe(true);
  press("Enter");
  expect(setIsolated).not.toHaveBeenCalled();
  button.remove();
  press("Enter");
  expect(setIsolated).toHaveBeenCalledWith("table");
  rerender({ isolated: "table", mode: "Dress" });
  press("=");
  press("=");
  press("-");
  expect(explode).toBe(0.1);
  press("Escape");
  expect(setIsolated).toHaveBeenLastCalledWith(null);
  rerender({ isolated: null, mode: "Dress" });
  setIsolated.mockClear();
  press("Escape");
  expect(setIsolated).not.toHaveBeenCalled();
});

it("lists the new Studio shortcuts in the shared registry", () => {
  const { result } = renderHook(() => {
    useStudioShortcuts({
      scene: scene([]), selected: [], isolated: "x", mode: "Dress",
      setSelected: vi.fn(), setIsolated: vi.fn(), setExplode: vi.fn(), openDressAll: vi.fn(),
    });
    return useShortcuts();
  });
  const keys = result.current.map((c) => c.key);
  for (const key of ["shift+d", "mod+a", "enter", "-", "=", "escape"]) expect(keys).toContain(key);
});
