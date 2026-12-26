import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, expect, it, vi } from "vitest";
import type { Scene } from "@shared/scene";
import { getQueryFn } from "@/lib/queryClient";
import { registerShortcut } from "@/lib/shortcuts";
import { ExportDialog } from "./ExportDialog";
import { curlFor } from "./types";

const scene = {
  id: "scene-1",
  projectId: "p",
  title: "Orbital Opera",
  discipline: "stage",
  revision: 3,
  settings: {},
  bounds: { width: 24, depth: 18, height: 12 },
  objects: [],
} as Scene;

function setup(fetchImpl: (url: string, init?: RequestInit) => Response) {
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => fetchImpl(url, init)));
  const client = new QueryClient({
    defaultOptions: { queries: { queryFn: getQueryFn({ on401: "throw" }), retry: false } },
  });
  return render(
    <QueryClientProvider client={client}>
      <ExportDialog scene={scene} open onOpenChange={() => {}} />
    </QueryClientProvider>,
  );
}
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it("asks what is being handed off, then shows the planned files with fidelity, warnings and badges", async () => {
  setup((url) =>
    url.endsWith("/exports/plan")
      ? Response.json({
          kind: "bim",
          files: [
            { path: "bim/scene.ifc", writer: "ifc", estimatedBytes: 2048, fidelity: "visual_only" },
            { path: "bim/schedule.csv", writer: "schedule", estimatedBytes: 100, fidelity: "exact" },
          ],
          warnings: ["3 objects are still blockout and will export as grey boxes"],
          targets: [
            { id: "bim-ifc", pack: "bim", label: "IFC4", status: "Built in" },
            { id: "bim-dwg", pack: "bim", label: "DWG", status: "Desktop only", reason: "Proprietary binary." },
          ],
          totalBytes: 2148,
        })
      : new Response("{}", { status: 404 }),
  );
  // Destination first (#140): one-word choices, Stage recommended for a stage scene.
  expect(screen.getByRole("radio", { name: "Stage, recommended" }).getAttribute("aria-checked")).toBe("true");
  for (const name of ["Engine", "Previs", "BIM"]) expect(screen.getByRole("radio", { name })).toBeTruthy();
  fireEvent.click(screen.getByTestId("pack-bim"));
  await waitFor(() => expect(screen.getByText("bim/scene.ifc")).toBeTruthy());
  expect(screen.getByText("visual only")).toBeTruthy();
  expect(screen.getByText("exact")).toBeTruthy();
  expect(screen.getByText("3 objects are still blockout and will export as grey boxes")).toBeTruthy();
  expect(screen.getByText("Desktop only")).toBeTruthy();
  expect(screen.getByText(/Proprietary binary/)).toBeTruthy();
  expect(screen.queryByText(/credits? ·/)).toBeNull();
});

it("builds a curl command for the same create request", () => {
  const curl = curlFor("https://app.test", "scene-1", { kind: "engine", options: { target: "ue5" } });
  expect(curl).toContain("POST 'https://app.test/api/scenes/scene-1/exports'");
  expect(curl).toContain(`-d '{"kind":"engine","options":{"target":"ue5"}}'`);
});


it("starts a new handoff when the scene changes during package creation", async () => {
  let finish!: (response: Response) => void;
  const pending = new Promise<Response>((resolve) => { finish = resolve; });
  const fetcher = vi.fn((url: string) => {
    if (url.endsWith("/exports/plan")) return Promise.resolve(Response.json({ files: [{ path: "stage/scene.glb", fidelity: "exact", estimatedBytes: 1 }], targets: [], warnings: [], totalBytes: 1 }));
    if (url.endsWith("/exports")) return pending;
    return Promise.resolve(Response.json({ status: "succeeded", files: [] }));
  });
  vi.stubGlobal("fetch", fetcher);
  const client = new QueryClient({ defaultOptions: { queries: { queryFn: getQueryFn({ on401: "throw" }), retry: false } } });
  const view = (id: string) => <QueryClientProvider client={client}><ExportDialog scene={{ ...scene, id }} open onOpenChange={() => {}} /></QueryClientProvider>;
  const { rerender } = render(view("scene-1"));
  fireEvent.click(screen.getByTestId("pack-stage"));
  await screen.findByTestId("export-file-tree");
  fireEvent.click(screen.getByRole("button", { name: "Export" }));
  rerender(view("scene-2"));
  await act(async () => { finish(Response.json({ id: "old-package" })); await pending; });
  await waitFor(() => expect(screen.queryByTestId("export-status")).toBeNull());
  expect(screen.getByTestId("pack-stage")).toBeTruthy();
  expect(fetcher.mock.calls.some(([url]) => url.includes("/api/exports/old-package"))).toBe(false);
});


const stagePlan = { files: [{ path: "stage/scene.dxf", fidelity: "exact", estimatedBytes: 1 }], targets: [], warnings: [], totalBytes: 1 };

