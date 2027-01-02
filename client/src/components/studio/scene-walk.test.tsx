import { cleanup, fireEvent, render, renderHook, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Scene, SceneObject } from "@shared/scene";
import { EXPERIENCE_KEY, newExperience } from "@shared/lens/experience/saved";
import { PLAYBACK_SETTINGS_KEY } from "@shared/playback/score";
import { seconds } from "@shared/playback/ticks";
import { useToast } from "@/hooks/use-toast";
import { queryClient } from "@/lib/queryClient";
import { SceneWalk } from "./scene-walk";
import { viewportBridge } from "./viewport-bridge";

const bounds = { width: 20, depth: 12, height: 6 };
const box = (id: string, extra: Partial<SceneObject>): SceneObject => ({
  id, parentId: null, name: id, group: "set", role: "", kind: "box", params: {}, position: { x: 0, y: 1, z: 0 }, size: { width: 1, height: 2, depth: 1 },
  rotation: { x: 0, y: 0, z: 0 }, status: "draft", provenance: "exact", asset: null, material: null, notes: null, visible: true, locked: false, ...extra,
});
const square = (x: number, z: number, half: number) => [{ x: x - half, z: z - half }, { x: x + half, z: z - half }, { x: x + half, z: z + half }, { x: x - half, z: z + half }];
const room = (id: string, name: string, outline: { x: number; z: number }[]) => ({ id, name, kind: "experience" as const, outline, objectIds: [], notes: "" });
const plan = { ...newExperience({ bounds }, "exhibition-event"), zones: [
  room("hall", "Hall", square(-6, 0, 2)),
  room("full", "Full room", square(6, 0, 2)),
  // Bent: the average of its corners is outside it.
  room("bent", "Bent room", [{ x: -3, z: -5 }, { x: 3, z: -5 }, { x: 3, z: -4.5 }, { x: -2.5, z: -4.5 }, { x: -2.5, z: 3 }, { x: -3, z: 3 }]),
] };
const scene: Scene = { id: "walk-scene", projectId: "project", title: "Synthetic gallery", discipline: "stage", revision: 1, bounds, settings: { [EXPERIENCE_KEY]: plan },
  objects: [box("Plinth", { position: { x: 6, y: 1, z: 0 } }), box("Deck", { kind: "platform", position: { x: 0, y: 0.5, z: 0 }, size: { width: 2, height: 1, depth: 2 } })] };

type Stop = { id: string; name: string; position: { x: number; y: number; z: number }; target: { x: number; y: number; z: number }; fov: number | null; takeId: null };
const stop = (id: string, name: string, x: number, y: number, z: number, target = { x: x + 3, y, z }): Stop => ({ id, name, position: { x, y, z }, target, fov: null, takeId: null });
let stored: Stop[], calls: { method: string; body?: { revision?: string; viewpoints: Partial<Stop>[] } }[], intercept: ((method: string) => Response | Promise<Response> | undefined) | null;
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

beforeEach(() => {
  stored = []; calls = []; intercept = null;
  queryClient.clear();
  // jsdom has neither; the list needs both.
  Element.prototype.scrollIntoView = vi.fn();
  Element.prototype.hasPointerCapture = vi.fn(() => false);
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
    expect(url).toBe("/api/scenes/walk-scene/viewpoints");
    const method = init?.method ?? "GET", body = init?.body ? JSON.parse(String(init.body)) : undefined;
    calls.push({ method, body });
    const instead = await intercept?.(method);
    if (instead) return instead;
    if (method === "PUT") stored = body.viewpoints.map((v: Stop, i: number) => ({ ...v, fov: v.fov ?? null, id: v.id ?? `vp-new-${i}`, takeId: null }));
    return json({ viewpoints: stored, cameras: [], revision: stored.map((v) => v.id).join() });
  }));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

function walk(over: Partial<Parameters<typeof SceneWalk>[0]> = {}) {
  const announce = vi.fn(), onStop = vi.fn();
  render(<SceneWalk scene={scene} mobile={false} announce={announce} onStop={onStop} {...over} />);
  return { announce, onStop };
}
const view = () => viewportBridge.get().view!;
async function standAt(name: string) {
  fireEvent.keyDown(screen.getByRole("combobox", { name: /Stand at/ }), { key: "Enter" });
  const option = await screen.findByRole("option", { name });
  fireEvent.keyDown(option, { key: "Enter" });
  await waitFor(() => expect(screen.queryByRole("listbox")).toBeNull());
}
const puts = () => calls.filter((c) => c.method === "PUT");

