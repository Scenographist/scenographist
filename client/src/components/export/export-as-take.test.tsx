import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, expect, it, vi } from "vitest";
import type { Scene, SceneObject } from "@shared/scene";
import { getQueryFn } from "@/lib/queryClient";
import { ExportDialog } from "./ExportDialog";

// Synthetic fixtures only (#140, #543): the open scene has moved on from Take 2.
const object = (id: string, name: string, status: "final" | "blockout") =>
  ({
    id, parentId: null, name, group: "set", role: "", kind: "box", params: {}, position: { x: 0, y: 0, z: 0 }, size: { width: 1, height: 1, depth: 1 },
    rotation: { x: 0, y: 0, z: 0 }, status, asset: null, material: null, notes: null, visible: true, locked: false, provenance: "exact",
  }) as SceneObject;
const camera = { position: [1, 1, 1], target: [0, 0, 0] };
const live = {
  id: "scene-1", projectId: "p", title: "Gallery A", discipline: "stage", revision: 9,
  settings: { takes: { currentTakeId: "take-2", approvedTakeId: "take-1", camera } },
  bounds: { width: 24, depth: 18, height: 12 }, objects: [object("plinth", "Plinth", "final"), object("bench", "Bench", "blockout")],
} as unknown as Scene;
const old = { ...live, revision: 4, objects: live.objects.slice(0, 1) } as Scene;

function setup({ snapshot = old, first = undefined as Scene | undefined, currentTakeId = "take-2", failExport = false, failSave = 0, saveGate = Promise.resolve(), onShare = undefined as ((takeId: string | null) => void) | undefined } = {}) {
  const scene = { ...live, settings: { takes: { currentTakeId, approvedTakeId: "take-1", camera } } } as unknown as Scene;
  const row = (number: number, revision: number) => ({ id: `take-${number}`, sceneId: live.id, number, name: `Take ${number}`, sceneRevision: revision, current: false, approved: false });
  const takes = [row(1, 2), row(2, snapshot.revision)];
  const snapshots: Record<string, Scene> = { "take-1": first ?? { ...old, bounds: { width: 5, depth: 5, height: 5 } }, "take-2": snapshot };
  const creates: unknown[] = [], server = { saves: 0, failExport, failSave, stored: scene };
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
    if (url.endsWith("/takes") && init?.method === "POST") {
      server.saves++;
      await saveGate;
      if (server.failSave) return Response.json({ error: "This scene is too large to keep as a take" }, { status: server.failSave });
      takes.push(row(takes.length + 1, live.revision));
      snapshots[takes.at(-1)!.id] = live;
      return Response.json(takes.at(-1), { status: 201 });
    }
    if (url.endsWith("/takes")) return Response.json({ takes });
    const take = takes.find((t) => url === `/api/takes/${t.id}`);
    if (take) return Response.json({ ...take, snapshot: snapshots[take.id] });
    if (url === `/api/scenes/${live.id}`) return Response.json(server.stored);
    if (url.includes("/export-history")) return Response.json({ packages: [], next: null });
    if (url.endsWith("/exports/plan"))
      return Response.json({ kind: "stage", files: [{ path: "stage/plan.dxf", writer: "dxf-stage", estimatedBytes: 10, fidelity: "exact" }], targets: [], totalBytes: 10, warnings: ["1 object is still blockout and will export as grey boxes"] });
    if (url.endsWith("/exports")) {
      creates.push(JSON.parse(init!.body as string));
      return server.failExport ? Response.json({ error: "Export storage is busy" }, { status: 503 }) : Response.json({ id: "exp-new" });
    }
    return new Response("{}", { status: 404 });
  }));
  const client = new QueryClient({ defaultOptions: { queries: { queryFn: getQueryFn({ on401: "throw" }), retry: false, staleTime: Infinity } } });
  const sheet = (open: boolean) => <QueryClientProvider client={client}><ExportDialog scene={scene} open={open} onOpenChange={() => {}} onShare={onShare} /></QueryClientProvider>;
  const { rerender } = render(sheet(true));
  return { creates, server, show: (open: boolean) => rerender(sheet(open)) };
}
const button = (name: string) => screen.getByRole<HTMLButtonElement>("button", { name });
const ready = (name: string) => waitFor(() => expect(button(name).disabled).toBe(false));
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

it("saves the scene as the next take and exports that take", async () => {
  const s = setup();
  await ready("Save as Take 3 and export it");
  fireEvent.click(button("Save as Take 3 and export it"));
  await waitFor(() => expect(s.creates).toEqual([{ kind: "stage", options: { takeId: "take-3" } }]));
  expect(s.server.saves).toBe(1);
});

it("keeps the plain live export, which saves no take", async () => {
  const s = setup();
  await ready("Export");
  fireEvent.click(button("Export"));
  await waitFor(() => expect(s.creates).toEqual([{ kind: "stage", options: {} }]));
  expect(s.server.saves).toBe(0);
});

it("exports the current take, and saves nothing, when the scene still matches it", async () => {
  const s = setup({ snapshot: live });
  await ready("Export as Take 2");
  fireEvent.click(button("Export as Take 2"));
  await waitFor(() => expect(s.creates).toEqual([{ kind: "stage", options: { takeId: "take-2" } }]));
  expect(s.server.saves).toBe(0);
});

