import { act, cleanup, fireEvent, render, renderHook, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { Scene, SceneObject } from "@shared/scene";
import { handleShortcut } from "@/lib/shortcuts";
import { FieldStudio, type FieldPanel, type FieldView } from "./field-studio";
import type { Measured } from "./measure-model";
import { FIELD_NOTES_KEY, attachToNote, readFieldNotes, storeFieldNotes, useFieldMeasurement, useFieldNotes, withFieldNote } from "./field-notes";

// WebGL is not available here; the stand-in records what Field hands it.
const viewports: { view?: string; goTo?: unknown; onCamera?: unknown; onDistanceMeasured?: (measured: Measured | null) => void }[] = [];
vi.mock("./viewport", () => ({
  Viewport: (props: (typeof viewports)[number]) => { viewports.push(props); return null; },
}));

const object = (id: string, extra: Partial<SceneObject> = {}): SceneObject => ({
  id, parentId: null, name: id, group: "set", role: "", kind: "box", params: {},
  position: { x: 3, y: 0.55, z: 0 }, size: { width: 1.2, height: 1.1, depth: 0.6 },
  rotation: { x: 0, y: 0, z: 0 }, status: "blockout", provenance: "exact",
  asset: null, material: null, notes: null, visible: true, locked: false, ...extra,
});
const scene: Scene = {
  id: "scene", projectId: "project", title: "Harbour light exhibition", discipline: "stage", revision: 2,
  settings: {}, bounds: { width: 24, depth: 18, height: 12 }, objects: [object("Vitrine 4"), object("Hidden", { visible: false })],
};
const measuredOf = (metres: number, extra: Partial<Measured> = {}): Measured => ({ kind: "points", metres, a: { x: 0, y: 0, z: 0 }, b: { x: metres, y: 0, z: 0 }, ...extra });
afterEach(() => { cleanup(); viewports.length = 0; localStorage.clear(); });

it("keeps drafts per scene and object, and drops empty ones", () => {
  const store = new Map<string, string>();
  const storage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v), removeItem: (k: string) => void store.delete(k) };
  const notes = withFieldNote({}, "Vitrine 4", "Move west");
  storeFieldNotes("scene", notes, storage);
  expect(store.get(`${FIELD_NOTES_KEY}.scene`)).toBe(JSON.stringify({ "Vitrine 4": "Move west" }));
  expect(readFieldNotes("scene", storage)).toEqual({ "Vitrine 4": "Move west" });
  expect(readFieldNotes("other", storage)).toEqual({});
  storeFieldNotes("scene", withFieldNote(notes, "Vitrine 4", "  "), storage);
  expect(store.has(`${FIELD_NOTES_KEY}.scene`)).toBe(false);
  expect(readFieldNotes("scene", { getItem: () => "[1]" })).toEqual({});
  expect(readFieldNotes("scene", { getItem: () => "{\"a\":3,\"b\":\"ok\"}" })).toEqual({ b: "ok" });
  expect(readFieldNotes("scene", { getItem: () => { throw new Error("blocked"); } })).toEqual({});
  expect(() => storeFieldNotes("scene", notes, { setItem: () => { throw new Error("blocked"); }, removeItem: () => {} })).not.toThrow();
  expect(attachToNote("", "Measured 1.9 m")).toBe("Measured 1.9 m");
  expect(attachToNote("Check jamb  \n", "Measured 1.9 m")).toBe("Check jamb\nMeasured 1.9 m");
});

it("useFieldNotes stores as the person types and follows the scene", () => {
  const { result, rerender } = renderHook(({ id }) => useFieldNotes(id), { initialProps: { id: "scene" as string | undefined } });
  act(() => result.current[1]("Vitrine 4", "Draft"));
  expect(result.current[0]).toEqual({ "Vitrine 4": "Draft" });
  expect(readFieldNotes("scene")).toEqual({ "Vitrine 4": "Draft" });
  rerender({ id: "other" });
  expect(result.current[0]).toEqual({});
  rerender({ id: "scene" });
  expect(result.current[0]).toEqual({ "Vitrine 4": "Draft" });
});

