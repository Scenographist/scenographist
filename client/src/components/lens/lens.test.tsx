import "@shared/registrations";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeAll, expect, it, vi } from "vitest";
import * as THREE from "three";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { catalogue, catalogueReplaceOps, selectedRows } from '@shared/lens/arch/schedule';
import { getQueryFn } from "@/lib/queryClient";
import { applyOps, validateScene, type Scene, type SceneObject, type SceneOp } from "@shared/scene";
import { modePanels, inspectorSection } from "@/components/studio/mode-panels";
import { viewportBridge } from "@/components/studio/viewport-bridge";
import "./index";
import { defaultGamesSettings } from "@shared/lens/games/schema";
import { cameraView } from "./film";
import { hangFixture, nextPatch, seatView } from "./stage";
import type { FixtureParams } from "@shared/lens/stage/schema";
import { objectRenderers } from "@/components/studio/viewport";
afterEach(cleanup);

const base = (discipline: Scene["discipline"], objects: SceneObject[] = []): Scene => ({
  id: "s",
  projectId: "p",
  title: "Test scene",
  discipline,
  revision: 1,
  settings: {},
  bounds: { width: 20, depth: 16, height: 10 },
  objects,
});
const obj = (o: Partial<SceneObject> & Pick<SceneObject, "id" | "kind">): SceneObject => ({
  parentId: null,
  name: o.id,
  group: "set",
  role: o.kind,
  params: {},
  position: { x: 0, y: 0.5, z: 0 },
  size: { width: 1, depth: 1, height: 1 },
  rotation: { x: 0, y: 0, z: 0 },
  status: "blockout",
  asset: null,
  material: null,
  notes: null,
  visible: true,
  locked: false,
  provenance: "exact",
  ...o,
});
// jsdom has no SVG geometry: map client pixels 1:1 to plan metres.
beforeAll(() => {
  const proto = SVGSVGElement.prototype as unknown as Record<string, unknown>;
  proto.createSVGPoint = () => ({ x: 0, y: 0, matrixTransform(this: { x: number; y: number }) { return { x: this.x, y: this.y }; } });
  proto.getScreenCTM = () => ({ inverse: () => ({}) });
  // jsdom has no PointerEvent; without it pointer events lose clientX.
  if (!("PointerEvent" in window))
    (window as unknown as Record<string, unknown>).PointerEvent = class extends MouseEvent {
      pointerId = 1;
    };
});
const planAt = (label: string) => (x: number, z: number) => ({ el: screen.getByRole("img", { name: label }), init: { clientX: x, clientY: z } });
function mount(scene: Scene, mode: Parameters<typeof modePanels>[0], selected: string[] = []) {
  const edits: SceneOp[][] = [];
  const selections: string[] = [];
  const Panel = modePanels(mode, scene.discipline)[0].component;
  const client = new QueryClient({ defaultOptions: { queries: { queryFn: getQueryFn({ on401: "throw" }), retry: false } } });
  const utils = render(
    <QueryClientProvider client={client}>
      <Panel scene={scene} selected={selected} onSelect={(id) => selections.push(id)} onEdit={(ops) => edits.push(ops)} disabled={false} />
    </QueryClientProvider>,
  );
  return { edits, selections, ...utils };
}
/** Every op a panel emits must apply and validate against the real scene rules. */
function accept(scene: Scene, ops: SceneOp[]) {
  const next = applyOps(scene, ops);
  expect(validateScene(next)).toEqual([]);
  return next;
}

it("registers a panel for every discipline lens and renderers for lens kinds", () => {
  expect(modePanels("Shoot", "film")).toHaveLength(1);
  expect(modePanels("Light", "stage")).toHaveLength(1);
  expect(modePanels("Blockout", "game")).toHaveLength(1);
  for (const d of ["architecture", "interior"] as const) {
    expect(modePanels("Blockout", d)).toHaveLength(1);
    expect(modePanels("Light", d)).toHaveLength(1);
    expect(modePanels("Dress", d)).toHaveLength(1);
  }
  expect(inspectorSection("camera")).toBeTruthy();
  expect(inspectorSection("fixture")).toBeTruthy();
  for (const k of ["camera", "led_wall", "seating_block", "lighting_position", "fixture", "masking"]) expect(objectRenderers.has(k)).toBe(true);
});

