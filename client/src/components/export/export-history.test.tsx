import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Scene, SceneObject } from "@shared/scene";
import { getQueryFn } from "@/lib/queryClient";
import { ExportDialog } from "./ExportDialog";
import { alreadyExported, type PastPackage } from "./export-history";
import { exportTakeNext } from "./kept-settings";

// Synthetic fixtures only: a saved take that holds different objects from the
// live scene, and earlier packages of both (#140, #543).
const object = (id: string, name: string, extra: Partial<SceneObject> = {}) =>
  ({
    id, parentId: null, name, group: "set", role: "", kind: "box", params: {},
    position: { x: 0, y: 0, z: 0 }, size: { width: 1, height: 1, depth: 1 }, rotation: { x: 0, y: 0, z: 0 },
    status: "final", asset: null, material: null, notes: null, visible: true, locked: false, provenance: "exact",
    ...extra,
  }) as SceneObject;
const live = {
  id: "scene-1", projectId: "p", title: "Orbital Opera", discipline: "stage", revision: 9, settings: {},
  bounds: { width: 24, depth: 18, height: 12 },
  objects: [object("truss", "Truss T1"), object("new-riser", "New riser", { status: "blockout" })],
} as Scene;
const frozen = {
  ...live, revision: 4, bounds: { width: 10, depth: 8, height: 6 },
  objects: [object("truss", "Truss T1"), object("old-pyro", "Old pyro cue", { status: "blockout" }), object("rail", "Rail")],
} as Scene;
const take = { id: "take-7", sceneId: "scene-1", parentTakeId: null, number: 7, name: "Low truss", summary: "", sceneRevision: 4, thumbnailKey: null, thumbnailUrl: null, author: "You", createdAt: "2026-12-14T16:00:00Z", current: false, approved: false };
const planned = { kind: "stage", files: [{ path: "stage/plan.dxf", writer: "dxf-stage", estimatedBytes: 10, fidelity: "exact" }], warnings: [], targets: [], totalBytes: 10 };
const takeSource = { revision: 4, bounds: frozen.bounds, units: "metric" as const, take: { id: "take-7", number: 7, name: "Low truss", revision: 4, available: true } };
const past = (over: Partial<PastPackage> & Pick<PastPackage, "id">): PastPackage => ({
  kind: "stage", options: {}, status: "succeeded", error: null, createdAt: "2026-12-14T16:20:00Z", updatedAt: "2026-12-14T16:21:00Z",
  source: takeSource, files: { total: 4, written: 4, missing: 0, missingPaths: [] }, ...over,
});

