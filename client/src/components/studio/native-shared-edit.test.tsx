import { useState } from "react";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { NATIVE_COMPOSITION_KEY, nativeRegenerationDiff, type NativeComposition } from "@shared/native/composition";
import { PARTS_MATERIALS_KEY, type Scene } from "@shared/scene";
import { NativeStarters } from "./native-starters";

const copy = (id: string, x: number, materialOverrides = {}) =>
  ({ id, definitionId: "frame", parentId: null, position: [x, 0, 0] as [number, number, number], rotation: [0, 0, 0] as [number, number, number], locked: false, materialOverrides });
const start: NativeComposition = {
  version: 1, units: "m", id: "world", revision: 0,
  definitions: [{ version: 1, units: "m", id: "frame", revision: 0, name: "Entrance", kind: "frame", width: 3, height: 2, depth: 0.1, openingWidth: 2, openingHeight: 1.5 }],
  instances: [copy("a", 0), copy("b", 4, { "native:frame:right": "red" })],
};
let scene: Scene, setScene: (scene: Scene) => void, writes: NativeComposition[], refuse: string | null;
const saved = () => scene.settings[NATIVE_COMPOSITION_KEY] as NativeComposition;
const withWorld = (world: NativeComposition, revision: number) =>
  ({ id: "s", revision, settings: { [NATIVE_COMPOSITION_KEY]: world, [PARTS_MATERIALS_KEY]: { locked: false, materials: [{ id: "red", name: "Red paint", color: "#ff0000", roughness: 0.5, metalness: 0 }] } } }) as unknown as Scene;

beforeEach(() => {
  writes = [];
  refuse = null;
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
    expect(url).toBe("/api/scenes/s/native-composition/preview");
    const { baseRevision, composition } = JSON.parse(String(init!.body));
    if (refuse) return new Response(JSON.stringify({ error: refuse }), { status: 422 });
    return new Response(JSON.stringify({ baseRevision, diff: nativeRegenerationDiff(saved(), composition, saved().revision) }));
  }));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

function Host({ world }: { world: NativeComposition }) {
  const [value, set] = useState(() => withWorld(world, 10));
  scene = value;
  setScene = set;
  return <NativeStarters scene={value} disabled={false} onEdit={(ops) => {
    const next = (ops[0] as { value: NativeComposition }).value;
    writes.push(next);
    set((was) => withWorld(next, was.revision + 1));
  }} />;
}
function open(world = start) {
  render(<QueryClientProvider client={new QueryClient()}><Host world={world} /></QueryClientProvider>);
  fireEvent.click(screen.getByRole("button", { name: "Native assets" }));
}
const pick = (id: string) => fireEvent.change(screen.getByLabelText("Native instance"), { target: { value: id } });
function widen(to: string) {
  fireEvent.change(screen.getByLabelText("Opening width (m)"), { target: { value: to } });
  fireEvent.click(screen.getByRole("button", { name: "Apply native edit" }));
}
const review = () => screen.findByRole("region", { name: "Preview shared change" });

it("previews a shared size change, names what stays local, and saves only on Apply", async () => {
  open();
  pick("a");
  widen("2.4");
  const region = await review();
  await within(region).findByText("2 objects change. Nothing is saved yet.");
  expect(region.textContent).toContain("right keeps Red paint");
  expect(writes).toEqual([]);
  fireEvent.click(within(region).getByRole("button", { name: "Apply to all 2" }));
  expect(writes).toHaveLength(1);
  expect(writes[0].definitions[0]).toMatchObject({ openingWidth: 2.4, revision: 1 });
  expect(writes[0].instances).toEqual(start.instances);
  expect(document.activeElement).toBe(screen.getByLabelText("Native instance"));
});

it("changes only one copy when asked, and not a copy whose parts were edited", async () => {
  open();
  pick("a");
  widen("2.4");
  fireEvent.click(within(await review()).getByLabelText("Only this one"));
  await screen.findByText("1 object changes. Nothing is saved yet.");
  fireEvent.click(screen.getByRole("button", { name: "Apply to this one" }));
  expect(writes[0].definitions).toHaveLength(2);
  expect(writes[0].definitions[0]).toEqual(start.definitions[0]);
  expect(writes[0].instances[1]).toEqual(start.instances[1]);
  cleanup();
  open();
  pick("b");
  widen("2.4");
  expect((within(await review()).getByLabelText("Only this one") as HTMLInputElement).disabled).toBe(true);
  expect(screen.getByText(/has its own part names or materials/)).toBeTruthy();
});

it("previews again on top of someone else's change instead of overwriting it", async () => {
  open();
  pick("a");
  widen("2.4");
  await screen.findByText("2 objects change. Nothing is saved yet.");
  const theirs = { ...start, revision: 1, definitions: [{ ...start.definitions[0], revision: 1, height: 2.5 }] } as NativeComposition;
  act(() => setScene(withWorld(theirs, 11)));
  expect((screen.getByRole("button", { name: "Apply to all 2" }) as HTMLButtonElement).disabled).toBe(true);
  await waitFor(() => expect((screen.getByRole("button", { name: "Apply to all 2" }) as HTMLButtonElement).disabled).toBe(false));
  fireEvent.click(screen.getByRole("button", { name: "Apply to all 2" }));
  expect(writes[0]).toMatchObject({ revision: 2, definitions: [{ height: 2.5, openingWidth: 2.4, revision: 2 }] });
});

it("shows the server's refusal and leaves the saved composition alone", async () => {
  refuse = "Locked native instance or parent: b";
  open();
  pick("a");
  widen("2.4");
  expect((await within(await review()).findByRole("alert")).textContent).toContain("Locked native instance");
  expect((screen.getByRole("button", { name: "Apply to all 2" }) as HTMLButtonElement).disabled).toBe(true);
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
  expect(screen.queryByRole("region", { name: "Preview shared change" })).toBeNull();
  expect(writes).toEqual([]);
});

it("saves a placement change or an unshared resize straight away", () => {
  open({ ...start, instances: [start.instances[0]] });
  widen("2.4");
  fireEvent.change(screen.getByLabelText("Position X (m)"), { target: { value: "1.5" } });
  fireEvent.click(screen.getByRole("button", { name: "Apply native edit" }));
  expect(writes.map((world) => [world.definitions[0].revision, world.instances[0].position[0]])).toEqual([[1, 0], [1, 1.5]]);
  expect(fetch).not.toHaveBeenCalled();
});

it("duplicates, groups and offers a group's own placement", () => {
  open();
  pick("b");
  fireEvent.click(screen.getByRole("button", { name: "Duplicate as linked copy" }));
  expect(writes[0].instances[2]).toMatchObject({ definitionId: "frame", position: [7.5, 0, 0], materialOverrides: { "native:frame:right": "red" } });
  fireEvent.change(screen.getByLabelText("Group with"), { target: { value: "b" } });
  fireEvent.click(screen.getByRole("button", { name: "Group" }));
  expect((screen.getByLabelText("Native instance") as HTMLSelectElement).selectedOptions[0].textContent).toBe("Group of 2 · 4");
  expect(screen.queryByLabelText("Width (m)")).toBeNull();
  expect(screen.queryByText("Semantic parts")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Duplicate group" }));
  expect(writes[2].instances).toHaveLength(7);
  expect(writes[2].definitions).toHaveLength(1);
});
