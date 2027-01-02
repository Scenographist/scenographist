import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { Scene, SceneObject } from "@shared/scene";
import { Toaster } from "@/components/ui/toaster";
import { seatView } from "@/lib/seat-view";
import { stageSettings } from "@shared/lens/stage/schema";
import { allSeats, stageCentre } from "@shared/lens/stage/sightlines";
import { Guided, guidedTools } from "./guided-studio.fixture";
import type { GuidedView } from "./guided-studio";
import { registerModePanel } from "./mode-panels";
import { savedClock } from "./saved-time";
import { viewportBridge, type ViewOverride } from "./viewport-bridge";

const viewports: Record<string, unknown>[] = [];
vi.mock("./viewport", () => ({ Viewport: (props: Record<string, unknown>) => { viewports.push(props); return null; } }));

const object = (id: string, extra: Partial<SceneObject> = {}): SceneObject => ({
  id, parentId: null, name: id, group: "set", role: "", kind: "box", params: {},
  position: { x: 0, y: 0.25, z: 0 }, size: { width: 3, height: 0.5, depth: 0.6 }, rotation: { x: 0, y: 0, z: 0 }, status: "draft", provenance: "exact",
  asset: null, material: null, notes: null, visible: true, locked: false, ...extra,
});
const seating = (id = "stalls", section = "Stalls", z = 6, over = {}) => object(id, { kind: "seating_block", position: { x: 0, y: 0.6, z }, size: { width: 1.5, height: 1.5, depth: 1.8 },
  params: { section, rows: 2, seatsPerRow: 3, rowSpacing: 0.9, seatSpacing: 0.5, floorLevel: 0, risePerRow: 0.3, eyeHeight: 1.2, firstRow: "A", firstSeat: 1, ...over } });
const standing = object("crowd", { kind: "standing_area", position: { x: 0, y: 0.05, z: 6 }, size: { width: 3, height: 0.1, depth: 2 }, params: { section: "Floor", density: 1, eyeHeight: 1.6 } });
const scene = (objects: SceneObject[], over: Partial<Scene> = {}): Scene => ({ id: "scene", projectId: "project", title: "Main stage", discipline: "stage", revision: 3, settings: {}, bounds: { width: 24, depth: 18, height: 12 }, objects, ...over });

function open(objects: SceneObject[], options: { view?: GuidedView; mobile?: boolean; selected?: string[] } = {}) {
  const onEdit = vi.fn(), setSelected = vi.fn(), views: GuidedView[] = [];
  const props = {
    scene: scene(objects), selected: options.selected ?? [], tool: "select" as const, mobile: options.mobile ?? false, onSelect: vi.fn(), setSelected, onEdit, disabled: false, assetUrl: (key: string) => key,
    history: { pending: false, canUndo: true, canRedo: false, undo: async () => {}, redo: async () => {} }, connection: "live", view: options.view ?? ("perspective" as GuidedView), onViewChange: (view: GuidedView) => void views.push(view),
    onCamera: () => {}, onWorkspace: vi.fn(), onNext: vi.fn(), tools: guidedTools(), placeKeyAvailable: true, guidedRef: { current: null as HTMLButtonElement | null },
  };
  const draw = (over: object = {}) => <><Guided {...props} {...over} /><Toaster /></>;
  const shown = render(draw());
  return { ...shown, redraw: (over: object) => shown.rerender(draw(over)), onEdit, setSelected, views };
}
const seat = () => screen.getByRole("button", { name: "From a seat" });
const press = (name: string) => fireEvent.click(screen.getByRole("button", { name }));
const place = () => screen.getByTestId("seat-place").textContent;
const said = () => screen.getByTestId("guided-announcer").textContent;
const panel = () => screen.queryByTestId("seat-panel");

afterEach(() => { cleanup(); viewports.length = 0; act(() => viewportBridge.setView(null)); });