it("keeps a selectable curl command when clipboard permission is denied", async () => {
  Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: vi.fn(async () => { throw new Error("Denied"); }) } });
  setup(() => Response.json(stagePlan));
  fireEvent.click(screen.getByTestId("pack-stage"));
  await screen.findByTestId("export-file-tree");
  fireEvent.click(screen.getByText("Copy as curl"));
  fireEvent.click(screen.getByRole("button", { name: "Copy" }));
  expect((await screen.findByRole("alert")).textContent).toContain("Clipboard unavailable");
  expect(screen.getByLabelText("Export curl command")).toHaveProperty("value", expect.stringContaining("/api/scenes/scene-1/exports"));
  expect(screen.queryByText("Copied", { exact: true })).toBeNull();
});

it("recovers a failed progress read without creating another package", async () => {
  let reads = 0;
  let creates = 0;
  setup((url) => {
    if (url.endsWith("/exports/plan")) return Response.json(stagePlan);
    if (url.endsWith("/exports")) { creates++; return Response.json({ id: "package-1" }); }
    if (!url.startsWith("/api/exports/")) return new Response("{}", { status: 404 });
    if (reads++ === 0) return Response.json({ error: "Interrupted" }, { status: 503 });
    return Response.json({ id: "package-1", status: "succeeded", files: [], error: null });
  });
  fireEvent.click(screen.getByTestId("pack-stage"));
  await screen.findByTestId("export-file-tree");
  fireEvent.click(screen.getByRole("button", { name: "Export" }));
  fireEvent.click(await screen.findByRole("button", { name: "Retry progress" }));
  await waitFor(() => expect(screen.getByTestId("export-status").textContent).toContain("succeeded"));
  expect(creates).toBe(1);
});

it("retries a failed export with the chosen package and options", async () => {
  const bodies: unknown[] = [];
  setup((url, init) => {
    if (url.endsWith("/exports/plan")) return Response.json(stagePlan);
    if (url.endsWith("/exports")) {
      bodies.push(JSON.parse(init!.body as string));
      return Response.json({ id: `package-${bodies.length}` });
    }
    return Response.json({ status: url.endsWith("package-1") ? "failed" : "succeeded", error: url.endsWith("package-1") ? "Writer interrupted" : null, files: [] });
  });
  fireEvent.click(screen.getByTestId("pack-engine"));
  fireEvent.change(screen.getByRole("combobox", { name: "Engine" }), { target: { value: "ue5" } });
  await screen.findByTestId("export-file-tree");
  fireEvent.click(screen.getByRole("button", { name: "Export" }));
  fireEvent.click(await screen.findByRole("button", { name: "Retry export" }));
  await waitFor(() => expect(screen.getByTestId("export-status").textContent).toContain("succeeded"));
  expect(bodies).toEqual([{ kind: "engine", options: { target: "ue5" } }, { kind: "engine", options: { target: "ue5" } }]);
});

const file = (path: string, status: string, error: string | null = null) => ({ path, writer: "w", fidelity: "exact", sizeBytes: status === "succeeded" ? 10 : null, status, error, url: status === "succeeded" ? `/api/exports/package-1/files/${path}` : null });
/** A readiness report for one package: every file ready unless named in `expired`. */
const readinessOf = (id: string, paths: string[], expired: string[] = []) => ({
  id, kind: "stage", status: "succeeded", ready: expired.length === 0, createdAt: "2026-12-09T00:00:00Z",
  blockers: expired.length ? [`${expired.length} written file is no longer stored (link expired).`] : [],
  source: { sceneId: "scene-1", sceneTitle: "Orbital Opera", revision: 3, take: { id: "take-2", number: 2, name: "Frozen pass", revision: 3, available: true } },
  destination: { pack: "stage", target: null, formats: [], options: {} },
  units: { scene: "metres, Y up", display: "metric" },
  counts: { files: paths.length, exact: paths.length, visualOnly: 0, ready: paths.length - expired.length, expired: expired.length, failed: 0, cancelled: 0, pending: 0 },
  objects: { drawn: 1, exact: 1, proxies: [] },
  assumptions: [],
  files: paths.map((path) => ({ path, writer: "w", fidelity: "exact", units: "metres", state: expired.includes(path) ? "expired" : "ready", detail: null, sizeBytes: 10 })),
});

