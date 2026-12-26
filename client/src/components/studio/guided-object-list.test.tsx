import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { Scene, SceneObject, SceneOp } from "@shared/scene";
import { PLAYBACK_SETTINGS_KEY, emptyScore } from "@shared/playback/score";
import { useShortcuts } from "@/lib/shortcuts";
import { GuidedObjectList } from "./guided-object-list";
import { GuidedStudio } from "./guided-studio";
import { exhibitionPlan } from "../../../../tests/fixtures/experience/second-revision";
import { experienceOf, experienceOp } from "@shared/lens/experience/saved";
import { clearGap, cueCaptions, objectsByRoom, roomLine, footprint, outlineExtent } from "./object-list-model";
import { OutlinePlan } from "./outline-plan";

// #137: the synchronized object list, Options and the outline plan.
const viewports: { restartFocus?: () => boolean }[] = [];
vi.mock("./viewport", () => ({
  Viewport: (props: (typeof viewports)[number]) => {
    viewports.push(props);
    return null;
  },
}));

const object = (id: string, x: number, extra: Partial<SceneObject> = {}): SceneObject => ({
  id, parentId: null, name: id, group: "set", role: "", kind: "box", params: {},
  position: { x, y: 0.25, z: 0 }, size: { width: 1.8, height: 0.45, depth: 0.5 },
  rotation: { x: 0, y: 0, z: 0 }, status: "draft", provenance: "exact",
  asset: null, material: null, notes: null, visible: true, locked: false, ...extra,
});
const score = () => {
  const s = emptyScore();
  s.tracks = [{ id: "t-bench", target: { kind: "object", id: "Bench 2" }, param: "intensity", base: 0 }];
  s.cues = [
    { id: "c2", label: "Archive", order: 0, trigger: { type: "time", at: 2000 }, changes: [{ trackId: "t-bench", curve: "step", points: [{ at: 0, value: 1 }] }] },
    { id: "c1", label: "Arrival", order: 0, trigger: { type: "time", at: 0 }, changes: [] },
  ];
  return s;
};
const scene = (objects: SceneObject[], settings: Scene["settings"] = {}): Scene => ({
  id: "scene", projectId: "project", title: "Harbour light exhibition", discipline: "stage", revision: 7,
  settings, bounds: { width: 20, depth: 12, height: 6 }, objects,
});
const benches = [object("Bench 1", -4), object("Bench 2", 0), object("Opening B", 3, { size: { width: 2.2, height: 2.4, depth: 0.2 } })];
afterEach(() => {
  cleanup();
  viewports.length = 0;
});

it("measures the clear plan gap between footprints, rotation included", () => {
  expect(clearGap(benches[1], benches[2])).toBe(1);
  expect(clearGap(benches[0], benches[0])).toBe(0);
  const turned = object("Turned", 0, { rotation: { x: 0, y: 90, z: 0 } });
  const box = footprint(turned);
  expect(box.maxX - box.minX).toBeCloseTo(0.5);
  expect(box.maxZ - box.minZ).toBeCloseTo(1.8);
  expect(outlineExtent(scene(benches))).toMatchObject({ minX: -10, width: 20 });
});

it("reads the stored score's cues in playback order as captions naming their objects", () => {
  const captions = cueCaptions(scene(benches, { [PLAYBACK_SETTINGS_KEY]: score() }));
  expect(captions.map((c) => c.label)).toEqual(["Arrival", "Archive"]);
  expect(captions[1].objects).toEqual([{ id: "Bench 2", name: "Bench 2" }]);
  // A light is a scene object too; a zone is not one.
  for (const [kind, names] of [["light", ["Bench 2"]], ["zone", []]] as const) {
    const lit = score();
    lit.tracks[0] = { ...lit.tracks[0], target: { kind, id: "Bench 2" } };
    expect(cueCaptions(scene(benches, { [PLAYBACK_SETTINGS_KEY]: lit }))[1].objects.map((o) => o.name)).toEqual(names);
  }
  expect(cueCaptions(scene(benches))).toEqual([]);
  expect(cueCaptions(scene(benches, { [PLAYBACK_SETTINGS_KEY]: { version: 999 } }))).toEqual([]);
});