type Reply = Response | Promise<Response>;
function setup(over: (url: string, init?: RequestInit) => Reply | undefined = () => undefined, history: PastPackage[] = []) {
  const plans: unknown[] = [], creates: unknown[] = [], urls: string[] = [];
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
    urls.push(url);
    const custom = over(url, init);
    if (custom) return custom;
    if (url.endsWith("/takes")) return Response.json({ takes: [take] });
    if (url.endsWith("/takes/take-7")) return Response.json({ ...take, snapshot: frozen });
    if (url.includes("/export-history")) return Response.json({ packages: history, next: null });
    if (url.endsWith("/exports/plan")) { plans.push(JSON.parse(init!.body as string)); return Response.json(planned); }
    if (url.endsWith("/exports")) { creates.push(JSON.parse(init!.body as string)); return Response.json({ id: "exp-new" }); }
    if (/\/api\/exports\/[^/]+$/.test(url))
      return Response.json({ id: url.split("/").pop(), status: "succeeded", error: null, source: takeSource, files: [{ path: "stage/plan.dxf", writer: "dxf-stage", fidelity: "exact", sizeBytes: 10, status: "succeeded", error: null, url: "/x" }] });
    return new Response("{}", { status: 404 });
  }));
  const client = new QueryClient({ defaultOptions: { queries: { queryFn: getQueryFn({ on401: "throw" }), retry: false, staleTime: Infinity } } });
  const ui = (open: boolean, scene = live) => (
    <QueryClientProvider client={client}><ExportDialog scene={scene} open={open} onOpenChange={() => {}} /></QueryClientProvider>
  );
  return { plans, creates, urls, client, ui };
}
const exportButton = () => screen.getByRole("button", { name: "Export" }) as HTMLButtonElement;
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe("export source (#140, #543)", () => {
  it("exports the chosen take: its own box, count and exclusions, and its id in the request", async () => {
    const s = setup();
    render(s.ui(true));
    await screen.findByRole("option", { name: "Take 7 “Low truss” · revision 4" });
    expect(screen.getByTestId("export-take").textContent).toBe("Live scene · revision 9 · frozen when you export");
    fireEvent.change(screen.getByRole("combobox", { name: "Export from" }), { target: { value: "take-7" } });
    await waitFor(() => expect(screen.getByTestId("export-count").textContent).toContain("3 objects"));
    expect(screen.getByTestId("export-take").textContent).toBe("Take 7 “Low truss” · revision 4 · already frozen; later edits are not in it");
    expect(screen.getByTestId("export-box").textContent).toMatch(/^10\.0 m × 8\.0 m × 6\.0 m/);
    fireEvent.change(screen.getByRole("combobox", { name: "Blockout objects", hidden: true }), { target: { value: "omit" } });
    const exclusion = await screen.findByTestId("export-exclusion");
    expect(exclusion.textContent).toContain("Old pyro cue");
    expect(exclusion.textContent).not.toContain("New riser");
    expect(exportButton().disabled).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Keep excluded" }));
    await waitFor(() => expect(exportButton().disabled).toBe(false));
    // The same frozen take goes to the next destination too.
    fireEvent.click(screen.getByTestId("pack-bim"));
    await waitFor(() => expect(s.plans).toContainEqual({ kind: "bim", options: { blockout: "omit", takeId: "take-7" } }));
    await waitFor(() => expect(exportButton().disabled).toBe(false));
    fireEvent.click(exportButton());
    expect((await screen.findByTestId("export-frozen-source")).textContent).toBe("Source: Take 7 “Low truss”, frozen at revision 4");
    expect(s.creates).toEqual([{ kind: "bim", options: { blockout: "omit", takeId: "take-7" } }]);
    // The delivery box is the exported one, not the live scene's.
    expect(screen.getByTestId("delivery-box").textContent).toContain("Scene box 10.0 m × 8.0 m × 6.0 m");
  });

  it("holds Export until the take's own objects are read, and recovers a failed read", async () => {
    let fail = true;
    const s = setup((url) => (url.endsWith("/takes/take-7") && fail ? Response.json({ error: "Take storage is busy" }, { status: 503 }) : undefined));
    exportTakeNext(s.client, "scene-1", "take-7");
    render(s.ui(true));
    await waitFor(() => expect(screen.getByTestId("export-blocking").textContent).toContain("the saved take could not be read (Take storage is busy)"));
    expect(exportButton().disabled).toBe(true);
    expect(screen.getByTestId("export-count").textContent).toBe("Not counted");
    fail = false;
    fireEvent.click(screen.getByRole("button", { name: "Retry planning" }));
    await waitFor(() => expect(screen.getByTestId("export-blocking").textContent).toContain("None"));
    expect(exportButton().disabled).toBe(false);
  });

  it("starts from the take that asked for it once, then from the live scene", async () => {
    const s = setup();
    const r = render(s.ui(false));
    exportTakeNext(s.client, "scene-1", "take-7");
    r.rerender(s.ui(true));
    expect((await screen.findByTestId("export-take")).textContent).toContain("Take 7");
    expect((screen.getByTestId("export-source") as HTMLSelectElement).value).toBe("take-7");
    r.rerender(s.ui(false));
    r.rerender(s.ui(true));
    expect((await screen.findByTestId("export-take")).textContent).toContain("Live scene");
  });

  it("says when saved takes cannot be listed and still exports the live scene", async () => {
    const s = setup((url) => (url.endsWith("/takes") ? new Response("{}", { status: 503 }) : undefined));
    render(s.ui(true));
    await screen.findByText(/Saved takes could not be listed/);
    await waitFor(() => expect(exportButton().disabled).toBe(false));
  });
});