it("shows how many files are written while a package runs, then the written total", async () => {
  let reads = 0;
  setup((url) => {
    if (url.endsWith("/exports/plan")) return Response.json(stagePlan);
    if (url.endsWith("/exports")) return Response.json({ id: "package-1" });
    if (!url.startsWith("/api/exports/")) return new Response("{}", { status: 404 });
    reads++;
    return reads === 1
      ? Response.json({ id: "package-1", status: "running", error: null, files: [file("stage/a.dxf", "succeeded"), file("stage/b.csv", "running"), file("stage/c.pdf", "queued")] })
      : Response.json({ id: "package-1", status: "succeeded", error: null, files: [file("stage/a.dxf", "succeeded"), file("stage/b.csv", "succeeded"), file("stage/c.pdf", "succeeded")] });
  });
  fireEvent.click(screen.getByTestId("pack-stage"));
  await screen.findByTestId("export-file-tree");
  fireEvent.click(screen.getByRole("button", { name: "Export" }));
  const progress = await screen.findByTestId("export-progress");
  expect(progress.getAttribute("role")).toBe("status");
  expect(progress.textContent).toBe("Writing 1 of 3 files");
  await waitFor(() => expect(screen.getByTestId("export-progress").textContent).toBe("3 of 3 files written"), { timeout: 3000 });
});

it("names the failing file when a package fails", async () => {
  setup((url) => {
    if (url.endsWith("/exports/plan")) return Response.json(stagePlan);
    if (url.endsWith("/exports")) return Response.json({ id: "package-1" });
    return Response.json({ id: "package-1", status: "failed", error: "Package failed", files: [file("stage/a.dxf", "succeeded"), file("stage/b.csv", "failed", "Storage write refused")] });
  });
  fireEvent.click(screen.getByTestId("pack-stage"));
  await screen.findByTestId("export-file-tree");
  fireEvent.click(screen.getByRole("button", { name: "Export" }));
  const alert = await screen.findByRole("alert");
  expect(alert.textContent).toContain("Package failed");
  expect(alert.textContent).toContain("Failed file: stage/b.csv — Storage write refused");
  expect(screen.getByTestId("export-progress").textContent).toBe("1 of 2 files written · package failed");
  expect(screen.getByRole("link", { name: "stage/a.dxf" })).toBeTruthy();
  expect(screen.getByRole("button", { name: "Retry export" })).toBeTruthy();
});

it("opens over Blockout, whose Shift+P/S/C tool keys stay registered, and adds no keys of its own", async () => {
  // The registry throws on a second command for one key; Studio opens Export in Blockout mode.
  const offs = ["platform", "stair", "column"].map((kind, i) =>
    registerShortcut({ id: `blockout-tool-${kind}`, label: kind, key: ["shift+p", "shift+s", "shift+c"][i], run: () => {} }),
  );
  try {
    setup(() => Response.json(stagePlan));
    fireEvent.click(screen.getByTestId("pack-stage"));
    await screen.findByTestId("export-file-tree");
  } finally {
    offs.forEach((off) => off());
  }
});

// ---- #160: per-pack options, Cancel and Download ZIP ----

it("re-plans when an option changes and puts the options in the curl body", async () => {
  const plans: unknown[] = [];
  setup((url, init) => {
    if (url.endsWith("/exports/plan")) {
      plans.push(JSON.parse(init!.body as string));
      return Response.json(stagePlan);
    }
    return new Response("{}", { status: 404 });
  });
  // The recommended Stage destination is planned on open; Engine re-plans.
  await waitFor(() => expect(plans).toEqual([{ kind: "stage", options: {} }]));
  fireEvent.click(screen.getByTestId("pack-engine"));
  await screen.findByTestId("export-file-tree");
  await waitFor(() => expect(plans).toEqual([{ kind: "stage", options: {} }, { kind: "engine", options: { target: "godot4" } }]));
  fireEvent.change(screen.getByLabelText("Blockout objects"), { target: { value: "omit" } });
  await waitFor(() => expect(plans).toHaveLength(3));
  fireEvent.change(screen.getByLabelText("LODs"), { target: { value: "lod0-2" } });
  fireEvent.change(screen.getByLabelText("Texture limit"), { target: { value: "2048" } });
  fireEvent.click(screen.getByLabelText("Collision meshes"));
  const last = { kind: "engine", options: { target: "godot4", blockout: "omit", textureSize: 2048, lods: "lod0-2", collision: false } };
  await waitFor(() => expect(plans.at(-1)).toEqual(last));
  const curl = (screen.getByLabelText("Export curl command") as HTMLTextAreaElement).value;
  expect(curl).toContain(`-d '${JSON.stringify(last)}'`);
  // Back to the default removes the option again.
  fireEvent.change(screen.getByLabelText("Blockout objects"), { target: { value: "" } });
  await waitFor(() => expect((plans.at(-1) as { options: object }).options).not.toHaveProperty("blockout"));
  // Plan scale and paper belong to the drawing packs, not the engine pack.
  expect(screen.queryByLabelText("Paper")).toBeNull();
  expect(screen.queryByLabelText("Rig MVR")).toBeNull();
});