it("starts at the usual place and stands in the middle of a chosen room, a bent one too", async () => {
  const { announce } = walk();
  expect(view().position).toEqual({ x: 0, y: 1.6, z: 5 });
  await standAt("Hall");
  expect(view().position).toEqual({ x: -6, y: 1.6, z: 0 });
  expect(announce).toHaveBeenLastCalledWith("Standing at the middle of Hall.");
  expect(screen.getByTestId("scene-walk-place").textContent).toContain("Hall");
  await standAt("Bent room");
  expect(screen.getByTestId("scene-walk-place").textContent).toContain("Bent room");
  await standAt("The usual start");
  expect(view().position).toEqual({ x: 0, y: 1.6, z: 5 });
  expect(puts()).toEqual([]);
});

it("uses the nearest free place when the middle of a room is taken, and says so", async () => {
  const { announce } = walk();
  await standAt("Full room");
  const { x, z } = view().position, away = Math.hypot(x - 6, z);
  expect(away).toBeGreaterThan(0.7);
  expect(away).toBeLessThan(1.6);
  const note = screen.getByText(/There is no free place at the middle of Full room\. You are at the nearest one, .* away\./);
  expect(announce).toHaveBeenLastCalledWith(note.textContent);
});

it("stands at a saved view, looking its way: on a deck, from a seat, and below one saved from above", async () => {
  stored = [stop("vp-deck", "On the deck", 0, 2.6, 0), stop("vp-seat", "Front bench", -5, 1.2, 4), stop("vp-high", "From above", -8, 5, 4)];
  walk();
  await waitFor(() => expect(calls).toHaveLength(1));
  await standAt("On the deck");
  expect(view()).toMatchObject({ position: { x: 0, y: 2.6, z: 0 }, rotation: { y: -90 } });
  await standAt("Front bench");
  expect(view().position).toEqual({ x: -5, y: 1.2, z: 4 });
  expect(screen.getByRole("button", { name: /^Seated/ }).getAttribute("aria-pressed")).toBe("true");
  fireEvent.click(screen.getByRole("button", { name: "Standing" }));
  await standAt("From above");
  expect(view().position).toEqual({ x: -8, y: 1.6, z: 4 });
  expect(screen.getByText("This view was saved from 5.0 m up. You see it from 1.6 m.")).toBeTruthy();
});

it("changes only the eye height for somebody seated", () => {
  walk();
  const from = view();
  fireEvent.click(screen.getByRole("button", { name: "Seated, 1.20 m" }));
  expect(view()).toEqual({ ...from, position: { ...from.position, y: 1.2 } });
  expect(screen.getByTestId("scene-walk-place").textContent).toContain("eye height 1.2 m");
  expect(screen.getByText(/you still move as if standing/)).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Standing" }));
  expect(view()).toEqual(from);
});

it("lets go of the chosen place after a step, so it can be chosen again, and letters still walk", async () => {
  walk();
  await standAt("Hall");
  const list = screen.getByRole("combobox", { name: /Stand at/ });
  expect(list.textContent).toBe("Hall");
  fireEvent.keyDown(list, { key: "w" });
  await waitFor(() => expect(view().position.z).toBeLessThan(-0.1));
  fireEvent.keyUp(list, { key: "w" });
  await waitFor(() => expect(list.textContent).toBe("Choose a place"));
});