describe("settings kept after closing (#140)", () => {
  it("keeps the destination, options and exclusion choice, never the package or another scene's settings", async () => {
    const s = setup();
    const r = render(s.ui(true));
    fireEvent.click(screen.getByTestId("pack-engine"));
    fireEvent.change(screen.getByRole("combobox", { name: "Engine", hidden: true }), { target: { value: "unity6" } });
    fireEvent.change(screen.getByRole("combobox", { name: "Blockout objects", hidden: true }), { target: { value: "omit" } });
    fireEvent.click(await screen.findByRole("button", { name: "Keep excluded" }));
    await waitFor(() => expect(exportButton().disabled).toBe(false));
    fireEvent.click(exportButton());
    await screen.findByRole("button", { name: "Download ZIP" });
    r.rerender(s.ui(false));
    r.rerender(s.ui(true));
    expect((await screen.findByTestId("pack-engine")).getAttribute("aria-checked")).toBe("true");
    expect((screen.getByRole("combobox", { name: "Engine", hidden: true }) as HTMLSelectElement).value).toBe("unity6");
    expect(screen.getByTestId("export-exclusion-confirmed")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Download ZIP" })).toBeNull();
    expect(screen.queryByRole("button", { name: /^Show package/ })).toBeNull();
    // The confirmation covers those objects only.
    r.rerender(s.ui(true, { ...live, revision: 10, objects: [...live.objects, object("extra", "Extra box", { status: "blockout" })] }));
    await waitFor(() => expect(screen.queryByTestId("export-exclusion-confirmed")).toBeNull());
    r.rerender(s.ui(true, { ...live, id: "scene-2" }));
    expect((await screen.findByTestId("pack-stage")).getAttribute("aria-checked")).toBe("true");
    expect(screen.queryByTestId("export-exclusion")).toBeNull();
  });
});

describe("earlier packages (#140)", () => {
  const rows = [
    past({ id: "exp-3", kind: "engine", options: { target: "ue5" }, status: "failed", files: { total: 5, written: 2, missing: 0, missingPaths: [] } }),
    past({ id: "exp-2", options: { takeId: "take-7", planScale: 25 }, files: { total: 4, written: 4, missing: 1, missingPaths: ["stage/plan.dxf"] } }),
    past({ id: "exp-1", kind: "bim", source: { ...takeSource, revision: 6, take: null } }),
    past({ id: "exp-0", kind: "previs", options: { takeId: "take-7" } }),
  ];

  it("lists destination, frozen source, state and date, names a file no longer stored, and marks the last valid package", async () => {
    const s = setup(undefined, rows);
    render(s.ui(true));
    const failed = await screen.findByTestId("export-past-exp-3");
    expect(failed.textContent).toContain("Engine · Unreal Engine 5");
    expect(failed.textContent).toContain("✕ Not produced · failed at 2 of 5 files");
    const partial = screen.getByTestId("export-past-exp-2");
    expect(partial.textContent).toContain("Take 7 “Low truss”, frozen at revision 4");
    expect(partial.textContent).toContain("1 file is no longer stored: stage/plan.dxf. The ZIP cannot be downloaded whole.");
    expect(within(partial).queryByText("Last valid")).toBeNull();
    const valid = screen.getByTestId("export-past-exp-1");
    expect(within(valid).getByText("Last valid")).toBeTruthy();
    expect(valid.textContent).toContain("Live scene, frozen at revision 6");
    expect(valid.querySelector("time")!.getAttribute("datetime")).toBe("2026-12-14T16:20:00Z");
    expect(screen.queryByTestId("export-past-exp-0")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Show older packages" }));
    expect(screen.getByTestId("export-past-exp-0")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Show older packages" })).toBeNull();
  });

  it("opens an old package as an earlier one, and exports again through the same checks", async () => {
    const s = setup(undefined, rows);
    render(s.ui(true));
    fireEvent.click(await screen.findByRole("button", { name: "Open package exp-2" }));
    expect((await screen.findByTestId("export-earlier")).textContent).toContain("Earlier Stage package, exported");
    expect(screen.getByTestId("export-status").textContent).toContain("Package exp-2");
    fireEvent.click(screen.getByRole("button", { name: "Export again with these settings" }));
    expect((screen.getByTestId("export-source") as HTMLSelectElement).value).toBe("take-7");
    await waitFor(() => expect(s.plans).toContainEqual({ kind: "stage", options: { planScale: 25, takeId: "take-7" } }));
    expect(s.creates).toEqual([]);
    expect(screen.getByTestId("export-already").textContent).toContain("Already exported from this take: Previs");
  });

  it("does not call an older package it opened the last valid one, nor read the list again for it", async () => {
    const s = setup((url) => (url.endsWith("/api/exports/exp-1") ? Response.json({ id: "exp-1", status: "succeeded", error: null, files: [{ path: "a.ifc", status: "succeeded", bytes: 1, url: "/a" }], source: { ...takeSource, take: null } }) : undefined), rows);
    render(s.ui(true));
    fireEvent.click(await screen.findByRole("button", { name: "Open package exp-1" }));
    await waitFor(() => expect(screen.getByTestId("delivery-produced").getAttribute("data-state")).toBe("produced"));
    expect(s.urls.filter((u) => u.includes("/export-history"))).toHaveLength(1);
    fireEvent.click(screen.getByRole("button", { name: "Export again with these settings" }));
    await waitFor(() => expect(exportButton().disabled).toBe(false));
    expect(screen.queryByRole("button", { name: "Show package exp-1" })).toBeNull();
  });

  it("asks again when the same objects are excluded from another source", async () => {
    const s = setup((url) => (url.endsWith("/takes/take-7") ? Response.json({ ...take, snapshot: { ...frozen, objects: live.objects } }) : undefined));
    render(s.ui(true));
    fireEvent.change(await screen.findByRole("combobox", { name: "Blockout objects", hidden: true }), { target: { value: "omit" } });
    fireEvent.click(await screen.findByRole("button", { name: "Keep excluded" }));
    await waitFor(() => expect(exportButton().disabled).toBe(false));
    await screen.findByRole("option", { name: "Take 7 “Low truss” · revision 4" });
    fireEvent.change(screen.getByRole("combobox", { name: "Export from" }), { target: { value: "take-7" } });
    expect((await screen.findByTestId("export-exclusion")).textContent).toContain("New riser");
    await screen.findByRole("button", { name: "Keep excluded" });
    expect(exportButton().disabled).toBe(true);
  });

  it("says a live package is behind the scene, and never retries an earlier failure blindly", async () => {
    const s = setup((url) => (url.endsWith("/api/exports/exp-1") ? Response.json({ id: "exp-1", status: "failed", error: "Stopped", files: [], source: { ...takeSource, revision: 6, take: null } }) : undefined), rows);
    render(s.ui(true));
    fireEvent.click(await screen.findByRole("button", { name: "Open package exp-1" }));
    expect((await screen.findByTestId("export-earlier")).textContent).toContain("The live scene is now at revision 9");
    await screen.findByText("Stopped");
    expect(screen.queryByRole("button", { name: "Retry export" })).toBeNull();
  });

  it("reads older pages, shows an empty scene, and recovers a failed read", async () => {
    let fail = true;
    const s = setup((url) => {
      if (!url.includes("/export-history")) return undefined;
      if (fail) return Response.json({ error: "History is busy" }, { status: 503 });
      return Response.json(url.endsWith("?before=exp-3") ? { packages: rows.slice(1), next: null } : { packages: rows.slice(0, 1), next: "exp-3" });
    });
    render(s.ui(true));
    await screen.findByText("Earlier packages could not be read: History is busy");
    fail = false;
    fireEvent.click(screen.getByRole("button", { name: "Retry earlier packages" }));
    await screen.findByTestId("export-past-exp-3");
    fireEvent.click(screen.getByRole("button", { name: "Show older packages" }));
    await screen.findByTestId("export-past-exp-0");
    cleanup();
    const empty = setup();
    render(empty.ui(true));
    await screen.findByText("No package has been exported from this scene yet.");
  });

  it("is not read while the sheet is closed, and again once a package settles", async () => {
    const s = setup();
    const r = render(s.ui(false));
    await act(async () => {});
    expect(s.urls).toEqual([]);
    r.rerender(s.ui(true));
    await waitFor(() => expect(exportButton().disabled).toBe(false));
    const before = s.urls.filter((u) => u.includes("/export-history")).length;
    fireEvent.click(exportButton());
    await waitFor(() => expect(s.urls.filter((u) => u.includes("/export-history")).length).toBeGreaterThan(before));
  });

  it("counts a destination as exported only from the same source and only when whole", () => {
    expect(alreadyExported(rows, { takeId: "take-7", revision: 9 })).toEqual(["Previs"]);
    expect(alreadyExported(rows, { takeId: null, revision: 6 })).toEqual(["BIM"]);
    expect(alreadyExported(rows, { takeId: null, revision: 9 })).toEqual([]);
    expect(alreadyExported([past({ id: "e", kind: "engine", options: { target: "ue5" } })], { takeId: "take-7", revision: 9 })[0]).toMatch(/^Engine \(.+\)$/);
  });
});

it("shows receiving help for the chosen pack under Check files (#148, #362)", async () => {
  const s = setup();
  render(s.ui(true));
  const help = within(await screen.findByTestId("receiving-files"));
  const names = () => help.getAllByRole("button", { hidden: true, name: /^How to check/ }).map((b) => b.textContent);
  expect(names()).toEqual(["How to check the DXF file", "How to check the MVR file"]);
  fireEvent.click(screen.getByTestId("pack-bim"));
  expect(names()).toEqual(["How to check the IFC file"]);
  expect(help.getByTestId("receiving-chooser")).toBeTruthy();
});

it("shows an earlier package as produced once it finishes", async () => {
  let done = false;
  const s = setup((url) => {
    if (url.includes("/export-history")) return Response.json({ packages: [past({ id: "exp-r", status: done ? "succeeded" : "running", files: { total: 1, written: done ? 1 : 0, missing: 0, missingPaths: [] } })], next: null });
    if (url.endsWith("/api/exports/exp-r")) return Response.json({ id: "exp-r", status: done ? "succeeded" : "running", error: null, source: takeSource, files: [{ path: "a", writer: "w", fidelity: "exact", sizeBytes: 1, status: done ? "succeeded" : "queued", error: null, url: null }] });
  });
  render(s.ui(true));
  fireEvent.click(await screen.findByRole("button", { name: "Open package exp-r" }));
  await waitFor(() => expect(screen.getByTestId("delivery-produced").getAttribute("data-state")).toBe("pending"));
  done = true;
  await waitFor(() => expect(screen.getByTestId("delivery-produced").getAttribute("data-state")).toBe("produced"), { timeout: 4000 });
  fireEvent.click(screen.getByRole("button", { name: "Back" }));
  await waitFor(() => expect(screen.getByTestId("export-past-exp-r").textContent).toContain("Produced"));
}, 12000);
it("exports again with the map position the package was made with, and says so", async () => {
  const site = { crs: "EPSG:2056", east: 1, north: 2, elevation: 3, rotation: 0, scale: 1 };
  const s = setup(undefined, [past({ id: "exp-b", kind: "bim", options: { takeId: "take-7", ifcSite: site } })]);
  render(s.ui(true));
  fireEvent.click(await screen.findByRole("button", { name: "Open package exp-b" }));
  fireEvent.click(await screen.findByRole("button", { name: "Export again with these settings" }));
  await waitFor(() => expect(exportButton().disabled).toBe(false));
  await waitFor(() => expect(s.plans.some((p: any) => p.kind === "bim")).toBe(true));
  expect((screen.getByLabelText("Map position from the earlier package") as HTMLInputElement).checked).toBe(true);
  fireEvent.click(exportButton());
  await waitFor(() => expect(s.creates).toHaveLength(1));
  expect(s.creates).toEqual([{ kind: "bim", options: { ifcSite: site, takeId: "take-7" } }]);
});
it("does not promise that Back keeps the settings of a cancelled earlier package", async () => {
  const s = setup((url) => url.endsWith("/api/exports/exp-c") ? Response.json({ id: "exp-c", status: "cancelled", error: "x", source: takeSource, files: [] }) : undefined, [past({ id: "exp-c", kind: "bim", status: "cancelled" })]);
  render(s.ui(true));
  fireEvent.click(await screen.findByRole("button", { name: "Open package exp-c" }));
  expect((await screen.findByTestId("export-cancelled")).textContent).not.toContain("Back keeps");
});
it("sends an earlier package with expired files to Export again with these settings", async () => {
  const ready = { id: "exp-d", kind: "bim", status: "succeeded", ready: false, blockers: [], createdAt: "2026-12-14T16:20:00Z", source: { sceneId: "scene-1", sceneTitle: "t", revision: 4, take: takeSource.take }, destination: { pack: "bim", target: null, formats: [], options: {} }, units: { scene: "m", display: "metric" }, counts: { files: 1, exact: 1, visualOnly: 0, ready: 0, expired: 1, failed: 0, cancelled: 0, pending: 0 }, objects: { drawn: 0, exact: 0, proxies: [] }, assumptions: [], files: [{ path: "stage/plan.dxf", writer: "w", fidelity: "exact", units: "m", state: "expired", detail: null, sizeBytes: 1 }] };
  const s = setup((url) => url.endsWith("/readiness") ? Response.json(ready) : url.endsWith("/archive") ? new Response(null) : undefined, [past({ id: "exp-d", kind: "bim", options: { takeId: "take-7" } })]);
  render(s.ui(true));
  fireEvent.click(await screen.findByRole("button", { name: "Open package exp-d" }));
  fireEvent.click(await screen.findByRole("button", { name: "Download ZIP" }));
  expect((await screen.findByTestId("export-zip-error")).textContent).toContain("use Export again with these settings, then Export, to write a new package");
  fireEvent.click(screen.getByRole("button", { name: "Export again with these settings" }));
  await waitFor(() => expect(exportButton().disabled).toBe(false));
  fireEvent.click(exportButton());
  await waitFor(() => expect(s.creates).toHaveLength(1));
  expect(s.creates).toEqual([{ kind: "bim", options: { takeId: "take-7" } }]);
});
it("exports an engine package that named no engine again for the default one", async () => {
  const s = setup(undefined, [past({ id: "exp-e", kind: "engine", options: {} })]);
  render(s.ui(true));
  fireEvent.click(await screen.findByTestId("pack-engine"));
  fireEvent.change(screen.getByRole("combobox", { name: "Engine", hidden: true }), { target: { value: "unity6" } });
  fireEvent.click(await screen.findByRole("button", { name: "Open package exp-e" }));
  fireEvent.click(await screen.findByRole("button", { name: "Export again with these settings" }));
  expect((screen.getByRole("combobox", { name: "Engine", hidden: true }) as HTMLSelectElement).value).toBe("godot4");
});