it("is in the switch only when the scene has seats or a standing area", () => {
  const { redraw } = open([object("Bench")]);
  expect(screen.queryByRole("button", { name: "From a seat" })).toBeNull();
  redraw({ scene: scene([object("Bench"), standing]) });
  expect(seat().getAttribute("aria-pressed")).toBe("false");
  redraw({ scene: scene([seating()]) });
  expect(seat()).toBeTruthy();
});

it("sits in a real seat with the camera of the Sightlines panel, names it, and edits nothing", () => {
  const { onEdit, setSelected, views } = open([object("Bench"), seating()], { selected: ["Bench"] });
  seat().focus();
  fireEvent.click(seat());
  expect(place()).toBe("Section Stalls, row A, seat 2 · eye 1.20 m above the scene floor");
  const real = allSeats([seating()]).find((s) => s.row === "A" && s.number === 2)!, { label: _, ...camera } = seatView(real, stageCentre(stageSettings(scene([]))));
  expect(viewportBridge.get().view).toMatchObject({ ...camera, restore: true });
  expect(viewportBridge.get().view?.label).toBeUndefined();
  expect(screen.getByText("A view of the design, not a measurement on site.")).toBeTruthy();
  expect(said()).toMatch(/^From a seat: Section Stalls, row A, seat 2 · eye 1\.20 m above the scene floor\. A view of the design/);
  expect(seat().getAttribute("aria-pressed")).toBe("true");
  expect(screen.getByRole("button", { name: "3D" }).getAttribute("aria-pressed")).toBe("false");
  // It only looks: nothing to drag or to pick, and no bar of the object over the view.
  expect(viewports.at(-1)).toMatchObject({ selected: [], onSelect: undefined, onEdit: undefined });
  expect(screen.queryByRole("button", { name: "More" })).toBeNull();
  press("3D");
  expect(panel()).toBeNull();
  expect(viewportBridge.get().view).toBeNull();
  expect(said()).toBe("Left the seat. 3D is as you left it.");
  // The view was never another one, so its camera is not opened again.
  expect(views).toEqual([]);
  expect(viewports.at(-1)).toMatchObject({ selected: ["Bench"] });
  expect(onEdit).not.toHaveBeenCalled();
  expect(setSelected).not.toHaveBeenCalled();
});

it("moves along a row, between rows and into the next section, by button and by arrow key, and stops at the ends", () => {
  open([seating(), seating("circle", "Circle", 9)]);
  fireEvent.click(seat());
  const group = screen.getByRole("group", { name: "View from a seat" });
  const at = () => /Section (\w+), row (\w), seat (\d)/.exec(place()!)!.slice(1).join("");
  press("Next seat");
  expect(at()).toBe("StallsA3");
  expect(said()).toBe("Section Stalls, row A, seat 3 · eye 1.20 m above the scene floor.");
  expect(viewportBridge.get().view?.position).toMatchObject({ x: 0.5 });
  expect(screen.getByRole("button", { name: "Next seat" }).getAttribute("aria-disabled")).toBe("true");
  press("Next seat");
  expect(at()).toBe("StallsA3");
  fireEvent.keyDown(group, { key: "ArrowDown" });
  expect(place()).toBe("Section Stalls, row B, seat 3 · eye 1.50 m above the scene floor");
  fireEvent.keyDown(group, { key: "ArrowLeft" });
  expect(at()).toBe("StallsB2");
  press("Next row");
  expect(at()).toBe("CircleA2");
  press("Previous row"); press("Previous row");
  expect(at()).toBe("StallsA2");
  expect(screen.getByRole("button", { name: "Previous row" }).getAttribute("aria-disabled")).toBe("true");
});

it("calls a place in a standing area a person, as the Sightlines panel does", () => {
  open([standing]);
  fireEvent.click(seat());
  expect(place()).toMatch(/^Section Floor, row [A-Z], person \d+ · eye 1\.60 m above the scene floor$/);
  expect(screen.getByRole("button", { name: "Next person" })).toBeTruthy();
});