it("film: adds a camera and a shot that validate, and shows the camera's field of view", () => {
  let scene = base("film");
  const a = mount(scene, "Shoot");
  fireEvent.click(screen.getByText("Add camera"));
  scene = accept(scene, a.edits[0]);
  const cam = scene.objects[0];
  expect(cam.kind).toBe("camera");
  cleanup();
  const b = mount(scene, "Shoot", [cam.id]);
  fireEvent.click(screen.getByText(/Add shot from/));
  scene = accept(scene, b.edits[0]);
  expect((scene.settings["lens-film"] as { shots: unknown[] }).shots).toHaveLength(1);
  cleanup();
  mount(scene, "Shoot", [cam.id]);
  expect(screen.getByTestId("shot-1").textContent).toContain("35 mm");
  const Section = inspectorSection("camera")!;
  render(<Section scene={scene} object={cam} onEdit={() => {}} disabled={false} />);
  expect(screen.getByTestId("camera-fov").textContent).toMatch(/Field of view \d+\.\d° × \d+\.\d°/);
});

it("film: looking through a camera sets the view with the shot's aspect frame", () => {
  const cam = obj({ id: "c", kind: "camera", params: { sensorFormat: "S35", sensorWidth: 24.89, sensorHeight: 18.66, focalLength: 50, focusDistance: 3, aperture: 2, aspect: "16:9" } });
  const v = cameraView(cam, cam.params as never, "C");
  expect(v.aspect).toBeCloseTo(16 / 9);
  mount(base("film", [cam]), "Shoot", ["c"]);
  fireEvent.click(screen.getByText("Look through camera"));
  expect(viewportBridge.get().view?.fov).toBeCloseTo(v.fov);
  cleanup();
  expect(viewportBridge.get().view).toBeNull();
});

it("stage: hangs fixtures on a bar with consecutive patch addresses", () => {
  let scene = base("stage");
  const a = mount(scene, "Light");
  fireEvent.click(screen.getByText("Add bar"));
  scene = accept(scene, a.edits[0]);
  const bar = scene.objects[0];
  scene = accept(scene, [hangFixture(bar, 1, "moving head", [], 1)]);
  const first = scene.objects[1].params as { address: number; channel: number };
  expect(first).toMatchObject({ address: 1, channel: 1 });
  expect(nextPatch([scene.objects[1].params as never])).toEqual({ channel: 2, universe: 1, address: 4 });
  // The next fixture clears a sparse footprint's last slot, and never starts where it would cross a universe (#848).
  const head = scene.objects[1].params as never as FixtureParams;
  const sparse = { ...head, authoredDmx: { channels: [{ attribute: "Dimmer", break: 1, offsets: [1] }, { attribute: "Pan", break: 1, offsets: [9, 10] }], additionalBreaks: [] } } as FixtureParams;
  expect(nextPatch([sparse])).toMatchObject({ universe: 1, address: 11 });
  const late = { ...head, address: 508 };
  expect(nextPatch([late], 1)).toMatchObject({ universe: 1, address: 511 });
  expect(nextPatch([late], 3)).toMatchObject({ universe: 2, address: 1 });
  expect(nextPatch([{ ...head, address: 510 }], 1)).toMatchObject({ universe: 2, address: 1 });
  cleanup();
  mount(scene, "Light");
  expect((screen.getByLabelText(`DMX address of ${scene.objects[1].name}`) as HTMLInputElement).value).toBe("1.001");
});