it("shows collision from the plan and the completed package, outside Options", async () => {
  const layout = { path: "engine/scene.glb", fidelity: "exact", estimatedBytes: 1 };
  const collision = { ...layout, path: "engine/collision.glb" };
  setup((url, init) => {
    if (url.endsWith("/exports/plan")) {
      const body = JSON.parse(init!.body as string);
      return Response.json({ ...stagePlan, files: body.kind === "engine"
        ? body.options.collision === false ? [layout] : [layout, collision]
        : stagePlan.files });
    }
    if (url.endsWith("/exports")) return Response.json({ id: "package-1" });
    return Response.json({ id: "package-1", status: "succeeded", error: null, files: [file(layout.path, "succeeded")] });
  });
  expect(screen.queryByTestId("export-collision-plan")).toBeNull();
  fireEvent.click(screen.getByTestId("pack-engine"));
  await waitFor(() => expect(screen.getByTestId("export-collision-plan").textContent).toContain("Collision meshes planned"));
  fireEvent.click(screen.getByLabelText("Collision meshes"));
  expect(screen.getByTestId("export-collision-plan").textContent).toContain("No collision meshes");
  await waitFor(() => expect((screen.getByRole("button", { name: /^Export$/ }) as HTMLButtonElement).disabled).toBe(false));
  fireEvent.click(screen.getByRole("button", { name: /^Export$/ }));
  expect((await screen.findByTestId("export-collision-delivery")).textContent).toContain("No collision meshes");
  expect(screen.getByTestId("delivery-opened").textContent).toContain("Not opened in a named receiver");
});

it("offers a flat Rig MVR on the stage pack and sends it as an option (#144)", async () => {
  const plans: unknown[] = [];
  setup((url, init) => {
    if (url.endsWith("/exports/plan")) {
      plans.push(JSON.parse(init!.body as string));
      return Response.json(stagePlan);
    }
    return new Response("{}", { status: 404 });
  });
  fireEvent.click(screen.getByTestId("pack-stage"));
  await screen.findByTestId("export-file-tree");
  const select = screen.getByLabelText("Rig MVR") as HTMLSelectElement;
  expect(select.value).toBe("");
  expect(Array.from(select.options).map((o) => o.textContent)).toEqual(["Nested groups", "Flat (for BlenderDMX)"]);
  expect(plans).toEqual([{ kind: "stage", options: {} }]);
  fireEvent.change(select, { target: { value: "flat" } });
  await waitFor(() => expect(plans.at(-1)).toEqual({ kind: "stage", options: { mvrHierarchy: "flat" } }));
  expect((screen.getByLabelText("Export curl command") as HTMLTextAreaElement).value).toContain(`"options":{"mvrHierarchy":"flat"}`);
});

it("cancels a running package from step 3 and keeps the pack and its options", async () => {
  let cancelled = false;
  const calls: string[] = [];
  setup((url, init) => {
    calls.push(`${init?.method ?? "GET"} ${url}`);
    if (url.endsWith("/exports/plan")) return Response.json(stagePlan);
    if (url.endsWith("/exports")) return Response.json({ id: "package-1" });
    if (url.endsWith("/cancel")) { cancelled = true; return Response.json({ id: "package-1", status: "cancelled" }); }
    return Response.json(cancelled
      ? { id: "package-1", status: "cancelled", error: "Cancelled by its owner.", files: [file("stage/a.dxf", "succeeded"), { ...file("stage/b.csv", "cancelled"), error: "Cancelled before it was written." }] }
      : { id: "package-1", status: "running", error: null, files: [file("stage/a.dxf", "succeeded"), file("stage/b.csv", "queued")] });
  });
  fireEvent.click(screen.getByTestId("pack-stage"));
  await screen.findByTestId("export-file-tree");
  fireEvent.change(screen.getByLabelText("Paper"), { target: { value: "A3" } });
  await waitFor(() => expect(calls.filter((c) => c.endsWith("/exports/plan"))).toHaveLength(2));
  await waitFor(() => expect((screen.getByRole("button", { name: "Export" }) as HTMLButtonElement).disabled).toBe(false));
  fireEvent.click(screen.getByRole("button", { name: "Export" }));
  const cancel = await screen.findByRole("button", { name: "Cancel export" });
  fireEvent.click(cancel);
  expect((await screen.findByTestId("export-cancelled")).textContent).toContain("Cancelled");
  expect(calls).toContain("POST /api/exports/package-1/cancel");
  expect(screen.getByTestId("export-progress").textContent).toBe("1 of 2 files written · cancelled");
  expect(screen.queryByRole("button", { name: "Cancel export" })).toBeNull();
  expect(screen.queryByTestId("export-zip")).toBeNull();
  // The cancel is announced once, as status, not as an error alert.
  expect(screen.queryByRole("alert")).toBeNull();
  expect(screen.getByTestId("export-status").textContent).not.toContain("Cancelled by its owner.");
  fireEvent.click(screen.getByRole("button", { name: "Back" }));
  await screen.findByTestId("export-file-tree");
  expect((screen.getByLabelText("Paper") as HTMLSelectElement).value).toBe("A3");
  expect((screen.getByLabelText("Export curl command") as HTMLTextAreaElement).value).toContain(`"options":{"paper":"A3"}`);
});