it("opens over Plan, Escape goes back to it, and the focus goes back to the button", async () => {
  const { views } = open([seating()], { view: "plan" });
  seat().focus();
  fireEvent.click(seat());
  expect(document.activeElement).toBe(screen.getByRole("button", { name: "Leave seat" }));
  fireEvent.keyDown(document.activeElement!, { key: "Escape" });
  expect(panel()).toBeNull();
  expect(said()).toBe("Left the seat. Plan is as you left it.");
  expect(views).toEqual([]);
  await waitFor(() => expect(document.activeElement).toBe(seat()));
  // From the page itself too.
  fireEvent.click(seat());
  act(() => (document.activeElement as HTMLElement).blur());
  fireEvent.keyDown(window, { key: "Escape" });
  expect(panel()).toBeNull();
  fireEvent.click(seat());
  press("Front");
  expect(views).toEqual(["front"]);
  expect(said()).toBe("Left the seat. Front is open.");
});

it.each([["changed", [seating("stalls", "Stalls", 6, { rows: 1 })]], ["removed", [object("Bench")]]])("goes back and says so once when the seating is %s", async (word, objects) => {
  const { redraw } = open([object("Bench"), seating()]);
  fireEvent.click(seat());
  // Another object may change: the view follows it.
  redraw({ scene: scene([object("Bench", { position: { x: 1, y: 0.25, z: 0 } }), seating()], { revision: 4 }) });
  expect(panel()).toBeTruthy();
  redraw({ scene: scene(objects, { revision: 5 }) });
  expect(panel()).toBeNull();
  expect(viewportBridge.get().view).toBeNull();
  expect(await screen.findByText(`The seating was ${word}. 3D is as you left it.`)).toBeTruthy();
  expect(said()).not.toMatch(/Left the seat/);
});

it("gives a panel its own view back, and gives way to another seat shown over it", () => {
  const shot: ViewOverride = { position: { x: 1, y: 1, z: 1 }, rotation: { x: 0, y: 0, z: 0 }, fov: 30 };
  viewportBridge.setView(shot);
  open([seating()]);
  fireEvent.click(seat());
  press("Leave seat");
  expect(viewportBridge.get().view).toBe(shot);
  fireEvent.click(seat());
  // As Ask does for the worst seat.
  const over: ViewOverride = { ...shot, label: "Row B", leave: () => {}, before: viewportBridge.get().view };
  act(() => viewportBridge.setView(over));
  expect(panel()).toBeNull();
  expect(viewportBridge.get().view).toBe(over);
  expect(over.before).toBe(shot);
});

it("leads to the Sightlines tab only where the scene has one", async () => {
  const { redraw } = open([seating()]);
  fireEvent.click(seat());
  expect(screen.queryByRole("button", { name: "Sightlines" })).toBeNull();
  press("Leave seat");
  const off = registerModePanel({ id: "stage-light", mode: "Light", disciplines: ["stage"], component: () => null });
  try {
    redraw({ panels: { groups: null, fields: () => null, keepFields: false, units: null, siteCount: 0, lights: (shown: boolean) => shown && <div data-testid="stage-light-panel"><button role="tab">Light plot</button><button role="tab">Sightlines</button></div> } });
    fireEvent.click(seat());
    press("Sightlines");
    expect(panel()).toBeNull();
    expect(viewportBridge.get().view).toBeNull();
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("tab", { name: "Sightlines" })));
  } finally { off(); }
});

it("has room for three views on a phone, and a sheet hides the controls without leaving the seat", () => {
  const { redraw } = open([object("Bench"), seating()], { mobile: true });
  expect(screen.getByRole("group", { name: "View" }).textContent).toBe("Plan3DSeat");
  fireEvent.click(seat());
  expect(panel()!.hidden).toBe(false);
  press("Scene tools");
  expect(panel()!.hidden).toBe(true);
  expect(viewportBridge.get().view).toBeTruthy();
  press("Scene tools");
  expect(panel()!.hidden).toBe(false);
  press("Leave seat");
  redraw({ view: "front" });
  expect(screen.getByRole("group", { name: "View" }).textContent).toBe("Plan3DFront");
});