it("stage: computes sightlines for a seating block and offers a seat view", async () => {
  let scene = base("stage");
  const a = mount(scene, "Light");
  fireEvent.mouseDown(screen.getByText("Sightlines"));
  fireEvent.click(screen.getByText("Sightlines"));
  await waitFor(() => screen.getByText("Add seating block"));
  fireEvent.click(screen.getByText("Add seating block"));
  scene = accept(scene, a.edits.at(-1)!);
  cleanup();
  mount({ ...scene, revision: 2 }, "Light");
  fireEvent.mouseDown(screen.getByText("Sightlines"));
  fireEvent.click(screen.getByText("Sightlines"));
  await waitFor(() => expect(screen.getByTestId("sightline-summary").textContent).toMatch(/100% of seats see the full acting area/));
  const v = seatView({ blockId: "b", section: "A", row: "A", number: 1, floor: 0, eye: { x: 0, y: 1, z: 10 } }, { x: 0, y: 1, z: 0 });
  expect(v.rotation.y).toBeCloseTo(0);
  expect(v.rotation.x).toBeCloseTo(0);
});

it("games: flags a narrow door and reports it in coral", () => {
  const door = obj({ id: "d", kind: "box", name: "Back door", role: "door", size: { width: 0.7, depth: 0.2, height: 2.2 }, position: { x: 0, y: 1.1, z: 0 } });
  mount(base("game", [door]), "Blockout");
  expect(screen.getByTestId("metric-violations").textContent).toContain("Back door is 0.70 m wide, minimum 1.00 m");
  expect(screen.getByTestId("budget-strip").textContent).toContain("Triangles");
});

it("architecture: switches units, shows areas and replaces furniture from the catalogue", () => {
  const room = obj({ id: "r", kind: "volume", name: "Living", role: "room", size: { width: 5, depth: 4, height: 2.7 }, position: { x: 0, y: 1.35, z: 0 } });
  const chair = obj({ id: "ch", kind: "box", name: "Chair", role: "chair", group: "props", size: { width: 0.5, depth: 0.5, height: 0.9 }, position: { x: 1, y: 0.45, z: 1 } });
  let scene = base("architecture", [room, chair]);
  const a = mount(scene, "Blockout");
  expect(screen.getByLabelText("Area table").textContent).toContain("20.00 m²");
  fireEvent.click(screen.getByText("Feet & inches"));
  scene = accept(scene, a.edits[0]);
  expect((scene.settings["lens-arch"] as { units: string }).units).toBe("imperial");
  cleanup();
  const b = mount(scene, "Dress", ["ch"]);
  fireEvent.change(screen.getByLabelText("Catalogue item"), { target: { value: "desk" } });
  expect(b.edits).toHaveLength(0); // Selecting a candidate only stages a preview.
  scene = accept(scene, catalogueReplaceOps(scene.objects, selectedRows(scene.objects,['ch']), catalogue.find(c=>c.id==='desk')!));
  const desk = scene.objects.find((o) => o.id === "ch")!;
  expect(desk).toMatchObject({ name: "Desk", material: "Laminate", size: { width: 1.6, depth: 0.8, height: 0.74 } });
  expect(desk.position.y).toBeCloseTo(0.37);
});

it("architecture: a catalogue swap replaces the whole schedule row, not just the selected object", () => {
  const chair = (id: string, x: number) =>
    obj({ id, kind: "box", name: "Chair", role: "chair", group: "props", size: { width: 0.5, depth: 0.5, height: 0.9 }, position: { x, y: 0.45, z: 1 } });
  const stool = obj({ id: "st", kind: "box", name: "Stool", role: "chair", group: "props", size: { width: 0.4, depth: 0.4, height: 0.7 }, position: { x: 4.5, y: 0.35, z: 1 } });
  let scene = base("architecture", [chair("c1", -4), chair("c2", -1), chair("c3", 2), stool]);
  const m = mount(scene, "Dress", ["c2"]);
  expect(screen.getByText(/Replace Chair ×3 \(3 items\) with/)).toBeTruthy();
  fireEvent.change(screen.getByLabelText("Catalogue item"), { target: { value: "desk" } });
  expect(m.edits).toHaveLength(0);
  scene = accept(scene, catalogueReplaceOps(scene.objects, selectedRows(scene.objects,['c2']), catalogue.find(c=>c.id==='desk')!));
  for (const id of ["c1", "c2", "c3"]) expect(scene.objects.find((o) => o.id === id)).toMatchObject({ name: "Desk", material: "Laminate" });
  expect(scene.objects.find((o) => o.id === "st")!.name).toBe("Stool");
  expect(scene.objects.find((o) => o.id === "c3")!.position.x).toBe(2);
});

