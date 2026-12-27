import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { useState } from "react";
import * as THREE from "three";
import { afterEach, expect, it, vi } from "vitest";
import { ASSUMED_SIZES_KEY, openParts, type AssumedSizes } from "@shared/assumed-sizes";
import "@shared/registrations";
import { applyOps, type Scene, type SceneObject, type SceneOp } from "@shared/scene";
import { assumedOutlines, outlinedBoxes } from "./assumed-outlines";
import { quietScenes } from "./guided-studio";
import { Guided, guidedTools } from "./guided-studio.fixture";
import type { PrecisionAt } from "./precision-panel";
import type { ViewportExtras } from "./viewport";

const viewports: { extras?: ViewportExtras }[] = [];
vi.mock("./viewport", () => ({ Viewport: (props: (typeof viewports)[number]) => { viewports.push(props); return null; } }));
afterEach(() => { cleanup(); quietScenes.clear(); viewports.length = 0; });

const object = (id: string, size: SceneObject["size"], extra: Partial<SceneObject> = {}): SceneObject => ({
  id, parentId: null, name: id, group: "set", role: "", kind: "box", params: {}, position: { x: 0, y: size.height / 2, z: 0 }, size, rotation: { x: 0, y: 0, z: 0 },
  status: "blockout", provenance: "exact", asset: null, material: null, notes: null, visible: true, locked: false, ...extra });
const one = { width: 1, depth: 1, height: 1 };
const marks: AssumedSizes = { version: 1, room: { assumed: { height: 4 } }, parts: [{ ids: ["c1", "c2"], assumed: one }, { ids: ["wall"], assumed: { height: 2 } }] };
const made = (extra: Partial<Scene> = {}): Scene => ({ id: "s", projectId: "p", title: "Room", discipline: "stage", revision: 3, bounds: { width: 12, depth: 8, height: 4 }, settings: { [ASSUMED_SIZES_KEY]: marks },
  objects: [object("c1", one, { name: "Chair 1", position: { x: -3, y: 0.5, z: 0 } }), object("c2", one, { name: "Chair 2", position: { x: -1, y: 0.5, z: 0 } }), object("wall", { width: 3, depth: 0.1, height: 2 }, { name: "Wall", kind: "wall", position: { x: 3, y: 1, z: 0 } })], ...extra });

function show(options: { scene?: Scene; mobile?: boolean; selected?: string[]; precision?: PrecisionAt; askWaiting?: boolean; extras?: ViewportExtras } = {}) {
  const edits: SceneOp[][] = [], setSelected = vi.fn();
  let reset = (_: Scene) => {};
  function Page() {
    const [scene, setScene] = useState(options.scene ?? made());
    reset = setScene;
    return <Guided scene={scene} selected={options.selected ?? []} tool="select" mobile={options.mobile ?? false} onSelect={vi.fn()} setSelected={setSelected} disabled={false} assetUrl={(key) => key}
      onEdit={(ops, saved) => { edits.push(ops); setScene((now) => ({ ...applyOps(now, ops), revision: now.revision + 1 })); saved?.(); }}
      history={{ pending: false, canUndo: false, canRedo: false, undo: async () => {}, redo: async () => {} }} connection="live" view="perspective" onViewChange={vi.fn()} onCamera={vi.fn()} onWorkspace={vi.fn()} onNext={vi.fn()}
      tools={guidedTools()} placeKeyAvailable guidedRef={{ current: null }} precision={options.precision} askWaiting={options.askWaiting} extras={options.extras} ask={<input aria-label="Command" />} />;
  }
  render(<Page />);
  return { edits, setSelected, reset: (scene: Scene) => act(() => reset(scene)) };
}
const strip = () => screen.queryByRole("region", { name: "Assumed sizes" });
const press = (name: string | RegExp) => fireEvent.click(screen.getByRole("button", { name }));
const setting = (ops: SceneOp[]) => (ops.find((op) => op.type === "set scene setting") as { value: AssumedSizes } | undefined)?.value;

it("counts parts, and accepts them all in one edit", async () => {
  const { edits } = show();
  expect(strip()!.textContent).toContain("3 parts have assumed sizes");
  screen.getByRole("button", { name: "Accept all" }).focus();
  press("Accept all");
  expect(edits).toHaveLength(1);
  expect(edits[0].map((op) => op.type)).toEqual(["set scene setting"]);
  expect(setting(edits[0])).toMatchObject({ room: { accepted: ["height"] }, parts: [{ accepted: ["width", "depth", "height"] }, { accepted: ["height"] }] });
  expect(strip()).toBeNull();
  // The line is gone with its button: the focus is on the way to the parts.
  await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("button", { name: "Precision" })));
});