it("says who will see a view before saving it, then adds it after the others", async () => {
  stored = [stop("vp-old", "From the door", 1, 1.6, 4)];
  const { announce, onStop } = walk();
  await standAt("Hall");
  fireEvent.click(screen.getByRole("button", { name: "Seated, 1.20 m" }));
  fireEvent.click(screen.getByRole("button", { name: "Save this view for reviewers" }));
  expect(screen.getByText(/Every open review link of this scene will show this view, also links you have sent already/)).toBeTruthy();
  const name = screen.getByRole("textbox", { name: "Name" }) as HTMLInputElement;
  expect(name.value).toBe("Hall view, seated");
  // Letters belong to the name, and Escape closes the question, not the walk.
  const at = view().position.z;
  fireEvent.keyDown(name, { key: "w" });
  fireEvent.keyDown(name, { key: "Escape" });
  expect([onStop.mock.calls.length, puts().length, view().position.z]).toEqual([0, 0, at]);
  expect(document.activeElement).toBe(screen.getByRole("button", { name: "Save this view for reviewers" }));
  fireEvent.click(screen.getByRole("button", { name: "Save this view for reviewers" }));
  fireEvent.change(screen.getByRole("textbox", { name: "Name" }), { target: { value: " From a seat " } });
  fireEvent.click(screen.getByRole("button", { name: "Save view" }));
  await screen.findByText("“From a seat” is saved. Reviewers can choose it.");
  expect(announce).toHaveBeenLastCalledWith("“From a seat” is saved. Reviewers can choose it.");
  const [old, added] = puts()[0].body!.viewpoints;
  expect(old).toEqual({ id: "vp-old", name: "From the door", position: { x: 1, y: 1.6, z: 4 }, target: { x: 4, y: 1.6, z: 4 }, fov: null });
  expect(added).toEqual({ name: "From a seat", position: { x: -6, y: 1.2, z: 0 }, target: { x: -6, y: 1.2, z: -3 }, fov: 70 });
  // It can be stood at straight away.
  await waitFor(() => expect(queryClient.isFetching()).toBe(0));
  await standAt("From a seat");
});

it("keeps the name when the list was changed somewhere else, and adds the view to the new list on the next try", async () => {
  walk();
  await waitFor(() => expect(calls).toHaveLength(1));
  fireEvent.click(screen.getByRole("button", { name: "Save this view for reviewers" }));
  fireEvent.change(screen.getByRole("textbox", { name: "Name" }), { target: { value: "From a seat" } });
  // Another tab saves between this walk's read and its write.
  intercept = (method) => { if (method !== "PUT") return undefined; intercept = null; stored = [stop("vp-other", "From the other tab", 1, 1.6, 4)]; return json({ error: "The list was changed somewhere else in the meantime." }, 409); };
  fireEvent.click(screen.getByRole("button", { name: "Save view" }));
  expect((await screen.findByRole("alert")).textContent).toBe("The view was not saved. The list was changed somewhere else in the meantime. Save it again to add it to the new list.");
  expect((screen.getByRole("textbox", { name: "Name" }) as HTMLInputElement).value).toBe("From a seat");
  fireEvent.click(await screen.findByRole("button", { name: "Save view" }));
  await screen.findByText(/is saved\. Reviewers can choose it/);
  expect(stored.map((v) => v.name)).toEqual(["From the other tab", "From a seat"]);
  // Each save names the list it was made from.
  expect(puts().map((c) => c.body!.revision)).toEqual(["", "vp-other"]);
});

it("never says a refused, unanswered or full save worked", async () => {
  stored = Array.from({ length: 50 }, (_, i) => stop(`vp-${i}`, `View ${i}`, 0, 1.6, 4));
  walk();
  fireEvent.click(screen.getByRole("button", { name: "Save this view for reviewers" }));
  const save = async (expected: RegExp) => {
    fireEvent.click(await screen.findByRole("button", { name: "Save view" }));
    await waitFor(() => expect(screen.getByRole("alert").textContent).toMatch(expected));
  };
  await save(/at most 50 saved views/);
  expect(puts()).toEqual([]);
  stored = [];
  intercept = (method) => (method === "PUT" ? json({ error: "Not now" }, 503) : undefined);
  await save(/The view was not saved\. Not now/);
  intercept = (method) => { if (method === "PUT") throw new TypeError("Failed to fetch"); return undefined; };
  await save(/could not be reached.*may have been saved/);
  intercept = () => json({ error: "Not now" }, 503);
  await save(/The view was not saved\. Not now/);
});