it("architecture: daylight previews the sun and saves the setting", () => {
  let scene = base("interior");
  const a = mount(scene, "Light");
  expect(viewportBridge.get().sun).not.toBeNull();
  fireEvent.click(screen.getByText("Save daylight"));
  scene = accept(scene, a.edits[0]);
  expect((scene.settings["lens-arch"] as { sun: { label: string } }).sun.label).toBe("London");
  cleanup();
  expect(viewportBridge.get().sun).toBeNull();
});

it("film: draws a dolly with two plan clicks at the camera's height", () => {
  const cam = obj({ id: "c", kind: "camera", group: "cameras", position: { x: 0, y: 1.6, z: 5 }, params: { sensorFormat: "S35", sensorWidth: 24.89, sensorHeight: 18.66, focalLength: 35, focusDistance: 3, aperture: 2.8, aspect: "16:9" } });
  const shot = { id: "sh", number: 1, cameraId: "c", size: "WS", lens: 35, cameraHeight: 1.6, movement: "", notes: "", thumbnail: null, dolly: null };
  let scene: Scene = { ...base("film", [cam]), settings: { "lens-film": { shots: [shot] } } };
  expect(validateScene(scene)).toEqual([]);
  const a = mount(scene, "Shoot", ["c"]);
  fireEvent.click(screen.getByText("Draw dolly"));
  const at = planAt("Camera plan");
  fireEvent.click(at(-2, 4).el, at(-2, 4).init);
  fireEvent.click(at(3, 4).el, at(3, 4).init);
  scene = accept(scene, a.edits.at(-1)!);
  const dolly = (scene.settings["lens-film"] as { shots: { dolly: { start: { position: unknown }; end: { position: unknown }; path: unknown[] } }[] }).shots[0].dolly;
  expect(dolly.start.position).toEqual({ x: -2, y: 1.6, z: 4 });
  expect(dolly.end.position).toEqual({ x: 3, y: 1.6, z: 4 });
  expect(dolly.path).toHaveLength(11);
});

it("stage: patch cells are editable and the baked-lighting note shows with a world", () => {
  let scene = base("stage");
  const a = mount(scene, "Light");
  fireEvent.click(screen.getByText("Add bar"));
  scene = accept(scene, a.edits[0]);
  scene = accept(scene, [hangFixture(scene.objects[0], 1, "moving head", [], 1)]);
  cleanup();
  const b = mount(scene, "Light");
  expect(screen.queryByTestId("baked-lighting-note")).toBeNull();
  const fixture = scene.objects.find((o) => o.kind === "fixture")!;
  const address = screen.getByLabelText(`DMX address of ${fixture.name}`);
  fireEvent.change(address, { target: { value: "2.101" } });
  fireEvent.blur(address);
  const next = accept(scene, b.edits.at(-1)!);
  expect(next.objects.find((o) => o.id === fixture.id)!.params).toMatchObject({ universe: 2, address: 101 });
  cleanup();
  // A generated world bakes its own light; the panel says so.
  mount({ ...scene, objects: [...scene.objects, obj({ id: "w", kind: "world", group: "world" })] }, "Light");
  expect(screen.getByTestId("baked-lighting-note")).toBeTruthy();
});