it("offers one Download ZIP for a succeeded package beside the per-file links", async () => {
  const calls: string[] = [];
  setup((url) => {
    calls.push(url);
    if (url.endsWith("/exports/plan")) return Response.json(stagePlan);
    if (url.endsWith("/exports")) return Response.json({ id: "package-1" });
    if (url.endsWith("/archive")) return new Response(new Uint8Array([0x50, 0x4b]), { headers: { "Content-Type": "application/zip" } });
    if (url.endsWith("/readiness")) return Response.json(readinessOf("package-1", ["stage/a.dxf", "stage/b.csv"]));
    return Response.json({ id: "package-1", status: "succeeded", error: null, files: [file("stage/a.dxf", "succeeded"), file("stage/b.csv", "succeeded")] });
  });
  const clicked: string[] = [];
  const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (this: HTMLAnchorElement) {
    clicked.push(this.getAttribute("href")!);
  });
  try {
    fireEvent.click(screen.getByTestId("pack-stage"));
    await screen.findByTestId("export-file-tree");
    fireEvent.click(screen.getByRole("button", { name: "Export" }));
    const zip = await screen.findByRole("button", { name: "Download ZIP" });
    expect(screen.getByRole("link", { name: "stage/a.dxf" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Cancel export" })).toBeNull();
    fireEvent.click(zip);
    await waitFor(() => expect(clicked).toEqual(["/api/exports/package-1/archive"]));
    expect(calls).toContain("/api/exports/package-1/archive");
    expect(screen.queryByRole("alert")).toBeNull();
    // It says the download started, for which package, and claims nothing about it finishing.
    const started = await screen.findByTestId("export-zip-started");
    expect(started.getAttribute("role")).toBe("status");
    expect(started.textContent).toContain("Started the ZIP download of package package-1 (Take 2 “Frozen pass”, scene revision 3)");
    expect(started.textContent).toContain("Your browser shows whether it finishes");
  } finally {
    click.mockRestore();
  }
});

it("shows a refused ZIP with the server's message and retries it", async () => {
  let archiveReads = 0;
  setup((url) => {
    if (url.endsWith("/exports/plan")) return Response.json(stagePlan);
    if (url.endsWith("/exports")) return Response.json({ id: "package-1" });
    if (url.endsWith("/archive")) {
      archiveReads++;
      return Response.json({ error: "The package is too large for one ZIP; download the files one by one." }, { status: 413 });
    }
    return Response.json({ id: "package-1", status: "succeeded", error: null, files: [file("stage/a.dxf", "succeeded")] });
  });
  const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
  try {
    fireEvent.click(screen.getByTestId("pack-stage"));
    await screen.findByTestId("export-file-tree");
    fireEvent.click(screen.getByRole("button", { name: "Export" }));
    fireEvent.click(await screen.findByRole("button", { name: "Download ZIP" }));
    const alert = await screen.findByTestId("export-zip-error");
    expect(alert.getAttribute("role")).toBe("alert");
    expect(alert.textContent).toContain("The package is too large for one ZIP; download the files one by one.");
    expect(click).not.toHaveBeenCalled();
    const retry = screen.getByRole("button", { name: "Retry ZIP" });
    expect((retry as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(retry);
    await waitFor(() => expect(archiveReads).toBe(2));
  } finally {
    click.mockRestore();
  }
});

it('preflights ZIP metadata with HEAD and starts only one native download', async () => {
  const archiveCalls: RequestInit[] = [];
  setup((url, init) => {
    if (url.endsWith('/exports/plan')) return Response.json(stagePlan);
    if (url.endsWith('/exports')) return Response.json({ id: 'package-1' });
    if (url.endsWith('/archive')) { archiveCalls.push(init ?? {}); return new Response(null, { status: 200 }); }
    if (url.endsWith('/readiness')) return Response.json(readinessOf('package-1', ['stage/a.dxf']));
    return Response.json({ id: 'package-1', status: 'succeeded', error: null, files: [file('stage/a.dxf', 'succeeded')] });
  });
  const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
  try {
    fireEvent.click(screen.getByTestId('pack-stage'));
    await screen.findByTestId('export-file-tree');
    fireEvent.click(screen.getByRole('button', { name: 'Export' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Download ZIP' }));
    await waitFor(() => expect(click).toHaveBeenCalledOnce());
    expect(archiveCalls).toEqual([{ method: 'HEAD', credentials: 'include' }]);
  } finally { click.mockRestore(); }
});

it("names expired files instead of starting a ZIP that would be cut short, and does not offer a retry that cannot succeed (#140)", async () => {
  // The archive preflight checks metadata only; readiness knows a stored file has gone.
  const archiveCalls: RequestInit[] = [];
  let readinessReads = 0;
  setup((url, init) => {
    if (url.endsWith("/exports/plan")) return Response.json(stagePlan);
    if (url.endsWith("/exports")) return Response.json({ id: "package-a" });
    if (url.endsWith("/archive")) { archiveCalls.push(init ?? {}); return new Response(null, { status: 200 }); }
    if (url.endsWith("/readiness")) {
      readinessReads++;
      return Response.json({
        id: "package-a", kind: "stage", status: "succeeded", ready: false, createdAt: "2026-12-09T00:00:00Z",
        blockers: ["1 written file is no longer stored (link expired)."],
        source: { sceneId: "scene-1", sceneTitle: "Orbital Opera", revision: 3, take: null },
        destination: { pack: "stage", target: null, formats: [], options: {} },
        units: { scene: "metres, Y up", display: "metric" },
        counts: { files: 2, exact: 1, visualOnly: 1, ready: 1, expired: 1, failed: 0, cancelled: 0, pending: 0 },
        objects: { drawn: 2, exact: 1, proxies: [] },
        assumptions: [],
        files: [
          { path: "stage/a.dxf", writer: "dxf-stage", fidelity: "exact", units: "metres", state: "ready", detail: null, sizeBytes: 10 },
          { path: "stage/b.csv", writer: "csv-stage", fidelity: "visual_only", units: "metres", state: "expired", detail: "Written, but the stored file is no longer available; the download link has expired. Export again.", sizeBytes: 10 },
        ],
      });
    }
    return Response.json({ id: "package-a", status: "succeeded", error: null, files: [file("stage/a.dxf", "succeeded"), file("stage/b.csv", "succeeded")] });
  });
  const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
  try {
    fireEvent.click(screen.getByTestId("pack-stage"));
    await screen.findByTestId("export-file-tree");
    fireEvent.click(screen.getByRole("button", { name: "Export" }));
    await screen.findByTestId("readiness");
    const before = readinessReads;
    fireEvent.click(await screen.findByRole("button", { name: "Download ZIP" }));
    const alert = await screen.findByTestId("export-zip-error");
    expect(alert.getAttribute("role")).toBe("alert");
    expect(alert.textContent).toContain("1 written file is no longer stored (link expired) in package package-a: stage/b.csv");
    expect(alert.textContent).toContain("cannot be downloaded whole");
    // Readiness was read again at the click, not taken from the panel's earlier read.
    expect(readinessReads).toBeGreaterThan(before);
    expect(archiveCalls).toEqual([{ method: "HEAD", credentials: "include" }]);
    expect(click).not.toHaveBeenCalled();
    expect(screen.queryByRole("button", { name: "Retry ZIP" })).toBeNull();
    expect((screen.getByTestId("export-zip") as HTMLButtonElement).disabled).toBe(true);
    // The panel names the same file.
    expect(screen.getByTestId("readiness-counts").textContent).toContain("1 link expired");
  } finally {
    click.mockRestore();
  }
});

it("does not offer a per-file link that readiness found expired, and keeps the other files linked (#140)", async () => {
  setup((url) => {
    if (url.endsWith("/exports/plan")) return Response.json(stagePlan);
    if (url.endsWith("/exports")) return Response.json({ id: "package-1" });
    if (url.endsWith("/readiness")) return Response.json(readinessOf("package-1", ["stage/a.dxf", "stage/b.csv"], ["stage/b.csv"]));
    return Response.json({ id: "package-1", status: "succeeded", error: null, files: [file("stage/a.dxf", "succeeded"), file("stage/b.csv", "succeeded")] });
  });
  fireEvent.click(screen.getByTestId("pack-stage"));
  await screen.findByTestId("export-file-tree");
  fireEvent.click(screen.getByRole("button", { name: "Export" }));
  await screen.findByTestId("readiness");
  // The status list says succeeded for both; readiness knows b's stored file has gone.
  await waitFor(() => expect(screen.queryByRole("link", { name: "stage/b.csv" })).toBeNull());
  expect(screen.getByRole("link", { name: "stage/a.dxf" }).getAttribute("href")).toBe("/api/exports/package-1/files/stage/a.dxf");
  const row = screen.getByText("stage/b.csv", { selector: "li > span" }).closest("li")!;
  expect(row.getAttribute("data-state")).toBe("expired");
  expect(row.textContent).toContain("link expired");
  expect(row.textContent).not.toContain("succeeded");
});

/** Steps the dialog to a succeeded package and returns once its readiness panel shows. */
async function toPackage() {
  fireEvent.click(screen.getByTestId("pack-stage"));
  await screen.findByTestId("export-file-tree");
  fireEvent.click(screen.getByRole("button", { name: "Export" }));
  await screen.findByTestId("readiness");
}

it("does not start an unchecked ZIP when the readiness check fails briefly, keeps A on screen and retries the same package (#140)", async () => {
  const paths = ["stage/a.dxf", "stage/b.csv"];
  let readinessReads = 0;
  const archiveCalls: string[] = [];
  setup((url, init) => {
    if (url.endsWith("/exports/plan")) return Response.json(stagePlan);
    if (url.endsWith("/exports")) return Response.json({ id: "package-a" });
    if (url.endsWith("/archive")) { archiveCalls.push(`${init?.method ?? "GET"} ${url}`); return new Response(null, { status: 200 }); }
    // The panel's read succeeds; the read at the click fails once, then recovers.
    if (url.endsWith("/readiness")) return ++readinessReads === 2 ? Response.json({ error: "Service unavailable" }, { status: 503 }) : Response.json(readinessOf("package-a", paths));
    return Response.json({ id: "package-a", status: "succeeded", error: null, files: paths.map((p) => file(p, "succeeded")) });
  });
  const clicked: string[] = [];
  const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (this: HTMLAnchorElement) {
    clicked.push(this.getAttribute("href")!);
  });
  try {
    await toPackage();
    fireEvent.click(screen.getByRole("button", { name: "Download ZIP" }));
    const alert = await screen.findByTestId("export-zip-error");
    expect(alert.getAttribute("role")).toBe("alert");
    expect(alert.textContent).toContain("Could not confirm that every file of package package-a is still stored (503:");
    expect(alert.textContent).toContain("Nothing was downloaded; Retry ZIP checks again.");
    expect(clicked).toEqual([]);
    expect(screen.queryByTestId("export-zip-started")).toBeNull();
    // The panel keeps the last report, so A stays identified, and says it is not fresh.
    expect(screen.getByTestId("readiness-source").textContent).toBe("Take 2 “Frozen pass”, scene revision 3");
    expect(screen.getByTestId("readiness-stale").textContent).toContain("Could not refresh readiness: 503:");
    expect(screen.queryByTestId("readiness-error")).toBeNull();
    // Retry ZIP checks again and starts the same package's download, once.
    const retry = screen.getByRole("button", { name: "Retry ZIP" });
    expect((retry as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(retry);
    await waitFor(() => expect(clicked).toEqual(["/api/exports/package-a/archive"]));
    expect(archiveCalls).toEqual(["HEAD /api/exports/package-a/archive", "HEAD /api/exports/package-a/archive"]);
    expect((await screen.findByTestId("export-zip-started")).textContent).toContain("package package-a (Take 2 “Frozen pass”, scene revision 3)");
    expect(screen.queryByTestId("export-zip-error")).toBeNull();
    expect(screen.queryByTestId("readiness-stale")).toBeNull();
  } finally {
    click.mockRestore();
  }
});

it("refuses the ZIP when a file expires between the panel's read and the click, and updates the panel (#140)", async () => {
  const paths = ["stage/a.dxf", "stage/b.csv"];
  let readinessReads = 0;
  setup((url) => {
    if (url.endsWith("/exports/plan")) return Response.json(stagePlan);
    if (url.endsWith("/exports")) return Response.json({ id: "package-a" });
    if (url.endsWith("/archive")) return new Response(null, { status: 200 });
    if (url.endsWith("/readiness")) return Response.json(readinessOf("package-a", paths, ++readinessReads === 1 ? [] : ["stage/b.csv"]));
    return Response.json({ id: "package-a", status: "succeeded", error: null, files: paths.map((p) => file(p, "succeeded")) });
  });
  const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
  try {
    await toPackage();
    expect(screen.getByTestId("readiness-counts").textContent).not.toContain("expired");
    fireEvent.click(screen.getByRole("button", { name: "Download ZIP" }));
    expect((await screen.findByTestId("export-zip-error")).textContent).toContain("no longer stored (link expired) in package package-a: stage/b.csv");
    expect(click).not.toHaveBeenCalled();
    expect(screen.queryByTestId("export-zip-started")).toBeNull();
    await waitFor(() => expect(screen.getByTestId("readiness-counts").textContent).toContain("1 link expired"));
    expect(screen.getByTestId("readiness-source").textContent).toBe("Take 2 “Frozen pass”, scene revision 3");
    // The click's fresh report also takes the expired file out of the file list's links (#307).
    expect(screen.queryByRole("link", { name: "stage/b.csv" })).toBeNull();
    expect(screen.getByRole("link", { name: "stage/a.dxf" })).toBeTruthy();
    expect(screen.getByText("stage/b.csv", { selector: "li > span" }).closest("li")!.getAttribute("data-state")).toBe("expired");
    expect((screen.getByTestId("export-zip") as HTMLButtonElement).disabled).toBe(true);
    expect(screen.queryByRole("button", { name: "Retry ZIP" })).toBeNull();
  } finally {
    click.mockRestore();
  }
});

/** A readiness response held open until the test releases it. */
function deferred() {
  let release!: (r: Response) => void;
  const promise = new Promise<Response>((resolve) => { release = resolve; });
  return { promise, release };
}
/** Package A's and B's server, with A's readiness held at the ZIP click until released. */
function abServer(held: ReturnType<typeof deferred>, opts: { expiredAtClick?: boolean } = {}) {
  const paths = ["stage/a.dxf", "stage/b.csv"];
  const created: string[] = [];
  const archive: string[] = [];
  const reads: Record<string, number> = {};
  const fetcher = vi.fn(async (url: string, init?: RequestInit) => {
    if (url.endsWith("/exports/plan")) return Response.json(stagePlan);
    if (url.endsWith("/exports")) { const id = created.length ? "package-b" : "package-a"; created.push(id); return Response.json({ id }); }
    const id = /package-[ab]/.exec(url)?.[0] ?? "";
    if (url.endsWith("/archive")) { archive.push(`${init?.method ?? "GET"} ${url}`); return new Response(null, { status: 200 }); }
    if (url.endsWith("/readiness")) {
      reads[id] = (reads[id] ?? 0) + 1;
      if (id === "package-a" && reads[id] === 2) return held.promise;
      return Response.json(readinessOf(id, paths, opts.expiredAtClick && id === "package-a" && reads[id] > 1 ? ["stage/b.csv"] : []));
    }
    return Response.json({ id, status: "succeeded", error: null, files: paths.map((p) => file(p, "succeeded")) });
  });
  vi.stubGlobal("fetch", fetcher);
  return { created, archive, reads, ready: (id: string) => Response.json(readinessOf(id, paths)) };
}
function renderDialog(open = true) {
  const client = new QueryClient({ defaultOptions: { queries: { queryFn: getQueryFn({ on401: "throw" }), retry: false } } });
  const ui = (o: boolean) => (
    <QueryClientProvider client={client}>
      <ExportDialog scene={scene} open={o} onOpenChange={() => {}} />
    </QueryClientProvider>
  );
  const r = render(ui(open));
  return { rerender: (o: boolean) => r.rerender(ui(o)) };
}
const anchors = () => {
  const clicked: string[] = [];
  const spy = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (this: HTMLAnchorElement) {
    clicked.push(this.getAttribute("href")!);
  });
  return { clicked, restore: () => spy.mockRestore() };
};
const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 20)); });

it("a double activation while readiness is pending starts one check and one download (#140)", async () => {
  const held = deferred();
  const server = abServer(held);
  const a = anchors();
  try {
    renderDialog();
    await toPackage();
    const button = screen.getByTestId("export-zip") as HTMLButtonElement;
    fireEvent.click(button);
    fireEvent.click(button);
    await waitFor(() => expect(server.reads["package-a"]).toBe(2));
    expect(button.disabled).toBe(true);
    expect(button.textContent).toBe("Preparing ZIP…");
    fireEvent.click(button);
    held.release(server.ready("package-a"));
    await waitFor(() => expect(a.clicked).toEqual(["/api/exports/package-a/archive"]));
    await settle();
    expect(server.archive).toEqual(["HEAD /api/exports/package-a/archive"]);
    expect(server.reads["package-a"]).toBe(2);
    expect(a.clicked).toHaveLength(1);
  } finally {
    a.restore();
  }
});

it("Back and Export to package B while A's check is pending: A's download never starts and B shows no A status (#140)", async () => {
  const held = deferred();
  const server = abServer(held);
  const a = anchors();
  try {
    renderDialog();
    await toPackage();
    fireEvent.click(screen.getByTestId("export-zip"));
    await waitFor(() => expect(server.reads["package-a"]).toBe(2));
    // The user moves on to a new package before A's check answers.
    fireEvent.click(screen.getByRole("button", { name: "Back" }));
    fireEvent.click(await screen.findByRole("button", { name: "Export" }));
    await waitFor(() => expect(screen.getByTestId("export-status").textContent).toContain("Package package-b"));
    held.release(server.ready("package-a"));
    await settle();
    expect(a.clicked).toEqual([]);
    expect(screen.queryByTestId("export-zip-started")).toBeNull();
    expect(screen.queryByTestId("export-zip-error")).toBeNull();
    // B's own button is idle and downloads B.
    const button = await screen.findByRole("button", { name: "Download ZIP" });
    fireEvent.click(button);
    await waitFor(() => expect(a.clicked).toEqual(["/api/exports/package-b/archive"]));
    expect((await screen.findByTestId("export-zip-started")).textContent).toContain("package package-b");
  } finally {
    a.restore();
  }
});

it("closing the dialog while A's check is pending starts nothing later, and reopening starts clean (#140)", async () => {
  const held = deferred();
  const server = abServer(held);
  const a = anchors();
  try {
    const d = renderDialog();
    await toPackage();
    fireEvent.click(screen.getByTestId("export-zip"));
    await waitFor(() => expect(server.reads["package-a"]).toBe(2));
    d.rerender(false);
    held.release(server.ready("package-a"));
    await settle();
    expect(a.clicked).toEqual([]);
    d.rerender(true);
    await screen.findByTestId("pack-stage");
    expect(screen.queryByTestId("export-zip-started")).toBeNull();
    expect(screen.queryByTestId("export-zip-error")).toBeNull();
    expect(server.archive).toEqual(["HEAD /api/exports/package-a/archive"]);
  } finally {
    a.restore();
  }
});