it("gives way to a selection, a proposal, a walk and Not now, and is not there without marks", () => {
  for (const options of [{ selected: ["wall"] }, { askWaiting: true }]) {
    show(options);
    expect(strip(), JSON.stringify(options)).toBeNull();
    expect(viewports.at(-1)!.extras, JSON.stringify(options)).toBeUndefined();
    cleanup();
  }
  show();
  press("Walk the stage");
  expect(strip()).toBeNull();
  press("Stop walking");
  expect(viewports.at(-1)!.extras).toBeTruthy();
  press("Not now");
  expect(strip()).toBeNull();
  // Without its words a dashed line would say nothing.
  expect(viewports.at(-1)!.extras).toBeUndefined();
  cleanup();
  show();
  expect(strip()).toBeNull();
  cleanup();
  show({ scene: made({ settings: {} }), precision: { at: "top" } });
  expect(strip()).toBeNull();
  expect(screen.queryByRole("button", { name: /^Parts and sizes/ })).toBeNull();
});

it("changes every unit of a part in one edit, keeps what was not typed, and leaves the base where it is", () => {
  const { edits } = show();
  press("Check them");
  expect(screen.getByRole("group", { name: /^1 of 3 · The room: height 4\.00 m/ }).textContent).toContain("To change it, start a new scene.");
  press("Leave it assumed");
  const part = screen.getByRole("group", { name: /^2 of 3 · Chair, 2 of them: 1\.00 × 1\.00 × 1\.00 m/ });
  fireEvent.change(within(part).getByLabelText("height"), { target: { value: "1.4" } });
  press("Use 1.40 m, keep the rest");
  expect(edits).toHaveLength(1);
  expect(edits[0]).toMatchObject([
    { type: "resize", id: "c1", size: { ...one, height: 1.4 } }, { type: "move", id: "c1", position: { y: 0.7 } },
    { type: "resize", id: "c2", size: { ...one, height: 1.4 } }, { type: "move", id: "c2", position: { y: 0.7 } }, { type: "set scene setting" }]);
  // The new height is nobody's assumption, and an undo of it is not an acceptance.
  expect(setting(edits[0])!.parts[0].accepted).toEqual(["width", "depth"]);
  expect(screen.getByRole("group", { name: /^3 of 3 · Wall: height 2\.00 m/ })).toBeTruthy();
});

it("leaves a unit alone that was resized before", () => {
  const scene = made();
  scene.objects[0] = object("c1", { ...one, width: 2 }, { name: "Chair 1", position: { x: -3, y: 0.5, z: 0 } });
  const { edits } = show({ scene });
  press("Check them");
  press("Leave it assumed");
  fireEvent.change(screen.getByLabelText("width"), { target: { value: "1.5" } });
  press("Use 1.50 m, keep the rest");
  expect(edits[0].flatMap((op) => op.type === "resize" ? [op.id] : [])).toEqual(["c2"]);
});

it("comes back to a part whose edit was refused, without taking the focus from Ask", () => {
  const { reset } = show(), before = made();
  press("Check them");
  press("Keep");
  expect(screen.getByRole("group", { name: /Chair/ })).toBeTruthy();
  screen.getByLabelText("Command").focus();
  fireEvent.keyDown(document.activeElement!, { key: "x" });
  reset(before);
  expect(screen.getByRole("group", { name: /The room/ })).toBeTruthy();
  expect(document.activeElement).toBe(screen.getByLabelText("Command"));
});

it("says why a locked part has no new size, and still accepts it", () => {
  const scene = made();
  scene.objects[2] = { ...scene.objects[2], locked: true };
  const { edits } = show({ scene });
  press("Check them"); press("Leave it assumed"); press("Leave it assumed");
  const part = screen.getByRole("group", { name: /Wall/ });
  expect(part.textContent).toContain("Wall is locked. Unlock it to change its size.");
  expect((within(part).getByLabelText("height") as HTMLInputElement).disabled).toBe(true);
  press("Keep");
  expect(setting(edits[0])!.parts[1].accepted).toEqual(["height"]);
});

it("lists the room and every part in Precision, and takes an acceptance back on the same button", () => {
  const { edits } = show({ precision: { at: "sizes" }, selected: ["wall"] });
  const rows = () => within(screen.getByRole("list", { name: "Parts and sizes" })).getAllByRole("listitem").map((row) => row.querySelector("span, div")!.parentElement!.textContent);
  expect(rows()).toEqual([expect.stringMatching(/^The room12\.00 × 8\.00 × 4\.00 m · Assumed/), expect.stringMatching(/^Chair, 2 of them1\.00 × 1\.00 × 1\.00 m · Assumed/), expect.stringMatching(/^Wall3\.00 × 0\.10 × 2\.00 m · Assumed/)]);
  const accept = screen.getByRole("button", { name: "Accept: The room" });
  accept.focus();
  fireEvent.click(accept);
  expect(rows()[0]).toContain("You accepted it");
  expect(document.activeElement).toBe(screen.getByRole("button", { name: "Mark as assumed again: The room" }));
  fireEvent.click(document.activeElement!);
  expect(setting(edits[1])!.room).toEqual({ assumed: { height: 4 } });
  expect(rows()[0]).toContain("Assumed");
});