it("useFieldNotes follows a draft changed in another tab, and the next one typed here keeps it", () => {
  const { result } = renderHook(() => useFieldNotes("scene"));
  act(() => result.current[1]("Vitrine 4", "Old text"));
  // Another tab: the store changes and only then does this window hear of it.
  storeFieldNotes("scene", { "Vitrine 4": "New text" });
  storeFieldNotes("other", { Lamp: "Elsewhere" });
  act(() => void window.dispatchEvent(new StorageEvent("storage", { key: `${FIELD_NOTES_KEY}.other` })));
  expect(result.current[0]).toEqual({ "Vitrine 4": "Old text" });
  act(() => void window.dispatchEvent(new StorageEvent("storage", { key: `${FIELD_NOTES_KEY}.scene` })));
  expect(result.current[0]).toEqual({ "Vitrine 4": "New text" });
  act(() => result.current[1]("Bench", "Here"));
  expect(readFieldNotes("scene")).toEqual({ "Vitrine 4": "New text", Bench: "Here" });
});

function renderField(options: { onPost?: (id: string, text: string) => Promise<string>; refused?: string; scene?: Scene; selected?: string[]; panel?: FieldPanel; history?: Partial<Parameters<typeof FieldStudio>[0]["history"]>; notes?: Record<string, string>; measurement?: Measured | null; view?: FieldView } = {}) {
  const calls = { panels: [] as FieldPanel[], views: [] as FieldView[], notes: [] as [string, string][], comments: [] as string[], edits: [] as unknown[], exits: 0, measurements: [] as (Measured | null)[] };
  const props = {
    scene: options.scene ?? scene, selected: options.selected ?? [], tool: "select" as const, panel: options.panel ?? null,
    onPanelChange: (p: FieldPanel) => calls.panels.push(p), onSelect: () => {}, onEdit: (ops: unknown[]) => void calls.edits.push(ops), onTool: () => {},
    onComment: (id: string) => calls.comments.push(id), onPost: options.onPost ?? (async () => ""), onExit: () => { calls.exits++; },
    onTakes: () => {}, onShare: () => {}, onExport: () => {}, inspector: null, jobs: [], disabled: false, assetUrl: (k: string) => k,
    history: { pending: false, canUndo: false, canRedo: false, undo: async () => {}, redo: async () => {}, ...options.history }, connection: "live", refused: options.refused,
    view: options.view ?? ("perspective" as FieldView), onViewChange: (v: FieldView) => calls.views.push(v),
    measurement: options.measurement ?? null, onMeasurement: (measured: Measured | null) => calls.measurements.push(measured),
    notes: options.notes ?? {}, onNote: (id: string, text: string) => calls.notes.push([id, text]),
  };
  render(<FieldStudio {...props} />);
  return calls;
}

it("has a slim Back and saved header, one Plan/3D switch and the thumb actions Select, Measure, Note and More", () => {
  const calls = renderField({ view: "plan" });
  expect(document.activeElement).toBe(screen.getByRole("button", { name: /Back\s*to Studio/ }));
  expect(screen.getByTestId("guided-save-state").textContent).toBe("✓Saved");
  expect(screen.getByTitle("All changes saved")).toBeTruthy();
  const field = screen.getByRole("group", { name: "Field view" });
  expect(field.querySelectorAll("button")).toHaveLength(2);
  expect(screen.getByRole("button", { name: "Plan" }).getAttribute("aria-pressed")).toBe("true");
  fireEvent.click(screen.getByRole("button", { name: "3D" }));
  expect(calls.views).toEqual(["perspective"]);
  const nav = screen.getByRole("navigation", { name: "Field actions" });
  expect(Array.from(nav.querySelectorAll("button"), b => b.textContent)).toEqual(["Select Q", "Measure M", "Note N", "More ⇧M"]);
  // Nothing selected: Note is unavailable, and nothing is offered for Dimensions.
  expect((screen.getByRole("button", { name: "Note N" }) as HTMLButtonElement).disabled).toBe(true);
  expect(screen.queryByRole("button", { name: "Dimensions" })).toBeNull();
  // Plan stays north-up; only 3D carries the camera.
  expect(viewports.at(-1)).toMatchObject({ view: "plan", goTo: undefined, onCamera: undefined });
  fireEvent.click(screen.getByRole("button", { name: /Back\s*to Studio/ }));
  expect(calls.exits).toBe(1);
});