it("keeps the seat when a panel under it lets go of its own view, and says so when another view takes the camera", () => {
  const shot: ViewOverride = { position: { x: 1, y: 1, z: 1 }, rotation: { x: 0, y: 0, z: 0 }, fov: 30 };
  viewportBridge.setView(shot);
  open([seating()]);
  fireEvent.click(seat());
  const camera = viewportBridge.get().view!.position;
  // As Sightlines does with a seat chosen there, at every edit of the scene.
  act(() => viewportBridge.setView(null));
  expect(panel()).toBeTruthy();
  expect(viewportBridge.get().view).toMatchObject({ position: camera, before: null });
  press("Next seat");
  expect(viewportBridge.get().view).toMatchObject({ position: { x: 0.5 }, before: null });
  press("Leave seat");
  expect(viewportBridge.get().view).toBeNull();
  fireEvent.click(seat());
  act(() => viewportBridge.setView(shot));
  expect(panel()).toBeNull();
  expect(viewportBridge.get().view).toBe(shot);
  expect(said()).toBe("Left the seat.");
});

it("says that the seat was left when the view changes by its shortcut, or the 3D view is lost", () => {
  const { redraw } = open([seating()]);
  fireEvent.click(seat());
  redraw({ view: "plan" });
  expect(panel()).toBeNull();
  expect(said()).toBe("Left the seat. Plan is open.");
  fireEvent.click(seat());
  act(() => (viewports.at(-1)!.onUnavailable as (lost: boolean) => void)(true));
  expect(panel()).toBeNull();
  expect(said()).toBe("Left the seat: the 3D view was lost.");
});

it("takes the arrow keys from the scene, the switch and the page, and leaves a field, a shortcut and a sheet alone", () => {
  open([seating()], { mobile: true });
  fireEvent.click(seat());
  const number = () => /seat (\d)/.exec(place()!)![1];
  const add = (html: string) => { const at = document.createElement("div"); at.innerHTML = html; document.body.append(at); const made = at.firstElementChild as HTMLElement; made.focus(); return made; };
  const field = add("<input>"), viewport = add('<div role="group" aria-label="Scene viewport" tabindex="-1"></div>');
  try {
    fireEvent.keyDown(viewport, { key: "ArrowRight" });
    expect(number()).toBe("3");
    viewport.blur();
    fireEvent.keyDown(document.body, { key: "ArrowLeft" });
    expect(number()).toBe("2");
    seat().focus();
    fireEvent.keyDown(seat(), { key: "ArrowLeft" });
    expect(number()).toBe("1");
    // Alt+arrow is the browser's own way back and forward.
    fireEvent.keyDown(seat(), { key: "ArrowRight", altKey: true });
    field.focus();
    fireEvent.keyDown(field, { key: "ArrowRight" });
    expect(number()).toBe("1");
    press("Scene tools");
    (document.activeElement as HTMLElement).blur();
    fireEvent.keyDown(document.body, { key: "ArrowRight" });
    expect(number()).toBe("1");
  } finally { field.parentElement!.remove(); viewport.parentElement!.remove(); }
});

it("keeps the time of the last save on a phone with seats: out of sight only where it is narrow", () => {
  const savedAt = new Date().toISOString(), clock = savedClock(savedAt), { redraw } = open([object("Bench")], { mobile: true });
  const time = () => screen.getByTestId("guided-save-state").querySelector('[aria-hidden].max-\\[379px\\]\\:hidden, [aria-hidden].max-\\[559px\\]\\:hidden')!.className;
  redraw({ savedAt });
  expect(time()).toBe("max-[379px]:hidden");
  redraw({ savedAt, scene: scene([seating()]) });
  expect(time()).toBe("max-[559px]:hidden");
  expect(screen.getByTestId("guided-save-state").querySelector("span[title] > .sr-only")!.textContent).toContain(clock);
});