function overlayGroup(id: string) {
  const make = viewportBridge.get().overlays.get(id);
  return make ? make(THREE) : null;
}
it("games: one overlay at a time, door sizes labelled, line of sight from two plan points", () => {
  const door = obj({ id: "d", kind: "box", name: "Back door", role: "door", size: { width: 0.7, depth: 0.2, height: 2.2 }, position: { x: 0, y: 1.1, z: -6 } });
  const wall = obj({ id: "w", kind: "box", name: "Wall", role: "wall", size: { width: 0.2, depth: 6, height: 3 }, position: { x: 0, y: 1.5, z: 0 } });
  mount(base("game", [door, wall]), "Blockout");
  expect(overlayGroup("games-overlays")!.getObjectByName("door-size-d")).toBeTruthy();
  const radios = () => screen.getAllByRole("radio");
  fireEvent.click(screen.getByRole("radio", { name: "Walkable" }));
  fireEvent.click(screen.getByRole("radio", { name: "Line of sight" }));
  expect(radios().filter((r) => r.getAttribute("aria-checked") === "true").map((r) => r.textContent)).toEqual(["Line of sight"]);
  const at = planAt("Line of sight plan");
  fireEvent.click(at(-4, 0).el, at(-4, 0).init);
  fireEvent.click(at(4, 0).el, at(4, 0).init);
  expect(screen.getByTestId("los-result").textContent).toMatch(/^Blocked by Wall · 8\.00 m/);
  fireEvent.click(at(-4, 4).el, at(-4, 4).init);
  fireEvent.click(at(4, 4).el, at(4, 4).init);
  expect(screen.getByTestId("los-result").textContent).toMatch(/^Clear/);
});

it("games: per-object budget uses dress's stored triangle count, over budget first", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () =>
      new Response(JSON.stringify({ sceneId: "s", title: "t", summary: {}, jobs: [{ objectId: "big", status: "succeeded", supersededBy: null, assetKey: "users/u/models/big.glb", triangleCount: 400000, createdAt: "2026-12-04T12:00:00Z" }] })),
    ),
  );
  const gen = (id: string) => obj({ id, kind: "box", name: id, asset: `users/u/models/${id}.glb`, provenance: "visual only", status: "draft" });
  mount({ ...base("game", [gen("small"), gen("big")]), settings: { "lens-games": { ...defaultGamesSettings, target: "mobile" } } }, "Blockout");
  await waitFor(() => expect(screen.getByTestId("object-budgets").textContent).toContain("400,000 / 150,000"));
  const rows = screen.getByTestId("object-budgets").querySelectorAll("li");
  expect(rows[0].getAttribute("data-over")).toBe("true");
  expect(rows[1].textContent).toContain("not yet measured");
  expect(screen.getAllByText("Make LODs").length).toBeGreaterThanOrEqual(2);
  vi.unstubAllGlobals();
});