it("clears the last distance when the first point of a new measurement is picked", () => {
  const calls = renderField({ measurement: measuredOf(5) });
  const report = viewports.at(-1)!.onDistanceMeasured!;
  act(() => report(null));
  act(() => report(measuredOf(2.5)));
  expect(calls.measurements).toEqual([null, measuredOf(2.5)]);
});

it("names the selection with its size and opens Dimensions", () => {
  const calls = renderField({ selected: ["Vitrine 4"], notes: { "Vitrine 4": "Check" } });
  const strip = screen.getByTestId("field-selection");
  expect(strip.textContent).toContain("Vitrine 4 · selected");
  expect(strip.textContent).toContain("1.2 m × 0.6 m × 1.1 m · draft note");
  fireEvent.click(screen.getByRole("button", { name: "Dimensions" }));
  expect(calls.panels).toEqual(["dimensions"]);
  fireEvent.click(screen.getByRole("button", { name: "Note N" }));
  expect(calls.panels).toEqual(["dimensions", "note"]);
});

it("Dimensions is a short sheet with the three sizes; the full inspector is one step on", () => {
  const calls = renderField({ selected: ["Vitrine 4"], panel: "dimensions" });
  const sheet = screen.getByRole("dialog", { name: "Dimensions of Vitrine 4" });
  expect(Array.from(sheet.querySelectorAll("input"), i => [i.getAttribute("aria-label"), i.value])).toEqual([["Width", "1.2"], ["Depth", "0.6"], ["Height", "1.1"]]);
  const width = screen.getByLabelText("Width");
  expect(document.activeElement).toBe(width);
  fireEvent.change(width, { target: { value: "1.4" } });
  fireEvent.blur(width);
  expect(calls.edits).toEqual([[{ type: "resize", id: "Vitrine 4", size: { width: 1.4, height: 1.1, depth: 0.6 } }]]);
  // A new height moves the centre too, so the object stays on its base (#5).
  const height = screen.getByLabelText("Height"), { position } = scene.objects.find(o => o.id === "Vitrine 4")!;
  fireEvent.change(height, { target: { value: "2.1" } });
  fireEvent.blur(height);
  expect(calls.edits[1]).toMatchObject([
    { type: "resize", id: "Vitrine 4", size: { width: 1.2, height: 2.1, depth: 0.6 } },
    { type: "move", id: "Vitrine 4", position: { x: position.x, y: expect.closeTo(position.y + 0.5, 6), z: position.z } },
  ]);
  fireEvent.click(screen.getByRole("button", { name: "All properties" }));
  expect(calls.panels).toEqual(["inspect"]);
});

it("Dimensions says why a size was refused, on the sheet itself", () => {
  renderField({ selected: ["Vitrine 4"], panel: "dimensions", refused: "Too wide for the scene" });
  const sheet = screen.getByRole("dialog", { name: "Dimensions of Vitrine 4" });
  expect(sheet.contains(screen.getByRole("alert"))).toBe(true);
  expect(screen.getByRole("alert").textContent).toBe("Change not saved: Too wide for the scene");
});

it("does not offer an edit of fixed sizes, and opens the inspector for a part, whose size is its mesh's", () => {
  renderField({ selected: ["Vitrine 4"], panel: "dimensions", scene: { ...scene, objects: [object("Vitrine 4", { locked: true })] } });
  expect((screen.getByLabelText("Width") as HTMLInputElement).matches(":disabled")).toBe(true);
  expect(screen.getByText(/These sizes are fixed/)).toBeTruthy();
  cleanup();
  const calls = renderField({ selected: ["Leg"], scene: { ...scene, objects: [object("Leg", { kind: "part", params: { name: "Leg" } })] } });
  fireEvent.click(screen.getByRole("button", { name: "Dimensions" }));
  expect(calls.panels).toEqual(["inspect"]);
});