it("on a phone keeps the scene clear until the places are asked for, and says when views did not load", async () => {
  intercept = () => json({ error: "Not now" }, 503);
  walk({ mobile: true });
  const more = screen.getByRole("button", { name: "Place and view" });
  expect(screen.queryByRole("combobox")).toBeNull();
  fireEvent.click(more);
  expect(more.getAttribute("aria-expanded")).toBe("true");
  expect(await screen.findByText(/saved views could not be loaded/)).toBeTruthy();
  fireEvent.keyDown(screen.getByRole("combobox", { name: /Stand at/ }), { key: "Enter" });
  expect(within(await screen.findByRole("listbox")).getAllByRole("option").map((o) => o.textContent)).toEqual(["The usual start", "Hall", "Full room", "Bent room"]);
});

it("keeps the name being typed while the phone's section is folded, and opens it again when a save fails", async () => {
  walk({ mobile: true });
  const more = screen.getByRole("button", { name: "Place and view" });
  fireEvent.click(more);
  fireEvent.click(screen.getByRole("button", { name: "Save this view for reviewers" }));
  fireEvent.change(screen.getByRole("textbox", { name: "Name" }), { target: { value: "From the aisle" } });
  fireEvent.click(more);
  expect(screen.queryByRole("textbox")).toBeNull();
  fireEvent.click(more);
  expect((screen.getByRole("textbox", { name: "Name" }) as HTMLInputElement).value).toBe("From the aisle");
  let answer = (_: Response) => {};
  intercept = (method) => (method === "PUT" ? new Promise((resolve) => { answer = resolve; }) : undefined);
  fireEvent.click(screen.getByRole("button", { name: "Save view" }));
  await waitFor(() => expect(puts()).toHaveLength(1));
  fireEvent.click(more);
  answer(json({ error: "Not now" }, 503));
  expect((await screen.findByRole("alert")).textContent).toBe("The view was not saved. Not now");
  expect(more.getAttribute("aria-expanded")).toBe("true");
  expect((screen.getByRole("textbox", { name: "Name" }) as HTMLInputElement).value).toBe("From the aisle");
});

it("says that a save failed when the walk was stopped before the answer", async () => {
  const { result } = renderHook(() => useToast());
  const { unmount } = render(<SceneWalk scene={scene} mobile={false} announce={vi.fn()} onStop={vi.fn()} />);
  let answer = (_: Response) => {};
  intercept = (method) => (method === "PUT" ? new Promise((resolve) => { answer = resolve; }) : undefined);
  fireEvent.click(screen.getByRole("button", { name: "Save this view for reviewers" }));
  fireEvent.click(screen.getByRole("button", { name: "Save view" }));
  await waitFor(() => expect(puts()).toHaveLength(1));
  unmount();
  answer(json({ error: "Not now" }, 503));
  await waitFor(() => expect(result.current.toasts[0]).toMatchObject({ title: "“Visitor view” for reviewers", description: "The view was not saved. Not now" }));
});

it("closes only the save form with Escape on its buttons, and keeps the focus there after a failed save", async () => {
  const { onStop } = walk();
  const opener = () => screen.getByRole("button", { name: "Save this view for reviewers" });
  for (const name of ["Cancel", "Save view"]) {
    fireEvent.click(opener());
    fireEvent.keyDown(screen.getByRole("button", { name }), { key: "Escape" });
    expect(document.activeElement).toBe(opener());
  }
  fireEvent.click(opener());
  let answer = (_: Response) => {};
  intercept = (method) => (method === "PUT" ? new Promise((resolve) => { answer = resolve; }) : undefined);
  const save = screen.getByRole("button", { name: "Save view" });
  save.focus();
  fireEvent.click(save);
  await waitFor(() => expect(puts()).toHaveLength(1));
  // A disabled button would let the focus go; pressing again does not save twice.
  expect(save).toHaveProperty("disabled", false);
  fireEvent.click(save);
  fireEvent.keyDown(save, { key: "Escape" });
  answer(json({ error: "Not now" }, 503));
  await screen.findByRole("alert");
  expect(document.activeElement).toBe(save);
  expect([puts().length, onStop.mock.calls.length]).toEqual([1, 0]);
  fireEvent.keyDown(save, { key: "Escape" });
  fireEvent.keyDown(opener(), { key: "Escape" });
  expect(onStop).toHaveBeenCalledTimes(1);
});

