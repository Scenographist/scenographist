import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, expect, it, vi } from "vitest";
import { getQueryFn } from "@/lib/queryClient";
import { PackageReadinessPanel } from "./package-readiness";
import type { PackageReadiness } from "./types";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});
function show(response: () => Response) {
  const fetch = vi.fn(async (_url: string) => response());
  vi.stubGlobal("fetch", fetch);
  const client = new QueryClient({ defaultOptions: { queries: { queryFn: getQueryFn({ on401: "throw" }), retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <PackageReadinessPanel packageId="exp-1" />
    </QueryClientProvider>,
  );
  return fetch;
}
// The #140 fixture: a dimensioned plinth, a rotated fixture and a generated chair.
const ready: PackageReadiness = {
  id: "exp-1", kind: "stage", status: "succeeded", ready: true, blockers: [], createdAt: "2026-12-09T10:00:00Z",
  source: { sceneId: "s", sceneTitle: "Fixture", revision: 5, take: { id: "take-1", number: 2, name: "Fixture take", revision: 5, available: true } },
  destination: { pack: "stage", target: null, formats: ["MVR with GDTF fixtures"], options: { planScale: 50 } },
  units: { scene: "metres, Y up", display: "metric" },
  counts: { files: 2, exact: 1, visualOnly: 1, ready: 2, expired: 0, failed: 0, cancelled: 0, pending: 0 },
  objects: { drawn: 3, exact: 2, proxies: [{ id: "chair", name: "Chair", reason: "generated mesh: visual proxy, never exact" }] },
  assumptions: ["1 generated object is written as nominal bounding boxes marked visual only; no generated mesh is written"],
  files: [
    { path: "stage/layout.dxf", writer: "dxf-stage", fidelity: "exact", units: "metres, Z up", state: "ready", detail: null, sizeBytes: 10 },
    { path: "stage/rig.mvr", writer: "stage-mvr", fidelity: "visual_only", units: "millimetres, Z up", state: "ready", detail: null, sizeBytes: 10 },
  ],
};

it("reads the package's source take, destination, units, counts, proxies and assumptions", async () => {
  const fetch = show(() => Response.json(ready));
  expect((await screen.findByRole("status")).textContent).toBe("Ready to hand off");
  expect(fetch.mock.calls[0][0]).toBe("/api/exports/exp-1/readiness");
  expect(screen.getByTestId("readiness-source").textContent).toBe("Take 2 “Fixture take”, scene revision 5");
  expect(screen.getByText("Stage pack · planScale: 50")).toBeTruthy();
  expect(screen.getByTestId("readiness-counts").textContent).toBe("2 files · 1 exact · 1 visual only");
  expect(within(screen.getByTestId("readiness-proxies")).getByText(/Chair — generated mesh: visual proxy, never exact/)).toBeTruthy();
  expect(screen.getByTestId("readiness-assumptions").textContent).toContain("nominal bounding boxes");
  const mvr = screen.getByText("stage/rig.mvr").closest("tr")!;
  expect(within(mvr).getByText("millimetres, Z up")).toBeTruthy();
  expect(within(mvr).getByText("visual only")).toBeTruthy();
});

it("names failed and expired files and why the package is not ready", async () => {
  show(() =>
    Response.json({
      ...ready, ready: false, source: { ...ready.source, take: { id: "take-1", number: null, name: null, revision: 5, available: false } },
      blockers: ["1 written file is no longer stored (link expired)."],
      counts: { ...ready.counts, ready: 0, expired: 1, failed: 1 },
      files: [
        { ...ready.files[0], state: "failed", detail: "Could not write stage/layout.dxf: boom" },
        { ...ready.files[1], state: "expired", detail: "Written, but the stored file is no longer available; the download link has expired. Export again." },
      ],
    }),
  );
  expect((await screen.findByRole("status")).textContent).toBe("Not ready to hand off");
  expect(screen.getByTestId("readiness-blockers").textContent).toContain("link expired");
  expect(screen.getByTestId("readiness-source").textContent).toBe("Deleted take, frozen at scene revision 5");
  expect(screen.getByTestId("readiness-counts").textContent).toBe("2 files · 1 exact · 1 visual only · 1 failed · 1 link expired");
  expect(within(screen.getByRole("table")).getByText("stage/rig.mvr").closest("tr")!.getAttribute("data-state")).toBe("expired");
  expect(screen.getByTestId("readiness-details").textContent).toContain("download link has expired");
  expect(screen.getByTestId("readiness-details").textContent).toContain("boom");
});

it("shows a failed readiness read and retries it", async () => {
  let ok = false;
  show(() => (ok ? Response.json(ready) : new Response(JSON.stringify({ error: "Down" }), { status: 503 })));
  expect((await screen.findByTestId("readiness-error")).textContent).toContain("Could not check readiness");
  ok = true;
  fireEvent.click(screen.getByText("Retry"));
  await waitFor(() => expect(screen.getByRole("status").textContent).toBe("Ready to hand off"));
});