it("drafts a note as the person types, attaches the measurement and posts only through review", () => {
  const calls = renderField({ selected: ["Vitrine 4"], panel: "note", measurement: measuredOf(1.85), notes: { "Vitrine 4": "Move west" } });
  const dialog = screen.getByRole("dialog", { name: "Note on Vitrine 4" });
  const draft = screen.getByLabelText("Draft note");
  expect((draft as HTMLTextAreaElement).value).toBe("Move west");
  expect(screen.getByTestId("field-note-state").textContent).toBe("Draft · not posted · kept on this device");
  fireEvent.change(draft, { target: { value: "Move west 0.30 m" } });
  expect(calls.notes.at(-1)).toEqual(["Vitrine 4", "Move west 0.30 m"]);
  fireEvent.click(screen.getByRole("button", { name: "Attach 1.85 m" }));
  expect(calls.notes.at(-1)).toEqual(["Vitrine 4", "Move west\nMeasured 1.85 m"]);
  expect(dialog).toBeTruthy();
  expect(calls.comments).toEqual([]);
});

it("does not open a note for a hidden object", () => {
  renderField({ selected: ["Hidden"], panel: "note" });
  expect(screen.queryByRole("dialog")).toBeNull();
  expect((screen.getByRole("button", { name: "Note N" }) as HTMLButtonElement).disabled).toBe(true);
});

it("undoes and redoes by key and button with every sheet closed, and registers the keys once", async () => {
  const undo = vi.fn(async () => {}), redo = vi.fn(async () => {});
  renderField({ history: { canUndo: true, canRedo: true, undo, redo } });
  expect(screen.queryByRole("dialog")).toBeNull();
  handleShortcut(new KeyboardEvent("keydown", { key: "z", ctrlKey: true }));
  handleShortcut(new KeyboardEvent("keydown", { key: "Z", ctrlKey: true, shiftKey: true }));
  expect([undo.mock.calls.length, redo.mock.calls.length]).toEqual([1, 1]);
  fireEvent.click(screen.getByRole("button", { name: "Undo scene edit" }));
  fireEvent.click(screen.getByRole("button", { name: "Redo scene edit" }));
  expect([undo.mock.calls.length, redo.mock.calls.length]).toEqual([2, 2]);
  cleanup();
  // More tools shows the same buttons; a second registration would throw.
  renderField({ panel: "more", history: { canUndo: true, undo, unsaved: "offline" } });
  handleShortcut(new KeyboardEvent("keydown", { key: "z", ctrlKey: true }));
  expect(undo).toHaveBeenCalledTimes(3);
  expect(screen.getByTestId("guided-save-state").textContent).toBe("!Not saved yet");
});

it("keeps the measurement until the geometry changes, wherever that happens", () => {
  const { result, rerender } = renderHook(({ scene }) => useFieldMeasurement(scene), { initialProps: { scene: scene as Scene | undefined } });
  act(() => result.current[1](measuredOf(5)));
  rerender({ scene: { ...scene, revision: 3, objects: scene.objects.map(o => ({ ...o, name: `${o.name} renamed` })) } });
  expect(result.current[0]?.metres).toBe(5);
  rerender({ scene: { ...scene, revision: 4, objects: scene.objects.map(o => ({ ...o, position: { ...o.position, x: 1 } })) } });
  expect(result.current[0]).toBeNull();
});

it("posts a note as the account in one action, then clears the draft (#1091)", async () => {
  const onPost = vi.fn(async () => "Posted on Take 3. Only you see it.");
  const calls = renderField({ selected: ["Vitrine 4"], panel: "note", notes: { "Vitrine 4": " Move west " }, onPost });
  fireEvent.click(screen.getByRole("button", { name: "Post for me only" }));
  expect((await screen.findByText("Posted on Take 3. Only you see it.")).getAttribute("role")).toBe("status");
  expect(onPost).toHaveBeenCalledWith("Vitrine 4", "Move west");
  expect(calls.notes).toEqual([["Vitrine 4", ""]]);
  // No review link is opened on the way.
  expect(calls.comments).toEqual([]);
});

it("keeps a note that could not be posted, and says why (#1091)", async () => {
  const calls = renderField({ selected: ["Vitrine 4"], panel: "note", notes: { "Vitrine 4": "Move west" }, onPost: async () => { throw new Error("Save a take first."); } });
  fireEvent.click(screen.getByRole("button", { name: "Post for me only" }));
  expect((await screen.findByRole("alert")).textContent).toBe("Not confirmed. Your note is kept. Save a take first.");
  expect(calls.notes).toEqual([]);
});