it("architecture: windows get glazing, area rows select rooms, the section line drags", () => {
  const room = obj({ id: "r", kind: "volume", name: "Living", role: "room", size: { width: 5, depth: 4, height: 2.7 }, position: { x: 0, y: 1.35, z: 0 } });
  const win = obj({ id: "win", kind: "opening", name: "Opening", role: "opening", size: { width: 1.2, depth: 0.2, height: 1.2 }, position: { x: 0, y: 1.5, z: -2 } });
  const a = mount(base("architecture", [room, win]), "Blockout");
  expect(screen.getByTestId("opening-window").querySelectorAll("line")).toHaveLength(2);
  fireEvent.click(screen.getByText("Living", { selector: "td" }));
  expect(a.selections).toEqual(["r"]);
  fireEvent.click(screen.getByText("Section cut"));
  const plan = screen.getByRole("img", { name: "Dimensioned plan" });
  fireEvent.pointerDown(plan, { clientX: -2, clientY: 0 });
  fireEvent.pointerMove(plan, { clientX: 1, clientY: 0 });
  fireEvent.pointerUp(plan, { clientX: 2, clientY: 0 });
  expect(screen.getByText(/Section A–A' · 4\.0 m/)).toBeTruthy();
  // Drag the A' end to lengthen the cut.
  fireEvent.pointerDown(plan, { clientX: 2, clientY: 0 });
  fireEvent.pointerMove(plan, { clientX: 3, clientY: 0 });
  fireEvent.pointerUp(plan, { clientX: 3, clientY: 0 });
  expect(screen.getByText(/Section A–A' · 5\.0 m/)).toBeTruthy();
});

it("architecture: daylight reads as a preview and finishes show swatches", () => {
  mount(base("interior"), "Light");
  expect(screen.getByText(/^Preview, not a compliance calculation\./)).toBeTruthy();
  cleanup();
  const chair = obj({ id: "ch", kind: "box", name: "Chair", role: "chair", group: "props", material: "Oak" });
  mount(base("interior", [chair]), "Dress");
  expect((screen.getByTestId("finish-swatch") as HTMLElement).style.background).toBe("rgb(196, 154, 108)");
});

it("lens selection uses the primary token, not the old mint", async () => {
  const { SELECTION_COLOUR, selectedStroke } = await import("./common");
  expect(SELECTION_COLOUR).toBe("hsl(var(--primary))");
  expect(selectedStroke).toEqual({ stroke: "hsl(var(--primary))" });
  const fs = await import("node:fs");
  const path = await import("node:path");
  for (const file of ["stage.tsx", "arch.tsx", "common.tsx"]) {
    const src = fs.readFileSync(path.resolve(process.cwd(), "client/src/components/lens", file), "utf8");
    expect(src).not.toMatch(/selected\.includes\([^)]*\)\s*\?\s*"(#6ee7b7|[^"]*emerald)/);
  }
});

it("games: the LOD readout shows measured triangles, with the halving target beside it", async () => {
  const { LodCount } = await import("./games");
  render(<LodCount level={0} lod0={10000} measured={10000} />);
  expect(screen.getByTestId("lod-count").textContent).toBe("10,000 triangles");
  cleanup();
  render(<LodCount level={2} lod0={10000} measured={2734} />);
  expect(screen.getByTestId("lod-count").textContent).toBe("2,734 triangles · target 2,500");
  cleanup();
  render(<LodCount level={1} lod0={10000} measured={undefined} />);
  expect(screen.getByTestId("lod-count").textContent).toContain("measuring…");
});
it("aims the sightline check at a screen and lets people block it", async () => {
  let scene = base("stage", []);
  const crowd = obj({ id: "crowd", kind: "standing_area", name: "Crowd", position: { x: 0, y: 0.875, z: 8 }, size: { width: 6, height: 1.75, depth: 3 }, params: { version: 1, section: "GA", density: 2, eyeHeight: 1.6 } });
  const gauze = obj({ id: "g", kind: "projection_surface", name: "Gauze", group: "set", position: { x: 0, y: 1.2, z: -2 }, size: { width: 4, height: 2, depth: 0.02 }, params: { version: 1, type: "gauze", projection: "front" } });
  scene = { ...scene, objects: [crowd, gauze] };
  mount(scene, "Light");
  fireEvent.mouseDown(screen.getByText("Sightlines"));
  fireEvent.click(screen.getByText("Sightlines"));
  fireEvent.change(await screen.findByLabelText("Look at"), { target: { value: "g" } });
  await waitFor(() => expect(screen.getByTestId("sightline-summary").textContent).toBe("100% of people see all of Gauze."));
  fireEvent.click(screen.getByLabelText("People block the view"));
  await waitFor(() => expect(screen.getByTestId("sightline-summary").textContent).toMatch(/^[1-8]?\d% of people see all of Gauze/));
  expect(screen.getByTestId("heat-legend").textContent).toContain("100% of Gauze seen");
});