it("exports the take the button names when a newer take holds the same scene", async () => {
  const s = setup({ currentTakeId: "take-1", first: live, snapshot: live });
  await ready("Export as Take 1");
  fireEvent.click(button("Export as Take 1"));
  await waitFor(() => expect(s.creates).toEqual([{ kind: "stage", options: { takeId: "take-1" } }]));
  expect(s.server.saves).toBe(0);
});

it("saves a renamed scene, because its take still holds the old name", async () => {
  const s = setup({ snapshot: { ...live, title: "Old name" } });
  await ready("Save as Take 3 and export it");
  fireEvent.click(button("Save as Take 3 and export it"));
  await waitFor(() => expect(s.creates).toEqual([{ kind: "stage", options: { takeId: "take-3" } }]));
});

it("makes one take and one package when the sheet is closed and reopened during the save", async () => {
  let answer = () => {};
  const s = setup({ saveGate: new Promise<void>((resolve) => { answer = resolve; }) });
  await ready("Save as Take 3 and export it");
  fireEvent.click(button("Save as Take 3 and export it"));
  await waitFor(() => expect(s.server.saves).toBe(1));
  s.show(false);
  s.show(true);
  await ready("Save as Take 3 and export it");
  fireEvent.click(button("Save as Take 3 and export it"));
  // Long enough for a second save to be sent, if there were one.
  await new Promise((resolve) => setTimeout(resolve, 50));
  answer();
  // The reopened sheet shows the package, and nothing was made twice.
  expect(await screen.findByText(/package exp-new/)).toBeTruthy();
  expect(s.server.saves).toBe(1);
  expect(s.creates).toEqual([{ kind: "stage", options: { takeId: "take-3" } }]);
});

it("mentions a take that may have been saved only when that is not known", async () => {
  const maybe = "If the take was saved, trying again exports that one.";
  const press = async () => {
    await ready("Save as Take 3 and export it");
    fireEvent.click(button("Save as Take 3 and export it"));
  };
  const s = setup({ failSave: 503 });
  await press();
  expect((await screen.findByRole("alert")).textContent).toContain(maybe);
  s.server.failSave = 422;
  await press();
  await waitFor(() => expect(screen.getByRole("alert").textContent).not.toContain(maybe));
  // The last edits have not reached the server.
  s.server.stored = old;
  await press();
  await waitFor(() => expect(screen.getByRole("alert").textContent).toContain("so no take was saved"));
  expect(screen.getByRole("alert").textContent).not.toContain(maybe);
});

it("stays on the saved take when the export fails, with the exclusion still confirmed", async () => {
  const s = setup({ failExport: true });
  fireEvent.change(screen.getByRole("combobox", { name: "Blockout objects", hidden: true }), { target: { value: "omit" } });
  fireEvent.click(await screen.findByRole("button", { name: "Keep excluded" }));
  await ready("Save as Take 3 and export it");
  fireEvent.click(button("Save as Take 3 and export it"));
  expect((await screen.findByRole("alert")).textContent).toContain("Export storage is busy");
  expect(screen.getByTestId<HTMLSelectElement>("export-source").value).toBe("take-3");
  expect(screen.queryByTestId("export-as-take")).toBeNull();
  s.server.failExport = false;
  await ready("Export");
  fireEvent.click(button("Export"));
  const request = { kind: "stage", options: { blockout: "omit", takeId: "take-3" } };
  await waitFor(() => expect(s.creates).toEqual([request, request]));
  expect(s.server.saves).toBe(1);
});

it("exports nothing when the take is refused, and says why", async () => {
  const s = setup({ failSave: 422 });
  await ready("Save as Take 3 and export it");
  fireEvent.click(button("Save as Take 3 and export it"));
  expect((await screen.findByRole("alert")).textContent).toContain("Nothing was exported. This scene is too large to keep as a take");
  expect(s.creates).toEqual([]);
  expect(screen.getByTestId<HTMLSelectElement>("export-source").value).toBe("");
});

it("marks the takes, and says what goes out unfinished and what is not checked", async () => {
  setup();
  expect(await screen.findByRole("option", { name: "Take 1 · revision 2 · Approved" })).toBeTruthy();
  expect(screen.getByRole("option", { name: "Take 2 · revision 4 · Current, Latest" })).toBeTruthy();
  expect((await screen.findByTestId("export-blockout")).textContent).toBe("1 object is still blockout and will export as grey boxes.");
  expect(screen.getByTestId("export-not-checked").textContent).toBe("Whether the receiver’s program opens it. Also loads, fixings, exits and local rules");
  fireEvent.click(screen.getByTestId("pack-engine"));
  expect(screen.getByTestId("export-not-checked").textContent).toBe("Whether the receiver’s program opens it");
});

it("hands the chosen take, or the live scene, to Share once it has closed", async () => {
  const onShare = vi.fn();
  const s = setup({ onShare });
  await ready("Save as Take 3 and export it");
  fireEvent.click(button("Share a link instead"));
  expect(onShare).not.toHaveBeenCalled();
  s.show(false);
  await waitFor(() => expect(onShare).toHaveBeenLastCalledWith(null));
  s.show(true);
  await ready("Save as Take 3 and export it");
  fireEvent.change(screen.getByTestId("export-source"), { target: { value: "take-1" } });
  fireEvent.click(button("Share a link instead"));
  s.show(false);
  await waitFor(() => expect(onShare).toHaveBeenLastCalledWith("take-1"));
  // Closed without that button, nothing opens.
  s.show(true); s.show(false);
  await new Promise((done) => setTimeout(done, 20));
  expect(onShare).toHaveBeenCalledTimes(2);
});
