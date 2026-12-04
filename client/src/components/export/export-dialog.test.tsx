import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, expect, it, vi } from "vitest";
import type { Scene } from "@shared/scene";
import { getQueryFn } from "@/lib/queryClient";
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
