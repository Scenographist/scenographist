import "@shared/registrations";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterAll, afterEach, beforeAll, expect, it, vi } from "vitest";
import type { Scene, SceneObject } from "@shared/scene";
import type { LedWallParams } from "@shared/lens/film/schema";
import { ledWallCentre, ledWallExtent } from "@shared/lens/film/optics";
import { inspectorSection } from "@/components/studio/mode-panels";
import { handleShortcut, useShortcuts } from "@/lib/shortcuts";
import { accept, base, mount, obj, stubSvgGeometry } from "./lens-test-utils";

const exportsMock = vi.hoisted(() => ({ shotList: null as null | (() => Promise<Uint8Array>) }));
vi.mock("@shared/export/plans", async (importOriginal) => {
  const real = await importOriginal<typeof import("@shared/export/plans")>();
  return { ...real, shotListPdf: (...args: Parameters<typeof real.shotListPdf>) => (exportsMock.shotList ? exportsMock.shotList() : real.shotListPdf(...args)) };
});

beforeAll(() => {
  stubSvgGeometry();
  URL.createObjectURL = vi.fn(() => "blob:x");
  URL.revokeObjectURL = vi.fn();
  window.addEventListener("keydown", handleShortcut);
});
afterAll(() => window.removeEventListener("keydown", handleShortcut));
afterEach(() => {
  cleanup();
  exportsMock.shotList = null;
});

const camera = (id: string, name: string, x = 0, over: Partial<SceneObject> = {}) =>
  obj({
    id,
    kind: "camera",
    name,
    group: "cameras",
    position: { x, y: 1.6, z: 0 },
    size: { width: 0.2, depth: 0.32, height: 0.18 },
    params: { sensorFormat: "S35", sensorWidth: 24.89, sensorHeight: 18.66, focalLength: 35, focusDistance: 3, aperture: 2.8, aspect: "2.39:1" },
    ...over,
  });
const wallParams: LedWallParams = { radius: 6, height: 4, arc: 180 };
const wall = (p: LedWallParams = wallParams) => {
  const e = ledWallExtent(p);
  return obj({ id: "led", kind: "led_wall", name: "LED volume 1", params: p, position: { x: 0, y: e.height / 2, z: (e.zMin + e.zMax) / 2 }, size: { width: e.width, depth: e.depth, height: e.height } });
};
const shot = (id: string, number: number, cameraId = "a") => ({ id, number, cameraId, size: "WS", lens: 35, cameraHeight: 1.6, movement: "static", notes: "", thumbnail: null, dolly: null });

