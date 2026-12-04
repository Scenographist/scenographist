import "@shared/registrations";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { applyOps, validateScene, type Scene, type SceneObject, type SceneOp } from "@shared/scene";
import { modePanels, inspectorSection } from "@/components/studio/mode-panels";
import { viewportBridge } from "@/components/studio/viewport-bridge";
import "./index";
import { cameraView } from "./film";
import { hangFixture, nextPatch, seatView } from "./stage";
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
function mount(scene: Scene, mode: Parameters<typeof modePanels>[0], selected: string[] = []) {
  const edits: SceneOp[][] = [];
  const Panel = modePanels(mode, scene.discipline)[0].component;
  const utils = render(<Panel scene={scene} selected={selected} onSelect={() => {}} onEdit={(ops) => edits.push(ops)} disabled={false} />);
  return { edits, ...utils };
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
  cleanup();
  mount(scene, "Light");
  expect(screen.getByLabelText("Patch table").textContent).toContain("1.001");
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
  const v = seatView({ blockId: "b", section: "A", row: "A", number: 1, eye: { x: 0, y: 1, z: 10 } }, { x: 0, y: 1, z: 0 });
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
  scene = accept(scene, b.edits[0]);
  const desk = scene.objects.find((o) => o.id === "ch")!;
  expect(desk).toMatchObject({ name: "Desk", material: "Laminate", size: { width: 1.6, depth: 0.8, height: 0.74 } });
  expect(desk.position.y).toBeCloseTo(0.37);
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