it("keeps the chosen place and its note when only Shift is pressed", async () => {
  walk();
  await standAt("Full room");
  const list = screen.getByRole("combobox", { name: /Stand at/ }), frames = () => new Promise((resolve) => setTimeout(resolve, 400));
  fireEvent.keyDown(list, { key: "Shift" });
  await frames();
  fireEvent.keyUp(list, { key: "Shift" });
  await frames();
  expect(list.textContent).toBe("Full room");
  expect(screen.getByText(/You are at the nearest one/)).toBeTruthy();
});

it("suggests a name no longer than the server takes", async () => {
  walk({ scene: { ...scene, settings: { [EXPERIENCE_KEY]: { ...plan, zones: [room("long", "R".repeat(130), square(-6, 0, 2))] } } } });
  await standAt("R".repeat(130));
  fireEvent.click(screen.getByRole("button", { name: "Seated, 1.20 m" }));
  fireEvent.click(screen.getByRole("button", { name: "Save this view for reviewers" }));
  expect((screen.getByRole("textbox", { name: "Name" }) as HTMLInputElement).value).toBe(`${"R".repeat(107)} view, seated`);
});

/** The 3D view's canvas, as the viewport marks it. */
function canvas() {
  const domElement = document.body.appendChild(document.createElement("canvas"));
  Object.defineProperty(domElement, "clientHeight", { value: 700 });
  domElement.dataset.view = "perspective";
  return { domElement, done: () => domElement.remove() };
}
const drag = (el: Element, type: string, x: number, y: number, pointerType: string) => fireEvent(el, Object.assign(new MouseEvent(type, { bubbles: true, clientX: x, clientY: y, button: 0 }), { pointerId: 7, pointerType }));

it("looks round with a drag on the scene, by mouse and by finger, and not from the panel", async () => {
  const { domElement, done } = canvas();
  walk({ mobile: true });
  for (const [kind, yaw, pitch] of [["mouse", 10, 5], ["touch", 20, 10]] as const) {
    drag(domElement, "pointerdown", 100, 100, kind);
    drag(domElement, "pointermove", 200, 150, kind);
    // 700 px high is 70 degrees, so 100 px is 10.
    await waitFor(() => { expect(view().rotation.y).toBeCloseTo(yaw, 6); expect(view().rotation.x).toBeCloseTo(pitch, 6); });
    drag(domElement, "pointerup", 200, 150, kind);
  }
  drag(domElement, "pointermove", 400, 400, "mouse");
  drag(screen.getByTestId("scene-walk"), "pointerdown", 0, 0, "mouse");
  drag(screen.getByTestId("scene-walk"), "pointermove", 300, 0, "mouse");
  await new Promise((r) => setTimeout(r, 60));
  expect(view().rotation).toEqual({ x: 10, y: 20, z: 0 });
  done();
});

it("names what is ahead with F or its button, until the next step", async () => {
  const front = { ...scene, objects: [box("Ticket desk", { position: { x: 0, y: 1, z: 3 } })] };
  const { announce } = walk({ scene: front });
  fireEvent.keyDown(window, { key: "f" });
  // The walk starts at z = 5 and the desk's front is at 3.5.
  expect(screen.getByTestId("scene-walk-ahead").textContent).toBe("Ahead of you: Ticket desk, 1.5 m away.");
  expect(announce).toHaveBeenLastCalledWith("Ahead of you: Ticket desk, 1.5 m away.");
  fireEvent.keyDown(window, { key: "q" });
  await waitFor(() => expect(view().rotation.y).toBeGreaterThan(20));
  fireEvent.keyUp(window, { key: "q" });
  expect(screen.queryByTestId("scene-walk-ahead")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "What is ahead?" }));
  expect(screen.getByTestId("scene-walk-ahead").textContent).toMatch(/Nothing is within reach|Ticket desk/);
});

