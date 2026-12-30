import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, expect, it, vi } from "vitest";
import { getQueryFn } from "@/lib/queryClient";
import type { JobChild, JobTree, NeedsYou } from "@shared/schema";
import RenderQueue from "./render-queue";
import { NeedsYouStrip } from "./dashboard";
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function withClient(ui: React.ReactNode) {
  const client = new QueryClient({ defaultOptions: { queries: { queryFn: getQueryFn({ on401: "throw" }), retry: false, staleTime: Infinity } } });
  const view = render(<QueryClientProvider client={client}>{ui}</QueryClientProvider>);
  // The tree and the table are under All job details.
  fireEvent.click(screen.getByRole("button", { name: "All job details" }));
  return view;
}
function serve(routes: Record<string, unknown>) {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) => {
      const key = Object.keys(routes).find((k) => url.startsWith(k));
      return key ? new Response(JSON.stringify(routes[key]), { status: 200 }) : new Response("not found", { status: 404 });
    }),
  );
}
const job = (over: Partial<JobChild>): JobChild => ({
  id: "job-00000",
  kind: "object",
  objectId: "o",
  objectName: "Object",
  provider: "meshy",
  quality: "draft",
  status: "queued",
  progress: null,
  durationMs: null,
  cost: 2,
  charge: { state: "none", credits: null, reason: null },
  retryCost: 2,
  superseded: false,
  supersededBy: null,
  error: null,
  createdAt: "2026-12-04T12:00:00Z",
  triangleCount: null,
  ...over,
});
const tree = (jobs: JobChild[]): JobTree => ({
  available: true,
  active: jobs.some((j) => j.status === "running" || j.status === "queued"),
  nextCursor: null,
  scenes: [{ sceneId: "s1", title: "Lobby", summary: { objectsDone: 1, objectsTotal: 3, credits: 6, elapsedMs: 60000, progress: 0.4 }, jobs }],
});

it("shows the empty state when there are no jobs", async () => {
  serve({ "/api/jobs/tree": { available: true, active: false, nextCursor: null, scenes: [] } });
  withClient(<RenderQueue />);
  expect(await screen.findByText(/No jobs yet/)).toBeTruthy();
});

it("shows working, done and failed jobs, with triangles or 'not yet measured'", async () => {
  serve({
    "/api/jobs/tree": tree([
      job({ id: "run-0001", objectName: "Chair", status: "running", progress: 0.4 }),
      job({ id: "done-001", objectName: "Table", status: "succeeded", triangleCount: 12000 }),
      job({ id: "done-002", objectName: "Lamp", status: "succeeded" }),
      job({ id: "fail-001", objectName: "Sofa", status: "failed", error: "Provider rejected the prompt" }),
    ]),
  });
  withClient(<RenderQueue />);
  // A scene with a failure opens by default.
  expect(await screen.findByText("Provider rejected the prompt")).toBeTruthy();
  const row = (name: string) => screen.getByText(name).closest("tr")!;
  expect(within(row("Chair")).getByText(/running/i)).toBeTruthy();
  expect(within(row("Table")).getByText("12,000")).toBeTruthy();
  expect(within(row("Lamp")).getByText("not yet measured")).toBeTruthy();
  expect(within(row("Sofa")).getByRole("button", { name: "Retry" })).toBeTruthy();
  expect(screen.getByRole("button", { name: "Retry all failed" })).toBeTruthy();
});

it("the flat table has id, scene, mode, status and created columns", async () => {
  serve({
    "/api/jobs/tree": tree([]),
    "/api/generate/jobs": [{ id: "flat-0001", sceneId: "s1", sceneTitle: "Lobby", mode: "Dress", status: "failed", createdAt: "2026-12-04T12:00:00Z" }],
  });
  withClient(<RenderQueue />);
  screen.getByRole("button", { name: "Flat table" }).click();
  await waitFor(() => expect(screen.getByText("flat-000")).toBeTruthy());
  expect(screen.getAllByRole("columnheader").map((h) => h.textContent)).toEqual(["ID", "Scene", "Mode", "Status", "Created"]);
  expect(screen.getByRole("link", { name: "Lobby" }).getAttribute("href")).toBe("/studio/s1");
});

it("needs-you entries link to the scene, or to the failed queue when several scenes fail", () => {
  const data: NeedsYou = {
    reviews: { count: 1, scenes: [{ sceneId: "s1", title: "Lobby", count: 1 }] },
    comments: null,
    failedJobs: { count: 3, scenes: [{ sceneId: "s1", title: "Lobby", count: 2 }, { sceneId: "s2", title: "Atrium", count: 1 }] },
  };
  render(<NeedsYouStrip data={data} error={null} />);
  expect(within(screen.getByTestId("needs-review")).getByRole("link", { name: "1" }).getAttribute("href")).toBe("/studio/s1");
  expect(within(screen.getByTestId("needs-comments")).getByText("Not available yet")).toBeTruthy();
  const failed = screen.getByTestId("needs-jobs");
  expect(within(failed).getByRole("link", { name: "3" }).getAttribute("href")).toBe("/queue?status=failed");
  expect(within(failed).getByRole("link", { name: "Atrium · 1" }).getAttribute("href")).toBe("/studio/s2");
});