function renderGuided(selected: string[] = [], settings: Scene["settings"] = {}, edited = new Set<string>()) {
  const edits: SceneOp[][] = [], selections: [string, boolean][] = [];
  const props = {
    scene: scene(benches, settings), selected, tool: "select" as const, mobile: false,
    onSelect: (id: string, extend: boolean) => selections.push([id, extend]),
    setSelected: vi.fn(), onEdit: (ops: SceneOp[]) => edits.push(ops), disabled: false, assetUrl: (key: string) => key,
    history: { pending: false, canUndo: false, canRedo: false, undo: async () => {}, redo: async () => {} },
    connection: "live", view: "plan" as const, onViewChange: vi.fn(), onCamera: vi.fn(), onWorkspace: vi.fn(), onNext: vi.fn(),
    tools: { onRehearse: vi.fn(), onExport: vi.fn(), onShare: vi.fn(), onTakes: vi.fn(), onField: vi.fn(), onNewScene: vi.fn(), onDraw: vi.fn() },
    placeKeyAvailable: true, guidedRef: { current: null }, edited,
  };
  const view = render(<GuidedStudio {...props} />);
  return { ...view, props, edits, selections };
}

it("lists objects as one keyboard stop: arrows select, Enter opens the inspector, Esc returns to the row", () => {
  const { selections, rerender, props } = renderGuided(["Bench 1"]);
  const list = screen.getByRole("listbox", { name: "Scene objects" });
  const rows = screen.getAllByRole("option");
  expect(rows.map((row) => row.getAttribute("tabindex"))).toEqual(["0", "-1", "-1"]);
  expect(rows[0].getAttribute("aria-selected")).toBe("true");
  expect(list.textContent).toContain("selected");
  fireEvent.keyDown(rows[0], { key: "ArrowDown" });
  expect(selections.at(-1)).toEqual(["Bench 2", false]);
  expect(screen.getByTestId("guided-announcer").textContent).toBe("Bench 2, 1.8 m, 2 of 3.");
  rerender(<GuidedStudio {...props} selected={["Bench 2"]} />);
  const bench = screen.getByRole("option", { name: "Bench 2" });
  expect(bench.getAttribute("tabindex")).toBe("0");
  expect(screen.getByTestId("guided-list-status").textContent).toBe("Bench 2 selected · 2 of 3");
  bench.focus();
  fireEvent.keyDown(bench, { key: "Enter" });
  const panel = screen.getByRole("complementary", { name: "Bench 2 size and position" });
  const length = screen.getByLabelText("Length") as HTMLInputElement;
  fireEvent.change(length, { target: { value: "2.4" } });
  fireEvent.blur(length);
  // Sent is not applied: nothing says so until the server has saved it.
  const sent = scene(benches.map((o) => o.id === "Bench 2" ? { ...o, size: { ...o.size, width: 2.4 } } : o));
  rerender(<GuidedStudio {...props} selected={["Bench 2"]} scene={sent} history={{ ...props.history, pending: true }} />);
  expect(screen.queryByTestId("guided-applied")).toBeNull();
  expect(screen.getByTestId("guided-announcer").textContent).toBe("");
  rerender(<GuidedStudio {...props} selected={["Bench 2"]} scene={{ ...sent, revision: 8 }} />);
  expect(screen.getByTestId("guided-applied").textContent).toContain("Length 2.40 m applied · was 1.80 m at revision 7");
  expect(screen.getByTestId("guided-announcer").textContent).toBe("Length 2.40 m applied.");
  vi.useFakeTimers();
  try {
    fireEvent.keyDown(panel, { key: "Escape" });
    vi.runAllTimers();
  } finally { vi.useRealTimers(); }
  expect(screen.queryByRole("complementary", { name: "Bench 2 size and position" })).toBeNull();
  expect(screen.getByTestId("guided-announcer").textContent).toBe("Inspector closed. Bench 2, selected.");
  expect(document.activeElement).toBe(screen.getByRole("option", { name: "Bench 2" }));
  // Restart 3D view hands focus to the selected row too.
  expect(viewports.at(-1)?.restartFocus?.()).toBe(true);
});

