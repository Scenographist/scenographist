import "@shared/registrations";
import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeAll, expect, it, vi } from "vitest";
import type { SceneObject } from "@shared/scene";
import { defaultArchSettings } from "@shared/lens/arch/schema";
import { accept, base, mount, obj, stubSvgGeometry } from "./lens-test-utils";

const pdfMock = vi.hoisted(() => ({ fail: "" }));
vi.mock("@shared/export/plans", async (importOriginal) => {
  const real = await importOriginal<typeof import("@shared/export/plans")>();
  return {
    ...real,
    archPlanPdf: async (...args: Parameters<typeof real.archPlanPdf>) => {
      if (pdfMock.fail) throw new Error(pdfMock.fail);
      return real.archPlanPdf(...args);
    },
  };
});

beforeAll(() => {
  stubSvgGeometry();
  URL.createObjectURL = vi.fn(() => "blob:x");
  URL.revokeObjectURL = vi.fn();
});
afterEach(() => {
  cleanup();
  pdfMock.fail = "";
});

const room = obj({ id: "r", kind: "volume", name: "Living", role: "room", size: { width: 5, depth: 4, height: 2.7 }, position: { x: 0, y: 1.35, z: 0 } });
const door = obj({ id: "d", kind: "opening", name: "Front door", role: "opening", params: { type: "door" }, size: { width: 0.9, depth: 0.2, height: 2.1 }, position: { x: 1, y: 1.05, z: 2 } });
const win = obj({ id: "w", kind: "opening", name: "Bay window", role: "opening", params: { type: "window" }, size: { width: 1.2, depth: 0.2, height: 1.2 }, position: { x: 0, y: 1.5, z: -2 } });
const wall = (id: string, x: number, z: number, len: number, alongX: boolean): SceneObject =>
  obj({ id, kind: "wall", name: id, role: "wall", position: { x, y: 1.5, z }, size: alongX ? { width: len, depth: 0.2, height: 3 } : { width: 0.2, depth: len, height: 3 } });
// Centre lines 4.2 × 5.2 m with 0.2 m walls: a 4 × 5 m clear room. The north
// and south walls stop short of the side walls' faces so nothing overlaps.
const box = [wall("north", 0, -2.6, 3.98, true), wall("south", 0, 2.6, 3.98, true), wall("east", 2.1, 0, 5.4, false), wall("west", -2.1, 0, 5.4, false)];

it("architecture: doors and windows are listed with widths that follow the units", () => {
  const m = mount(base("architecture", [room, door, win]), "Blockout");
  const list = screen.getByRole("list", { name: "Doors and windows" });
  expect(list.textContent).toContain("Front door · door0.90 m wide");
  expect(list.textContent).toContain("Bay window · window1.20 m wide");
  fireEvent.click(screen.getByText("Bay window · window"));
  expect(m.selections).toEqual(["w"]);
  cleanup();
  mount(base("architecture", [room, door, win], { "lens-arch": { ...defaultArchSettings, units: "imperial" } }), "Blockout");
  const imperial = screen.getByRole("list", { name: "Doors and windows" }).textContent!;
  expect(imperial).not.toContain(" m wide");
  expect(imperial).toMatch(/2['′] ?11/);
});

it("architecture: area rows show the ceiling height and select from the keyboard", () => {
  const m = mount(base("architecture", [room]), "Blockout");
  const row = screen.getByText("Living", { selector: "td" }).closest("tr")!;
  expect(row.textContent).toContain("ceiling 2.70 m");
  expect(row.getAttribute("tabindex")).toBe("0");
  fireEvent.keyDown(row, { key: "Enter" });
  fireEvent.keyDown(row, { key: " " });
  expect(m.selections).toEqual(["r", "r"]);
});

it("architecture: the section ends are focusable and arrow keys nudge the cut", () => {
  mount(base("architecture", [room]), "Blockout");
  fireEvent.click(screen.getByText("Section cut"));
  const plan = screen.getByLabelText("Dimensioned plan", { selector: "svg" });
  fireEvent.pointerDown(plan, { clientX: -2, clientY: 0 });
  fireEvent.pointerMove(plan, { clientX: 1, clientY: 0 });
  fireEvent.pointerUp(plan, { clientX: 2, clientY: 0 });
  expect(screen.getByText(/Section A–A' · 4\.0 m/)).toBeTruthy();
  const end = screen.getByRole("slider", { name: "Section end A'" });
  expect(end.getAttribute("tabindex")).toBe("0");
  expect(end.getAttribute("aria-valuenow")).toBe("2");
  expect(end.getAttribute("aria-valuetext")).toBe("x 2.0 m, z 0.0 m");
  fireEvent.keyDown(end, { key: "ArrowRight" });
  expect(end.getAttribute("aria-valuenow")).toBe("2.1");
  expect(screen.getByText(/Section A–A' · 4\.1 m/)).toBeTruthy();
  fireEvent.keyDown(end, { key: "ArrowRight", shiftKey: true });
  expect(screen.getByText(/Section A–A' · 4\.6 m/)).toBeTruthy();
  expect(screen.getByText("Plan and section PDF")).toBeTruthy();
});

it("architecture: tracing four closed walls adds one 20 m² room in a single edit", () => {
  let scene = base("architecture", box);
  const m = mount(scene, "Blockout");
  expect(screen.getByText(/^No rooms yet/)).toBeTruthy();
  fireEvent.click(screen.getByText("Trace rooms from walls"));
  expect(m.edits).toHaveLength(1);
  expect(m.edits[0]).toHaveLength(1);
  scene = accept(scene, m.edits[0]);
  expect(screen.getByTestId("trace-note").textContent).toBe("Traced 1 room from the walls.");
  cleanup();
  mount(scene, "Blockout");
  const added = scene.objects.find((o) => o.kind === "volume")!;
  expect(added).toMatchObject({ role: "room", name: "Room 1", size: { height: 3 } });
  expect(screen.getByLabelText("Area table").textContent).toContain("20.00 m²");
});

it("architecture: an open wall layout finds no closed rooms and makes no edits", () => {
  const m = mount(base("architecture", box.slice(0, 3)), "Blockout");
  fireEvent.click(screen.getByText("Trace rooms from walls"));
  expect(screen.getByTestId("trace-note").textContent).toMatch(/^No closed rooms found/);
  expect(m.edits).toHaveLength(0);
});

it("architecture: the plan PDF reports a failure inline and retries", async () => {
  pdfMock.fail = "Sheet too large";
  const m = mount(base("architecture", [room]), "Blockout");
  fireEvent.click(screen.getByText("Plan PDF"));
  const alert = await screen.findByRole("alert");
  expect(alert.textContent).toContain("Plan PDF failed: Sheet too large");
  pdfMock.fail = "";
  fireEvent.click(screen.getByText("Retry"));
  await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
  // The alert clears when the retry starts; the file follows once the PDF writer has loaded.
  await waitFor(() => expect(URL.createObjectURL).toHaveBeenCalled());
  expect(m.edits).toHaveLength(0);
});