it("film: with no cameras the panel explains the empty state and adds Camera A", () => {
  let scene = base("film");
  const m = mount(scene, "Shoot");
  expect(screen.getByTestId("no-cameras").textContent).toContain("No cameras");
  expect(screen.getByText("Add a camera to see its view, frustum and shots.")).toBeTruthy();
  expect(screen.queryByLabelText("Camera plan")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Add camera" }));
  scene = accept(scene, m.edits[0]);
  expect(scene.objects[0]).toMatchObject({ kind: "camera", name: "Camera A" });
  expect(m.selections).toEqual([scene.objects[0].id]);
  cleanup();
  mount(base("film"), "Shoot", [], true);
  expect((screen.getByRole("button", { name: "Add camera" }) as HTMLButtonElement).disabled).toBe(true);
});

it("film: no key reaches the scene behind an open shot review", async () => {
  const scene: Scene = { ...base("film", [camera("a", "Camera A", -2), camera("b", "Camera B", 2)]), settings: { "lens-film": { shots: [shot("s1", 1)] } } };
  const m = mount(scene, "Shoot", ["a"]);
  const press = (on: Element) => [{ key: "]" }, { key: "[" }, { key: "A", shiftKey: true }, { key: "ArrowRight" }].forEach((k) => fireEvent.keyDown(on, k));
  fireEvent.click(screen.getByText("Review shots"));
  press(await screen.findByRole("button", { name: "Plan" }));
  press(document.body);
  expect([m.edits, m.selections]).toEqual([[], []]);
  fireEvent.click(screen.getByRole("button", { name: "Close" }));
  press(document.body);
  expect([m.edits.length, m.selections]).toEqual([3, ["b"]]);
});

it("film: a failed export stays inline with Retry, makes no edit, and clears on success", async () => {
  const scene = base("film", [camera("a", "Camera A")]);
  exportsMock.shotList = async () => {
    throw new Error("Font failed to load");
  };
  const m = mount(scene, "Shoot", ["a"]);
  fireEvent.click(screen.getByText("Shot list PDF"));
  const alert = await screen.findByRole("alert");
  expect(alert.textContent).toContain("Shot list PDF failed: Font failed to load");
  expect(alert.textContent).toContain("Cameras, shots and the LED wall are unchanged");
  const ok = vi.fn(async () => new Uint8Array([1]));
  exportsMock.shotList = ok;
  fireEvent.click(screen.getByText("Retry"));
  await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
  expect(ok).toHaveBeenCalledTimes(1);
  expect(m.edits).toHaveLength(0);
});

it("film: Cameras USD runs as a reported export", async () => {
  const create = URL.createObjectURL as ReturnType<typeof vi.fn>;
  create.mockImplementationOnce(() => {
    throw new Error("Blob storage is full");
  });
  mount(base("film", [camera("a", "Camera A")]), "Shoot");
  fireEvent.click(screen.getByText("Cameras USD"));
  expect((await screen.findByRole("alert")).textContent).toContain("Cameras USD failed: Blob storage is full");
});

it("film: [ and ] step prime lenses, Shift+A cycles aspect and arrows change camera, but not while typing", () => {
  const scene = base("film", [camera("a", "Camera A", -2), camera("b", "Camera B", 2)]);
  const m = mount(scene, "Shoot", ["a"]);
  fireEvent.keyDown(document.body, { key: "]" });
  expect(m.edits.at(-1)).toEqual([{ type: "set params", id: "a", params: expect.objectContaining({ focalLength: 50 }) }]);
  fireEvent.keyDown(document.body, { key: "[" });
  expect(m.edits.at(-1)![0]).toMatchObject({ params: { focalLength: 25 } });
  accept(scene, m.edits.at(-1)!);
  const before = m.edits.length;
  // A plain A is a focused Take's approve key, not Film's.
  fireEvent.keyDown(document.body, { key: "a" });
  expect(m.edits).toHaveLength(before);
  fireEvent.keyDown(document.body, { key: "A", shiftKey: true });
  expect(m.edits.at(-1)![0]).toMatchObject({ params: { aspect: "1.85:1" } });
  fireEvent.keyDown(document.body, { key: "ArrowRight" });
  expect(m.selections).toEqual(["b"]);
  fireEvent.keyDown(document.body, { key: "ArrowLeft" });
  expect(m.selections).toEqual(["b", "b"]);
  const edits = m.edits.length;
  const field = document.body.appendChild(document.createElement("input"));
  fireEvent.keyDown(field, { key: "]" });
  fireEvent.keyDown(field, { key: "A", shiftKey: true });
  field.remove();
  expect(m.edits).toHaveLength(edits);
  // Arrow keys on a focused slider or a shot's drag handle stay with that widget.
  const slider = document.body.appendChild(document.createElement("div"));
  slider.setAttribute("role", "slider");
  fireEvent.keyDown(slider, { key: "ArrowRight" });
  slider.remove();
  const handle = document.body.appendChild(document.createElement("button"));
  handle.setAttribute("aria-roledescription", "sortable");
  fireEvent.keyDown(handle, { key: "ArrowLeft" });
  handle.remove();
  expect(m.selections).toEqual(["b", "b"]);
});

it("film: the Shoot keys appear in the shortcut list while the panel is open", () => {
  let list: { id: string; key: string }[] = [];
  function Spy() {
    list = useShortcuts();
    return null;
  }
  render(<Spy />);
  mount(base("film"), "Shoot");
  expect(list.filter((c) => c.id.startsWith("film-")).map((c) => c.key)).toEqual(["[", "]", "shift+a", "arrowleft", "arrowright", "shift+y"]);
  cleanup();
  render(<Spy />);
  expect(list.some((c) => c.id.startsWith("film-"))).toBe(false);
});

it("film: Alt+Down and the move buttons reorder shots through the shot list", () => {
  const scene: Scene = { ...base("film", [camera("a", "Camera A")]), settings: { "lens-film": { shots: [shot("s1", 1), shot("s2", 2)] } } };
  const m = mount(scene, "Shoot", ["a"]);
  fireEvent.keyDown(screen.getByTestId("shot-1"), { key: "ArrowDown", altKey: true });
  const next = accept(scene, m.edits.at(-1)!);
  expect((next.settings["lens-film"] as { shots: { id: string; number: number }[] }).shots.map((s) => [s.id, s.number])).toEqual([["s2", 1], ["s1", 2]]);
  expect((screen.getByRole("button", { name: "Move shot 1 earlier" }) as HTMLButtonElement).disabled).toBe(true);
  fireEvent.click(screen.getByRole("button", { name: "Move shot 2 earlier" }));
  expect((m.edits.at(-1)![0] as { value: { shots: { id: string }[] } }).value.shots.map((s) => s.id)).toEqual(["s2", "s1"]);
});

it("film: the LED wall check lists every camera, and the wall's radius, height and arc are editable", () => {
  // Camera A looks straight at the wall; Camera B, wide and turned away, leaves it.
  const scene = base("film", [
    camera("a", "Camera A", 0, { params: { sensorFormat: "S35", sensorWidth: 24.89, sensorHeight: 18.66, focalLength: 75, focusDistance: 3, aperture: 2.8, aspect: "2.39:1" }, position: { x: 0, y: 2, z: 0 } }),
    camera("b", "Camera B", 0, { params: { sensorFormat: "S35", sensorWidth: 24.89, sensorHeight: 18.66, focalLength: 14, focusDistance: 3, aperture: 2.8, aspect: "2.39:1" }, rotation: { x: 0, y: 180, z: 0 } }),
    wall(),
  ]);
  mount(scene, "Shoot", ["a"]);
  const lines = screen.getAllByTestId("led-coverage");
  expect(lines).toHaveLength(2);
  expect(lines[0].textContent).toMatch(/^Camera A · LED volume 1: .*The frame stays on the wall\./);
  expect(lines[0].getAttribute("aria-current")).toBe("true");
  expect(lines[1].textContent).toMatch(/^Camera B · LED volume 1: .*The frame leaves the wall/);
  expect(lines[1].getAttribute("aria-current")).toBeNull();
  cleanup();

  const led = scene.objects.find((o) => o.kind === "led_wall")!;
  const Section = inspectorSection("led_wall")!;
  const edits: unknown[][] = [];
  render(<Section scene={scene} object={led} onEdit={(ops) => edits.push(ops)} disabled={false} />);
  for (const label of ["Radius (m)", "Height (m)", "Arc (°)"]) expect(screen.getByLabelText(label)).toBeTruthy();
  const arc = screen.getByLabelText("Arc (°)");
  fireEvent.change(arc, { target: { value: "120" } });
  fireEvent.blur(arc);
  const next = accept(scene, edits[0] as never);
  const changed = next.objects.find((o) => o.id === "led")!;
  const e = ledWallExtent({ ...wallParams, arc: 120 });
  expect(changed.params).toEqual({ ...wallParams, arc: 120 });
  expect(changed.size.width).toBeCloseTo(e.width);
  expect(changed.size.depth).toBeCloseTo(e.depth);
  const before = ledWallCentre(led, wallParams),
    after = ledWallCentre(changed, changed.params as LedWallParams);
  expect(after.x).toBeCloseTo(before.x);
  expect(after.y).toBeCloseTo(before.y);
  expect(after.z).toBeCloseTo(before.z);
});

it("writes a stable continuity mark through the existing shot editing operation", async () => {
  const mark = obj({ id: "mark-a", name: "Performer A", kind: "figure" });
  const scene: Scene = { ...base("film", [camera("a", "Cam"), mark, wall()]),
    settings: { "lens-film": { shots: [shot("shot-a", 1)] } } };
  const view = mount(scene, "Shoot");
  fireEvent.click(screen.getByText("Continuity"));
  const field = await screen.findByLabelText("performer mark");
  fireEvent.change(field, { target: { value: "mark-a" } });
  const stored = accept(scene, view.edits.at(-1)!);
  expect(stored.settings["lens-film"]).toMatchObject({ shots: [
    { id: "shot-a", continuity: { marks: [{ objectId: "mark-a", role: "performer" }] } },
  ] });
});