it("walks where a cue has put things, not where the scene has them", async () => {
  // The screen stands right in front, and the score begins with it 5 m to the side.
  const score = { version: 1, frameRate: { num: 25, den: 1 }, durationTicks: seconds(60), loop: null,
    tracks: [{ id: "aside", target: { kind: "object", id: "Screen" }, param: "move-x", base: 5 }],
    cues: [{ id: "end", label: "End", order: 0, trigger: { type: "time", at: seconds(50) }, changes: [] }] };
  walk({ scene: { ...scene, settings: { [PLAYBACK_SETTINGS_KEY]: score }, objects: [box("Screen", { position: { x: 0, y: 1, z: 4 }, size: { width: 4, height: 2, depth: 0.2 } })] } });
  const start = view().position.z;
  fireEvent.keyDown(window, { key: "w" });
  await new Promise((r) => setTimeout(r, 900));
  expect(view().position.z).toBeGreaterThan(4.3);
  fireEvent.click(screen.getByRole("button", { name: "Play cues" }));
  await waitFor(() => expect(view().position.z).toBeLessThan(3.8), { timeout: 3000 });
  expect(start).toBe(5);
  fireEvent.keyUp(window, { key: "w" });
});

it("jumps with J, Space off a button, and the Jump button, only in a game scene", async () => {
  walk();
  expect(screen.queryByRole("button", { name: "Jump" })).toBeNull();
  cleanup();
  walk({ scene: { ...scene, discipline: "game" } });
  const eye = view().position.y, leaps = async (go: () => void) => {
    go();
    await waitFor(() => expect(view().position.y).toBeGreaterThan(eye + 0.3));
    await waitFor(() => expect(view().position.y).toBeCloseTo(eye, 6));
  };
  await leaps(() => fireEvent.keyDown(window, { key: "j" }));
  await leaps(() => fireEvent.keyDown(document.body, { key: " " }));
  await leaps(() => fireEvent.click(screen.getByRole("button", { name: "Jump" })));
  // On a button Space presses it, so it must not jump.
  fireEvent.keyDown(screen.getByRole("button", { name: "Stop walking" }), { key: " " });
  await new Promise((r) => setTimeout(r, 80));
  expect(view().position.y).toBeCloseTo(eye, 6);
});

it("saves the way somebody looks up, not only the way they face", async () => {
  walk();
  fireEvent.keyDown(window, { key: "PageUp" });
  await waitFor(() => expect(view().rotation.x).toBeGreaterThan(20));
  fireEvent.keyUp(window, { key: "PageUp" });
  await new Promise((r) => setTimeout(r, 350));
  const tilt = (view().rotation.x * Math.PI) / 180, y = view().position.y;
  fireEvent.click(screen.getByRole("button", { name: "Save this view for reviewers" }));
  fireEvent.click(screen.getByRole("button", { name: "Save view" }));
  await waitFor(() => expect(puts()).toHaveLength(1));
  expect(puts()[0].body!.viewpoints[0].target!.y).toBeCloseTo(y + Math.sin(tilt) * 3, 6);
});

it("in a proposal says all the time that it is not saved, also with no place to stand, and keeps nothing", () => {
  const onEdit = vi.fn(), crowded = { ...scene, objects: [box("Block", { position: { x: 0, y: 3, z: 0 }, size: { width: 20, height: 6, depth: 12 } })] };
  walk({ proposal: "Proposal, not saved.", onEdit, mobile: true });
  const place = screen.getByRole("button", { name: "Place and view" });
  for (const _ of ["folded", "open"]) {
    expect(screen.getByTestId("walk-proposal").textContent).toBe("Proposal, not saved.");
    fireEvent.click(place);
  }
  fireEvent.click(place);
  expect(screen.queryByRole("button", { name: /Save this view|Start walks here|Remove start point/ })).toBeNull();
  // Looking is all there.
  expect(screen.getByRole("button", { name: "Check what can be reached" })).toBeTruthy();
  cleanup();
  const { announce } = walk({ proposal: "Proposal, not saved.", onEdit, scene: crowded });
  expect(screen.getByRole("alert").textContent).toBe("There is no free place to stand in this proposal.");
  expect(screen.getByTestId("walk-proposal")).toBeTruthy();
  expect(announce).toHaveBeenLastCalledWith("There is no free place to stand in this proposal. Escape closes.");
  expect(screen.getByRole("button", { name: "Back to the proposal" })).toBeTruthy();
  expect([onEdit.mock.calls, puts()]).toEqual([[], []]);
});