it("takes the focus into a check opened from Precision, and gives it back", async () => {
  show({ precision: { at: "sizes" } });
  for (const line of ["shown", "put away"]) {
    if (line === "put away") {
      press("Not now");
      (document.activeElement as HTMLElement).blur();
      await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("button", { name: "Precision" })));
    }
    const button = within(screen.getByRole("list", { name: "Parts and sizes" }).parentElement!).getByRole("button", { name: "Check them" });
    button.focus();
    fireEvent.click(button);
    const keep = screen.getByRole("button", { name: "Keep" });
    expect(document.activeElement, line).toBe(keep);
    // Pressed again while the check is open.
    button.focus();
    fireEvent.click(button);
    expect(document.activeElement, line).toBe(keep);
    fireEvent.keyDown(keep, { key: "Escape" });
    await waitFor(() => expect(document.activeElement, line).toBe(button));
  }
});

it("draws one set of dashed lines, the same function while no line moves, and a proposal's first", () => {
  const { reset } = show(), last = () => viewports.at(-1)!.extras!;
  const first = last(), world = new THREE.Scene();
  const clear = first({ world } as never) as () => void;
  expect(world.children.map((line) => line.userData.assumed)).toEqual([4]);
  clear();
  expect(world.children).toEqual([]);
  reset({ ...made(), revision: 4, title: "Room two" });
  expect(last()).toBe(first);
  // While one part is checked only that one is outlined.
  press("Check them"); press("Leave it assumed");
  expect(last()).not.toBe(first);
  cleanup();
  const proposal: ViewportExtras = () => {};
  show({ extras: proposal });
  expect(last()).toBe(proposal);
});

it("outlines what is drawn: not a hidden object, and only the selection when that is alone", () => {
  const scene = made();
  scene.objects[0] = { ...scene.objects[0], visible: false };
  const parts = openParts(scene);
  expect(outlinedBoxes(scene, parts)).toHaveLength(3);
  expect(outlinedBoxes(scene, parts, ["wall"])).toEqual([{ position: scene.objects[2].position, size: scene.objects[2].size, rotation: scene.objects[2].rotation }]);
  expect(assumedOutlines([])).toBeUndefined();
});

it("is in Scene tools on a phone, also with something selected", () => {
  show({ mobile: true, selected: ["wall"] });
  expect(strip()).toBeNull();
  expect(viewports.at(-1)!.extras).toBeUndefined();
  press("Scene tools");
  expect(viewports.at(-1)!.extras).toBeTruthy();
  expect(screen.getByRole("region", { name: "Scene tools" }).contains(strip())).toBe(true);
  press("Check 3 parts");
  expect(screen.getByRole("group", { name: /The room/ })).toBeTruthy();
});

it("says of an assumed room only what the marks say", () => {
  const room = (assumed: AssumedSizes["parts"][number]["assumed"]) => made({ settings: { [ASSUMED_SIZES_KEY]: { version: 1, room: { assumed }, parts: [] } } });
  for (const [assumed, text] of [[{ width: 12, depth: 8, height: 4 }, "Assumed room: 12.00 × 8.00 × 4.00 m, because no size was given."], [{ height: 4 }, "Assumed room height: 4.00 m, because no height was given."],
    [{ width: 12, height: 4 }, "Assumed room width and height: 12.00 × 4.00 m, because no width or height was given."]] as const) {
    show({ scene: room(assumed) });
    expect(within(strip()!).getByText(text)).toBeTruthy();
    cleanup();
  }
});

it("adds a shape, says how big it is, and says so when nothing was added", () => {
  const empty = made({ objects: [], settings: {} });
  const { edits, setSelected } = show({ scene: empty });
  // Open by itself where there is nothing yet.
  expect(screen.getByRole("button", { name: "Add" }).getAttribute("aria-expanded")).toBe("true");
  press("Bench");
  const op = edits[0][0] as Extract<SceneOp, { type: "add" }>;
  expect([op.type, op.object.name, setSelected.mock.calls]).toEqual(["add", "Bench", [[[op.object.id]]]]);
  expect(screen.getByTestId("guided-announcer").textContent).toBe("Bench added at its usual size.");
  cleanup();
  const full = made({ settings: {}, objects: [object("Mass", { width: 12, depth: 8, height: 4 })] }), other = show({ scene: full });
  expect(screen.queryByRole("button", { name: "Bench" })).toBeNull();
  press("Add");
  press("Bench");
  expect(other.edits).toEqual([]);
  expect(screen.getByTestId("add-note").textContent).toBe("No free place was found for a bench. Nothing was added.");
  cleanup();
  const locked = show({ scene: { ...empty, settings: { blockout: { structureLocked: true, centreLine: 0, settingLine: 0, northAngle: 0 } } } });
  press("Wall");
  expect(locked.edits).toEqual([]);
  expect(screen.getByTestId("add-note").textContent).toContain("The structure is locked. Nothing was added.");
});
