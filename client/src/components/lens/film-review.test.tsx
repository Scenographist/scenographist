import "@shared/registrations";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeAll, expect, it, vi } from "vitest";
import type { Scene, SceneOp } from "@shared/scene";
import { filmContinuityScene } from "../../../../tests/fixtures/exports/film-continuity";
import { ShotReview } from "./film-review";
import { accept, planAt, stubSvgGeometry } from "./lens-test-utils";

beforeAll(stubSvgGeometry);
afterEach(() => { cleanup(); sessionStorage.clear(); });

/** Shot 1 on Cam with a performer and an eyeline mark; shots 2 and 3 on the other Cam and Cam_2, without them. */
function reviewScene(): Scene {
  const s = filmContinuityScene();
  const mark = s.objects.find((o) => o.id === "mark-a")!;
  s.bounds = { width: 40, depth: 40, height: 12 };
  Object.assign(mark, { name: "Ada", position: { x: 0, y: 3, z: -2 }, size: { width: 0.3, height: 0.3, depth: 0.3 } });
  s.objects.push({ ...mark, id: "look-a", name: "Window", position: { x: 2, y: 3, z: 0 } });
  const film = s.settings["lens-film"] as { shots: { id: string; number: number; cameraId: string; continuity: { marks: { objectId: string; role: string }[]; ledWallId: string | null } }[] };
  film.shots[0].continuity.marks.push({ objectId: "look-a", role: "eyeline" });
  const third = structuredClone(film.shots[1]);
  film.shots.push(Object.assign(third, { id: "shot-2", number: 3, cameraId: "cam-2", continuity: { ...third.continuity, ledWallId: null } }));
  return s;
}
function open(scene: Scene, disabled = false) {
  const edits: SceneOp[][] = [], onOpenChange = vi.fn();
  const ui = (s: Scene, shown = true) => <ShotReview scene={s} open={shown} onOpenChange={onOpenChange} onEdit={(ops) => edits.push(ops)} disabled={disabled} />;
  const view = render(ui(scene));
  return { edits, onOpenChange, show: (s: Scene, shown = true) => view.rerender(ui(s, shown)), unmount: view.unmount };
}
const reading = (shot: number, key: string) => within(screen.getByRole("region", { name: `Shot ${shot} readings` })).getByTestId(`reading-${key}`);
const button = (name: string | RegExp) => screen.getByRole("button", { name }) as HTMLButtonElement;

it("shows two shots, tells cameras with one name apart, and names coverage that is not resolved", () => {
  open(reviewScene());
  expect(button("Shot 1").getAttribute("aria-pressed")).toBe("true");
  expect(screen.getByLabelText("Framing of shot 1")).toBeTruthy();
  const strip = screen.getByRole("region", { name: "Shots" });
  expect(strip.textContent).toContain("Cam (Cam in USD)");
  expect(strip.textContent).toContain("Cam (Cam_3 in USD)");
  expect(strip.textContent).toContain("Wall misses 32 of 1920 columns");
  expect(screen.getByText("Unresolved: Wall misses 32 of 1920 columns")).toBeTruthy();
  fireEvent.click(button("Shot 2"));
  expect(screen.getByLabelText("Framing of shot 2")).toBeTruthy();
  // The third shot takes the place of the one in the large frame.
  fireEvent.click(within(strip).getByText("Cam_2 · 50 mm · h 3.0 m").closest("button")!);
  expect(screen.getByLabelText("Framing of shot 3")).toBeTruthy();
  expect(screen.getByText("Unresolved: No wall chosen")).toBeTruthy();
  expect(screen.queryByRole("region", { name: "Shot 2 readings" })).toBeNull();
  fireEvent.click(button("Hide all shots · 3"));
  expect(screen.queryByText("Cam_2 · 50 mm · h 3.0 m")).toBeNull();
  expect(button("Show all shots · 3").getAttribute("aria-expanded")).toBe("false");
});

it("shows which readings a moved mark changes, in the shot that uses it only, and saves nothing", () => {
  const { edits } = open(reviewScene());
  expect(reading(1, "focus").textContent).toBe("Focus0.75 m behind the focus");
  fireEvent.click(button("Back by 0.10 m"));
  expect(reading(1, "focus").textContent).toBe("FocusChangedWas 0.75 m behind the focus, now 0.85 m behind the focus");
  expect(reading(1, "eyeline").textContent).toContain("Changed");
  // Straight back along the axis keeps the wall behind the mark where it was.
  expect(reading(1, "wall").dataset.changed).toBeUndefined();
  fireEvent.click(button("Right by 0.10 m"));
  expect(reading(1, "wall").textContent).toContain("Changed");
  expect(screen.getByRole("region", { name: "Shot 2 readings" }).textContent).toContain("nothing here changes");
  expect(button(/^Shot 1/).textContent).toBe("Shot 1 · changes");
  expect(button(/^Shot 2$/)).toBeTruthy();
  expect(screen.getByTestId("mark-before")).toBeTruthy();
  expect(edits).toEqual([]);
  fireEvent.click(button("Discard"));
  expect(reading(1, "focus").textContent).toBe("Focus0.75 m behind the focus");
  expect(screen.queryByTestId("mark-before")).toBeNull();
});