it("says edited and selected in words, and shift-click adds to the selection", () => {
  const { selections } = renderGuided(["Bench 2"], {}, new Set(["Bench 2"]));
  const row = screen.getByRole("option", { name: "Bench 2" });
  expect(document.getElementById(row.getAttribute("aria-describedby")!)!.textContent).toBe("drafteditedselected1.8 m");
  // Status is in words, not only the dot's colour.
  expect(screen.getByRole("option", { name: "Bench 1" }).textContent).toContain("draft");
  expect(screen.getByTestId("guided-list-status").textContent).toContain("· edited");
  fireEvent.click(screen.getByRole("option", { name: "Opening B" }), { shiftKey: true });
  expect(selections.at(-1)).toEqual(["Opening B", true]);
  // Space adds to the selection too, as the Options keys say.
  fireEvent.keyDown(screen.getByRole("option", { name: "Bench 1" }), { key: " " });
  expect(selections.at(-1)).toEqual(["Bench 1", true]);
  fireEvent.change(screen.getByLabelText("Find objects by name"), { target: { value: "open" } });
  expect(screen.getAllByRole("option").map((row) => row.getAttribute("aria-label"))).toEqual(["Opening B"]);
});

it("keeps non-drag alternatives in one Options disclosure: Measure to… and cue captions", () => {
  let commands: ReturnType<typeof useShortcuts> = [];
  function Probe() { commands = useShortcuts(); return null; }
  render(<Probe />);
  const { selections } = renderGuided(["Bench 2"], { [PLAYBACK_SETTINGS_KEY]: score() });
  const options = screen.getByRole("button", { name: "Options" });
  expect(options.getAttribute("aria-expanded")).toBe("false");
  fireEvent.click(options);
  const region = screen.getByRole("region", { name: "Object options" });
  fireEvent.change(screen.getByLabelText("Measure to…"), { target: { value: "Opening B" } });
  expect(screen.getByTestId("guided-measure-result").textContent).toContain("Bench 2 to Opening B 1.0 m");
  expect(region.textContent).toContain("Studio plays none");
  // Captions follow cue navigation; a named object selects from the caption.
  const captions = screen.getByRole("group", { name: "Cue captions" });
  expect(captions.textContent).toContain("Cue 1 of 2 · Arrival");
  fireEvent.click(screen.getByRole("button", { name: "Next cue" }));
  expect(captions.textContent).toContain("Cue 2 of 2 · Archive");
  expect(screen.getByTestId("guided-announcer").textContent).toBe("Cue 2 of 2, Archive: Bench 2.");
  fireEvent.click(screen.getByRole("button", { name: "Bench 2 · selected" }));
  expect(selections.at(-1)).toEqual(["Bench 2", false]);
  fireEvent.keyDown(region, { key: "Escape" });
  expect(screen.queryByRole("region", { name: "Object options" })).toBeNull();
  expect(document.activeElement).toBe(options);
  const keys = Object.fromEntries(commands.filter((c) => c.id.startsWith("studio-guided")).map((c) => [c.id, c.key]));
  expect(keys).toMatchObject({ "studio-guided-cue-previous": "[", "studio-guided-cue-next": "]", "studio-guided-measure-to": "" });
});

it("draws a view-only outline plan with the selection named in text", () => {
  render(<OutlinePlan scene={scene(benches)} selected={["Bench 2"]} />);
  expect(screen.getByRole("img").getAttribute("aria-label")).toBe("Outline plan, drawn without 3D, view only. Bench 2 selected, 1.8 m.");
  expect(document.querySelector('[data-outline="Bench 2"]')!.getAttribute("data-selected")).toBe("true");
  expect(screen.getByTestId("outline-plan").textContent).toContain("Bench 2 · 1.8 m · selected");
});

// #137: rooms in the order of the visit. Three rooms side by side, 4 m each; B holds a small one, C.
const zone = (id: string, name: string, x: number, width: number, objectIds: string[] = [], z = 4) => ({ id, name, kind: "experience", objectIds, notes: "",
  outline: [{ x, z: -z }, { x: x + width, z: -z }, { x: x + width, z }, { x, z }] });
const rooms = () => {
  const plan = exhibitionPlan();
  const op = experienceOp({ ...plan, venue: [{ x: -20, z: -10 }, { x: 20, z: -10 }, { x: 20, z: 10 }, { x: -20, z: 10 }], pointsOfInterest: [], equipment: [], sequence: [],
    zones: [zone("a", "Arrival", -6, 4), zone("b", "Archive", -2, 4, ["Lamp"]), zone("c", "Niche", -1, 0.8, [], 1), zone("d", "Store", 8, 4)],
    routes: [{ ...plan.routes[0], beats: undefined, zoneIds: ["b", "a", "b"], stopIds: ["s1", "s2", "s3"], points: [{ x: 0, z: 0 }, { x: -4, z: 0 }, { x: 0, z: 3 }], waypointIds: ["w1", "w2", "w3"], segmentIds: ["g1", "g2"] }],
  } as never) as { key: string; value: unknown };
  return { [op.key]: op.value } as Scene["settings"];
};

