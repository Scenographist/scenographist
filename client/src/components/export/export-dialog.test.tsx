import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, expect, it, vi } from "vitest";
import type { Scene } from "@shared/scene";
import { getQueryFn } from "@/lib/queryClient";
import { handleShortcut } from "@/lib/shortcuts";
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
  expect(screen.getByText("Previs pack")).toBeTruthy();
  expect(screen.getByText("Engine pack")).toBeTruthy();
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
  fireEvent.change(screen.getByLabelText("Engine", { exact: true }), { target: { value: "ue5" } });
  await screen.findByTestId("export-file-tree");
  fireEvent.click(screen.getByRole("button", { name: "Export" }));
  fireEvent.click(await screen.findByRole("button", { name: "Retry export" }));
  await waitFor(() => expect(screen.getByTestId("export-status").textContent).toContain("succeeded"));
  expect(bodies).toEqual([{ kind: "engine", options: { target: "ue5" } }, { kind: "engine", options: { target: "ue5" } }]);
});

const file = (path: string, status: string, error: string | null = null) => ({ path, writer: "w", fidelity: "exact", sizeBytes: status === "succeeded" ? 10 : null, status, error, url: status === "succeeded" ? `/api/exports/package-1/files/${path}` : null });

it("shows how many files are written while a package runs, then the written total", async () => {
  let reads = 0;
  setup((url) => {
    if (url.endsWith("/exports/plan")) return Response.json(stagePlan);
    if (url.endsWith("/exports")) return Response.json({ id: "package-1" });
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

it("chooses a package with Shift+letter and copies the curl with Shift+C, but not while typing", async () => {
  const writeText = vi.fn(async () => {});
  Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
  window.addEventListener("keydown", handleShortcut);
  try {
    setup(() => Response.json(stagePlan));
    expect(screen.getByTestId("pack-stage").getAttribute("aria-keyshortcuts")).toBe("Shift+S");
    fireEvent.keyDown(document.body, { key: "S", shiftKey: true });
    await screen.findByTestId("export-file-tree");
    fireEvent.keyDown(screen.getByLabelText("Export curl command"), { key: "C", shiftKey: true });
    expect(writeText).not.toHaveBeenCalled();
    fireEvent.keyDown(document.body, { key: "C", shiftKey: true });
    await waitFor(() => expect(writeText).toHaveBeenCalledWith(expect.stringContaining(`-d '{"kind":"stage","options":{}}'`)));
    expect(screen.getByText("Copy as curl").closest("details")?.open).toBe(true);
    expect(await screen.findByText("Copied")).toBeTruthy();
  } finally {
    window.removeEventListener("keydown", handleShortcut);
  }
});