it("saves one move of the mark, and can put it back", () => {
  let scene = reviewScene();
  const { edits, show } = open(scene);
  fireEvent.click(button("Left by 0.10 m"));
  fireEvent.click(button("Save move"));
  expect(edits).toEqual([[{ type: "move", id: "mark-a", position: { x: -0.1, y: 3, z: -2 } }]]);
  const before = scene;
  scene = accept(scene, edits[0]);
  // Everything but the mark is as it was, the shots and the artist's focus included.
  expect(scene.settings).toEqual(before.settings);
  show(scene);
  expect(screen.getByText(/Move saved/)).toBeTruthy();
  fireEvent.click(button("Undo move"));
  expect(accept(scene, edits[1]).objects).toEqual(before.objects);
});

it("keeps an unsaved move through closing and reopening, and offers a saved one again when it comes back out", () => {
  const scene = reviewScene(), first = open(scene);
  fireEvent.click(button("Right by 0.10 m"));
  first.show(scene, false);
  first.unmount();
  const { edits, show } = open(scene);
  expect(screen.getByText(/Ada moved 0.10 m. Not saved./)).toBeTruthy();
  fireEvent.click(button("Save move"));
  expect(sessionStorage.length).toBe(0);
  show(accept(scene, edits[0]));
  show(scene); // The server refused it, or someone undid it.
  fireEvent.click(button("Try it again"));
  expect(screen.getByText(/Ada moved 0.10 m. Not saved./)).toBeTruthy();
});

it("refuses a move the scene would refuse and keeps it, and will not move a locked mark", () => {
  const scene = reviewScene();
  // Another object already breaks the same rule, with the same words.
  scene.objects.push({ ...scene.objects.find((o) => o.id === "look-a")!, id: "stray", position: { x: 300, y: 3, z: 0 } });
  const { edits, show } = open(scene);
  fireEvent.click(screen.getByText("Lens and exact position"));
  const field = screen.getByLabelText("Mark X (m)");
  fireEvent.change(field, { target: { value: "500" } });
  fireEvent.blur(field);
  fireEvent.click(button("Save move"));
  expect(screen.getByRole("alert").textContent).toContain("Your move is still here");
  expect(edits).toEqual([]);
  expect(button("Discard").disabled).toBe(false);
  const locked = structuredClone(scene);
  locked.objects.find((o) => o.id === "mark-a")!.locked = true;
  show(locked);
  expect(screen.getByText(/Ada is locked/)).toBeTruthy();
  expect(button("Save move").disabled).toBe(true);
  expect(button("Left by 0.10 m").disabled).toBe(true);
});

it("moves the mark on the plan with a pointer or the arrow keys", () => {
  open(reviewScene());
  fireEvent.click(button("Plan"));
  const plan = planAt("Plan of shot 1");
  const at = (x: number, z: number) => { const { el, init } = plan(x, z); return [el, init] as const; };
  // Far from any mark nothing is picked up.
  fireEvent.pointerDown(...at(8, 6)); fireEvent.pointerMove(...at(7, 6)); fireEvent.pointerUp(...at(7, 6));
  expect(screen.queryByText(/Not saved\./)).toBeNull();
  fireEvent.pointerDown(...at(0, -2)); fireEvent.pointerMove(...at(1, -2)); fireEvent.pointerUp(...at(1, -2));
  expect(screen.getByText(/Ada moved 1.00 m. Not saved./)).toBeTruthy();
  fireEvent.keyDown(screen.getByTestId("plan-mark"), { key: "ArrowLeft", shiftKey: true });
  expect(screen.getByText(/Ada moved 0.50 m. Not saved./)).toBeTruthy();
});

it("keeps the height somebody else gave the mark, when a move is saved and when it is undone", () => {
  const raise = (s: Scene, y: number): Scene => ({ ...s, objects: s.objects.map((o) => o.id === "mark-a" ? { ...o, position: { ...o.position, y } } : o) });
  let scene = reviewScene();
  const { edits, show } = open(scene);
  fireEvent.click(button("Right by 0.10 m"));
  show(scene = raise(scene, 3.5));
  fireEvent.click(button("Save move"));
  expect(edits[0]).toEqual([{ type: "move", id: "mark-a", position: { x: 0.1, y: 3.5, z: -2 } }]);
  show(scene = raise(accept(scene, edits[0]), 4));
  fireEvent.click(button("Undo move"));
  expect(edits[1]).toEqual([{ type: "move", id: "mark-a", position: { x: 0, y: 4, z: -2 } }]);
});

it("works with one shot, with none, and while editing is off", () => {
  const scene = reviewScene(), film = scene.settings["lens-film"] as { shots: unknown[] };
  film.shots = film.shots.slice(0, 1);
  const { show } = open(scene, true);
  expect(screen.getByText("Add a second shot to compare.")).toBeTruthy();
  fireEvent.click(button("Left by 0.10 m"));
  expect(button("Save move").disabled).toBe(true);
  show({ ...scene, settings: {} });
  expect(screen.getByText(/No shots yet/)).toBeTruthy();
});