it("groups objects by the room they stand in, in the order of the visit", () => {
  const objects = [object("Crate", 9), object("Bench 1", -4), object("Bench 2", 1), object("Vase", -0.5), object("Lamp", 30), object("Van", 40)];
  expect(experienceOf({ settings: rooms() } as Scene)?.zones).toHaveLength(4);
  const read = (settings: Scene["settings"]) => objectsByRoom({ settings }, objects);
  expect(read(rooms())!.groups.map((g) => [roomLine(g) || g.label, g.objects.map((o) => o.id)])).toEqual([
    // Lamp stands in no room and was saved with the Archive; Vase stands in the room inside it.
    ["Room 2 · Archive · stops 1 and 3", ["Bench 2", "Lamp"]], ["Room 1 · Arrival · stop 2", ["Bench 1"]],
    ["Room 3 · Niche", ["Vase"]], ["Room 4 · Store", ["Crate"]], ["Not in a room", ["Van"]]]);
  expect(read(rooms())!.routed).toBe(true);
  expect(read({})).toBeNull();
  expect(objectsByRoom({ settings: rooms() }, [object("Van", 40)])).toBeNull();
});

it("shows, finds, steps through and announces the list by room", () => {
  const selections: unknown[] = [], said: string[] = [];
  render(<GuidedObjectList scene={scene(benches, rooms())} objects={benches} selected={["Bench 1"]} edited={new Set()} mobile={false}
    onSelect={(id, extend) => selections.push([id, extend])} onOpen={() => {}} announce={(text) => said.push(text)} />);
  const names = () => screen.getAllByRole("option").map((row) => row.getAttribute("aria-label"));
  expect(screen.getAllByRole("group").map((g) => g.getAttribute("aria-label")).filter((l) => /^(Room|Not)/.test(l ?? ""))).toEqual(["Room 2 · Archive · stops 1 and 3", "Room 1 · Arrival · stop 2", "Not in a room"]);
  expect(names()).toEqual(["Bench 2", "Bench 1", "Opening B"]);
  expect(screen.getByTestId("guided-list-status").textContent).toBe("Bench 1 selected · 2 of 3 · Room 1 · Arrival · stop 2");
  const row = screen.getByRole("option", { name: "Bench 1" });
  row.focus();
  fireEvent.keyDown(row, { key: "ArrowUp" });
  expect(selections.at(-1)).toEqual(["Bench 2", false]);
  expect(said.at(-1)).toBe("Bench 2, Room 2 · Archive · stops 1 and 3, 1.8 m, 1 of 3.");
  fireEvent.change(screen.getByLabelText("Find objects by name or room"), { target: { value: "arrival" } });
  expect(names()).toEqual(["Bench 1"]);
  fireEvent.change(screen.getByLabelText("Find objects by name or room"), { target: { value: "bench" } });
  expect(names()).toEqual(["Bench 2", "Bench 1"]);
  // As the heading writes it; the word alone, or "not", is no room.
  fireEvent.change(screen.getByLabelText("Find objects by name or room"), { target: { value: "room 1" } });
  expect(names()).toEqual(["Bench 1"]);
  for (const value of ["room", "not in"]) {
    fireEvent.change(screen.getByLabelText("Find objects by name or room"), { target: { value } });
    expect(screen.queryAllByRole("option")).toEqual([]);
  }
});

it("selects an object named in a phone's caption quietly, so the visit plays on", () => {
  const picks: unknown[] = [];
  render(<GuidedObjectList scene={scene(benches, { [PLAYBACK_SETTINGS_KEY]: score() })} objects={benches} selected={[]} edited={new Set()} mobile
    onSelect={(...pick) => picks.push(pick)} onOpen={() => {}} announce={() => {}} />);
  const captions = screen.getByRole("group", { name: "Cue captions" });
  for (let i = 0; i < 3 && !Array.from(captions.querySelectorAll("button")).some((b) => b.textContent === "Bench 2"); i++) fireEvent.click(screen.getByRole("button", { name: "Next cue caption" }));
  fireEvent.click(Array.from(captions.querySelectorAll("button")).find((b) => b.textContent === "Bench 2")!);
  expect(picks).toEqual([["Bench 2", false, true]]);
});
