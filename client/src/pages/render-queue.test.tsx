import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getQueryFn } from "@/lib/queryClient";
import { CommandPalette } from "@/components/command-palette";
import type { JobChild, JobDetail, JobSceneGroup, JobTree } from "@shared/schema";
import { Toaster } from "@/components/ui/toaster";
import RenderQueue from "./render-queue";

// cmdk measures its list; jsdom has neither API.
globalThis.ResizeObserver ??= class {
  observe() {}
  unobserve() {}
  disconnect() {}
} as unknown as typeof ResizeObserver;
Element.prototype.scrollIntoView ??= () => {};

beforeEach(() => {
  // Run focus moves at once so keyboard tests stay synchronous.
  vi.stubGlobal("requestAnimationFrame", (fn: FrameRequestCallback) => {
    fn(0);
    return 0;
  });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  window.history.replaceState({}, "", "/");
});

type Route = unknown | ((init?: RequestInit) => Response | unknown);
let calls: { url: string; method: string; body?: unknown }[] = [];
/** Longest matching prefix wins, so filtered tree URLs can differ from the unfiltered one. */
function serve(routes: Record<string, Route>) {
  calls = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      calls.push({ url, method: init?.method ?? "GET", ...(init?.body ? { body: JSON.parse(String(init.body)) } : {}) });
      const key = Object.keys(routes)
        .filter((k) => url === k || url.startsWith(k))
        .sort((a, b) => b.length - a.length)[0];
      if (!key) return new Response("not found", { status: 404 });
      const route = routes[key];
      const body = typeof route === "function" ? (route as (i?: RequestInit) => unknown)(init) : route;
      return body instanceof Response ? body : new Response(JSON.stringify(body), { status: 200 });
    }),
  );
}
function withClient(ui: React.ReactNode) {
  const client = new QueryClient({ defaultOptions: { queries: { queryFn: getQueryFn({ on401: "throw" }), retry: false, staleTime: Infinity } } });
  const view = render(
    <QueryClientProvider client={client}>
      <CommandPalette />
      {ui}
    </QueryClientProvider>,
  );
  openDetails();
  return view;
}
/** The tree, the table and their keys are under All job details, already open when the address has a status. */
function openDetails() {
  const details = screen.getByRole("button", { name: "All job details" });
  if (details.getAttribute("aria-expanded") === "false") fireEvent.click(details);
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
const group = (sceneId: string, title: string, jobs: JobChild[]): JobSceneGroup => ({
  sceneId,
  title,
  summary: { objectsDone: 0, objectsTotal: jobs.length, credits: 4, elapsedMs: 1000, progress: 0.5 },
  jobs,
});
const tree = (scenes: JobSceneGroup[], over: Partial<JobTree> = {}): JobTree => ({
  available: true,
  active: false,
  nextCursor: null,
  scenes,
  ...over,
});
const press = (key: string, opts: KeyboardEventInit = {}) => act(() => void fireEvent.keyDown(window, { key, ...opts }));
const detail = (over: Partial<JobDetail> = {}): JobDetail => ({
  id: "fail-0001",
  charge: { state: "none", credits: null, reason: null },
  request: { prompt: "a sofa", quality: "draft" },
  timeline: [{ label: "Queued", at: "2026-12-04T12:00:00Z" }, { label: "Failed", at: "2026-12-04T12:01:00Z", detail: "rejected" }],
  outputs: [],
  triangles: null,
  boundingBox: null,
  ...over,
});
const flatRows = [
  { id: "flatfai1-x", sceneId: "s1", sceneTitle: "Lobby", mode: "Dress", status: "failed", error: "Provider timed out", createdAt: "2026-12-04T12:00:00Z" },
  { id: "flatdon1-x", sceneId: "s1", sceneTitle: "Lobby", mode: "Dress", status: "succeeded", error: null, createdAt: "2026-12-04T12:00:00Z" },
  { id: "flatfai2-x", sceneId: "s2", sceneTitle: "Atrium", mode: "Parts", status: "failed", error: null, createdAt: "2026-12-04T12:00:00Z" },
];

it("filters the flat table by status from the URL, shows failure reasons and keeps the filter bar", async () => {
  window.history.replaceState({}, "", "/queue?status=failed");
  serve({ "/api/jobs/tree": tree([]), "/api/generate/jobs": flatRows });
  withClient(<RenderQueue />);
  fireEvent.click(screen.getByRole("button", { name: "Flat table" }));
  await screen.findByText("flatfai1");
  expect(screen.getAllByRole("row")).toHaveLength(3); // header + two failed rows
  expect(screen.queryByText("flatdon1")).toBeNull();
  expect(screen.getByText("Provider timed out")).toBeTruthy();
  expect(screen.getByText("The provider gave no reason.")).toBeTruthy();
  expect((screen.getByLabelText("Filter by status") as HTMLSelectElement).value).toBe("failed");
  expect((screen.getByLabelText("Filter by provider") as HTMLSelectElement).disabled).toBe(true);
  expect((screen.getByLabelText("Filter by kind") as HTMLSelectElement).disabled).toBe(true);
  expect(screen.getByTestId("count-line").textContent).toBe("2 of 3 jobs");
  // Scene filtering also applies in flat.
  fireEvent.change(screen.getByLabelText("Filter by scene"), { target: { value: "s2" } });
  expect(screen.getByTestId("count-line").textContent).toBe("1 of 3 jobs");
});

it("clears all filters with the button and hides it when nothing is set", async () => {
  window.history.replaceState({}, "", "/queue?status=failed");
  serve({ "/api/jobs/tree": tree([]), "/api/generate/jobs": flatRows });
  withClient(<RenderQueue />);
  fireEvent.click(screen.getByRole("button", { name: "Flat table" }));
  await screen.findByText("flatfai1");
  fireEvent.change(screen.getByLabelText("Filter by scene"), { target: { value: "s1" } });
  fireEvent.click(screen.getByRole("button", { name: /Clear filters/ }));
  for (const f of ["scene", "status", "provider", "kind"]) expect((screen.getByLabelText(`Filter by ${f}`) as HTMLSelectElement).value).toBe("");
  expect(screen.queryByRole("button", { name: /Clear filters/ })).toBeNull();
  expect(screen.getByTestId("count-line").textContent).toBe("3 of 3 jobs");
});

it("says no jobs match the filters, not 'No jobs yet', and X clears them", async () => {
  window.history.replaceState({}, "", "/queue?status=running");
  serve({
    "/api/jobs/tree?status=running": tree([]),
    "/api/jobs/tree": tree([group("s1", "Lobby", [job({ id: "done-0001", status: "succeeded" })])]),
  });
  withClient(<RenderQueue />);
  expect(await screen.findByText("No jobs match these filters.")).toBeTruthy();
  expect(screen.queryByText(/No jobs yet/)).toBeNull();
  await waitFor(() => expect(screen.getByTestId("count-line").textContent).toBe("0 of 1 jobs"));
  expect(within(screen.getByTestId("filtered-empty")).getByRole("button", { name: "Clear filters" })).toBeTruthy();
  press("x");
  expect((screen.getByLabelText("Filter by status") as HTMLSelectElement).value).toBe("");
  expect(await screen.findByRole("button", { name: "Toggle Lobby" })).toBeTruthy();
});

it("links the empty queue to the dashboard", async () => {
  serve({ "/api/jobs/tree": tree([]) });
  withClient(<RenderQueue />);
  expect(await screen.findByText(/No jobs yet/)).toBeTruthy();
  expect(screen.getByRole("link", { name: "Go to the dashboard" }).getAttribute("href")).toBe("/dashboard");
});

it("shows a visible loading line with filters kept", async () => {
  window.history.replaceState({}, "", "/queue?status=failed");
  serve({ "/api/jobs/tree": () => new Promise(() => {}) });
  withClient(<RenderQueue />);
  expect(screen.getByRole("status", { name: "Loading jobs" })).toBeTruthy();
  expect(screen.getByText("Loading queue · filters kept")).toBeTruthy();
  expect((screen.getByLabelText("Filter by status") as HTMLSelectElement).value).toBe("failed");
});

it("shows a load error with Retry in both views, and R reloads", async () => {
  serve({ "/api/jobs/tree": new Response("boom", { status: 500 }), "/api/generate/jobs": () => new Response("down", { status: 503 }) });
  withClient(<RenderQueue />);
  expect((await screen.findByRole("alert")).textContent).toMatch(/could not be loaded: 500/);
  press("t");
  const alert = await screen.findByRole("alert");
  await waitFor(() => expect(alert.textContent).toMatch(/503: down/));
  const before = calls.filter((c) => c.url === "/api/generate/jobs").length;
  fireEvent.click(within(screen.getByRole("alert")).getByRole("button", { name: /Retry/ }));
  await waitFor(() => expect(calls.filter((c) => c.url === "/api/generate/jobs").length).toBe(before + 1));
  press("r");
  await waitFor(() => expect(calls.filter((c) => c.url === "/api/generate/jobs").length).toBe(before + 2));
});

it("T toggles tree and flat, but not while typing in a select", async () => {
  serve({ "/api/jobs/tree": tree([]), "/api/generate/jobs": flatRows });
  withClient(<RenderQueue />);
  await screen.findByText(/No jobs yet/);
  fireEvent.keyDown(screen.getByLabelText("Filter by status"), { key: "t" });
  expect(screen.getByRole("button", { name: "Tree" }).getAttribute("aria-pressed")).toBe("true");
  press("t");
  expect(screen.getByRole("button", { name: "Flat table" }).getAttribute("aria-pressed")).toBe("true");
  expect(await screen.findByText("flatfai1")).toBeTruthy();
});

it("lists the queue shortcuts in the ? overlay only while the queue is mounted", async () => {
  serve({ "/api/jobs/tree": tree([]) });
  const view = withClient(<RenderQueue />);
  await screen.findByText(/No jobs yet/);
  press("?");
  for (const label of ["Queue: tree / flat", "Queue: clear filters", "Queue: retry all eligible", "Queue: job request JSON", "Queue: job logs", "Queue: job outputs"])
    expect(screen.getByText(label)).toBeTruthy();
  press("Escape");
  view.unmount();
  render(<CommandPalette />);
  press("?");
  expect(screen.queryByText("Queue: tree / flat")).toBeNull();
});

it("folds superseded jobs behind one toggle that still opens their detail", async () => {
  serve({
    "/api/jobs/tree": tree([
      group("s1", "Lobby", [
        job({ id: "new-00001", status: "running" }),
        job({ id: "old-00001", objectName: "Chair", status: "failed", superseded: true, supersededBy: "new-00001" }),
        job({ id: "old-00002", objectName: "Desk", status: "failed", superseded: true, supersededBy: "new-00001" }),
      ]),
    ]),
    "/api/generate/jobs/old-00001/detail": detail({ id: "old-00001" }),
  });
  withClient(<RenderQueue />);
  fireEvent.click(await screen.findByRole("button", { name: "Toggle Lobby" }));
  const toggle = await screen.findByRole("button", { name: /2 superseded jobs · replaced by a newer job/ });
  expect(toggle.getAttribute("aria-expanded")).toBe("false");
  expect(screen.queryAllByTestId("superseded-row")).toHaveLength(0);
  fireEvent.click(toggle);
  expect(toggle.getAttribute("aria-expanded")).toBe("true");
  expect(screen.getAllByTestId("superseded-row")).toHaveLength(2);
  fireEvent.click(screen.getAllByTestId("superseded-row")[0]);
  const panel = await screen.findByRole("dialog");
  expect(within(panel).getByText(/Job old-0000/)).toBeTruthy();
  expect(within(panel).getByText("Already replaced by a newer job.")).toBeTruthy();
  expect(within(panel).queryByRole("button", { name: /^Retry/ })).toBeNull();
});

it("retries all eligible jobs across scenes after one confirmation with the summed cost", async () => {
  serve({
    "/api/jobs/tree": tree([
      group("s1", "Lobby", [job({ id: "fail-0001", status: "failed", retryCost: 2 }), job({ id: "old-0001", status: "failed", superseded: true, supersededBy: "x" })]),
      group("s2", "Atrium", [job({ id: "fail-0002", status: "failed", retryCost: 3 })]),
      group("s3", "Foyer", [job({ id: "done-0003", status: "succeeded" })]),
    ]),
    "/api/scenes/s1/jobs/retry-failed": { retried: ["fail-0001"], jobs: ["n1"], skipped: [] },
    "/api/scenes/s2/jobs/retry-failed": { retried: [], jobs: [], skipped: [{ id: "fail-0002", reason: "Already retried" }] },
  });
  withClient(<RenderQueue />);
  const button = await screen.findByRole("button", { name: /Retry all eligible · 2/ });
  expect((button as HTMLButtonElement).disabled).toBe(false);
  press("R", { shiftKey: true });
  const dialog = await screen.findByRole("alertdialog");
  expect(within(dialog).getByText("Retry all eligible · 2 jobs in 2 scenes")).toBeTruthy();
  expect(within(dialog).getByText("Estimate · 5 credits")).toBeTruthy();
  const treeLoads = calls.filter((c) => c.url === "/api/jobs/tree").length;
  fireEvent.click(within(dialog).getByRole("button", { name: "Retry" }));
  await waitFor(() =>
    expect(calls.filter((c) => c.method === "POST").map((c) => c.url)).toEqual(["/api/scenes/s1/jobs/retry-failed", "/api/scenes/s2/jobs/retry-failed"]),
  );
  await waitFor(() => expect(calls.filter((c) => c.url === "/api/jobs/tree").length).toBeGreaterThan(treeLoads));
});

it("disables retry all with a reason when nothing is eligible", async () => {
  serve({ "/api/jobs/tree": tree([group("s1", "Lobby", [job({ id: "done-0001", status: "succeeded" }), job({ id: "old-0001", status: "failed", superseded: true, supersededBy: "done-0001" })])]) });
  withClient(<RenderQueue />);
  const button = await screen.findByRole("button", { name: /Retry all eligible · 0/ });
  expect((button as HTMLButtonElement).disabled).toBe(true);
  expect(screen.getByText("No failed jobs to retry")).toBeTruthy();
  press("R", { shiftKey: true });
  expect(screen.queryByRole("alertdialog")).toBeNull();
});

it("uses an unknown estimate when any eligible job has no retry price", async () => {
  serve({ "/api/jobs/tree": tree([group("s1", "Lobby", [job({ id: "fail-0001", status: "failed", retryCost: null }), job({ id: "fail-0002", status: "failed", retryCost: 2 })])]) });
  withClient(<RenderQueue />);
  fireEvent.click(await screen.findByRole("button", { name: /Retry all eligible · 2/ }));
  expect(within(await screen.findByRole("alertdialog")).getByText(/Estimate unavailable/)).toBeTruthy();
});

it("job detail shows status, reason, facts with unavailable billing, tabs on 1/2/3 and retry", async () => {
  serve({
    "/api/jobs/tree": tree([group("s1", "Lobby", [job({ id: "fail-0001", objectName: "Sofa", status: "failed", error: "Provider rejected the prompt", durationMs: 65000, retryCost: 4 })])]),
    "/api/generate/jobs/fail-0001/detail": detail(),
  });
  withClient(<RenderQueue />);
  fireEvent.click((await screen.findByText("fail-000")).closest("tr")!);
  const panel = await screen.findByRole("dialog");
  expect(within(panel).getByText("failed")).toBeTruthy();
  expect(within(panel).getByTestId("job-reason").textContent).toBe("Provider rejected the prompt");
  const facts = within(panel).getByLabelText("Job facts");
  const fact = (k: string) => within(facts).getByText(k).nextElementSibling?.textContent;
  expect(fact("Provider")).toBe("meshy");
  expect(fact("Duration")).toBe("1m 5s");
  expect(fact("Retry est.")).toBe("4 credits");
  expect(fact("Provider USD")).toBe("unavailable");
  expect(fact("Settled")).toBe("—");
  expect(await within(panel).findByTestId("job-json")).toBeTruthy();
  expect(within(panel).getByTestId("job-json").textContent).toContain('"prompt": "a sofa"');
  press("2");
  expect(within(panel).getByRole("tab", { name: "Logs" }).getAttribute("aria-selected")).toBe("true");
  expect(within(panel).getByText(/Failed · rejected/)).toBeTruthy();
  press("3");
  expect(within(panel).getByText("No outputs for this job.")).toBeTruthy();
  press("1");
  expect(within(panel).getByRole("tab", { name: "Request JSON" }).getAttribute("aria-selected")).toBe("true");
  press("r");
  const confirm = await screen.findByRole("alertdialog");
  expect(within(confirm).getByText("Retry Sofa")).toBeTruthy();
  expect(within(confirm).getByText("Estimate · 4 credits")).toBeTruthy();
});

it("shows outputs when the job has them", async () => {
  serve({
    "/api/jobs/tree": tree([group("s1", "Lobby", [job({ id: "done-0001", status: "succeeded" })])]),
    "/api/generate/jobs/done-0001/detail": detail({ id: "done-0001", outputs: [{ key: "u/done-0001/model.glb", url: "/api/assets/x", provenance: "visual only" }], triangles: 1200 }),
  });
  withClient(<RenderQueue />);
  fireEvent.click(await screen.findByRole("button", { name: "Toggle Lobby" }));
  fireEvent.click((await screen.findByText("done-000")).closest("tr")!);
  const panel = await screen.findByRole("dialog");
  await within(panel).findByTestId("job-json");
  press("3");
  expect(within(panel).queryByText("No outputs for this job.")).toBeNull();
  expect(within(panel).getAllByText("model.glb").length).toBeGreaterThan(0);
  expect(within(panel).getByText("Triangles · 1200")).toBeTruthy();
});

it("Copy JSON claims success only after a write, and falls back when the clipboard is denied", async () => {
  const writeText = vi.fn().mockRejectedValueOnce(new Error("denied")).mockResolvedValueOnce(undefined);
  Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
  serve({
    "/api/jobs/tree": tree([group("s1", "Lobby", [job({ id: "fail-0001", status: "failed" })])]),
    "/api/generate/jobs/fail-0001/detail": detail(),
  });
  withClient(<RenderQueue />);
  fireEvent.click((await screen.findByText("fail-000")).closest("tr")!);
  const panel = await screen.findByRole("dialog");
  fireEvent.click(await within(panel).findByRole("button", { name: "Copy JSON" }));
  expect(await within(panel).findByText("Clipboard denied · the JSON is selectable")).toBeTruthy();
  expect(writeText).toHaveBeenCalledWith(JSON.stringify(detail().request, null, 2));
  fireEvent.click(within(panel).getByRole("button", { name: "Copy JSON" }));
  expect(await within(panel).findByText("Copied")).toBeTruthy();
});

it("flat rows open a detail with unavailable facts and no retry the API has not confirmed", async () => {
  serve({ "/api/jobs/tree": tree([]), "/api/generate/jobs": flatRows, "/api/generate/jobs/flatfai1-x/detail": detail({ id: "flatfai1-x" }) });
  withClient(<RenderQueue />);
  press("t");
  fireEvent.click((await screen.findByText("flatfai1", { selector: "td" })).closest("tr")!);
  const panel = await screen.findByRole("dialog");
  expect(within(panel).getByTestId("job-reason").textContent).toBe("Provider timed out");
  expect(within(within(panel).getByLabelText("Job facts")).getByText("Provider").nextElementSibling?.textContent).toBe("unavailable");
  expect(within(panel).queryByRole("button", { name: /^Retry/ })).toBeNull();
});

it("moves a focus ring with the arrow keys, collapses and expands scenes, and opens a job with Enter", async () => {
  serve({
    "/api/jobs/tree": tree([group("s1", "Lobby", [job({ id: "fail-0001", status: "failed" }), job({ id: "run-00001", status: "running" })])]),
    "/api/generate/jobs/run-00001/detail": detail({ id: "run-00001" }),
  });
  withClient(<RenderQueue />);
  const scene = await screen.findByRole("button", { name: "Toggle Lobby" });
  expect(scene.getAttribute("aria-expanded")).toBe("true");
  press("ArrowDown");
  expect(document.activeElement).toBe(scene);
  expect(scene.getAttribute("aria-current")).toBe("true");
  press("ArrowLeft");
  expect(scene.getAttribute("aria-expanded")).toBe("false");
  press("ArrowRight");
  expect(scene.getAttribute("aria-expanded")).toBe("true");
  press("ArrowDown");
  press("ArrowDown");
  const row = screen.getByText("run-0000").closest("tr")!;
  expect(row.getAttribute("aria-current")).toBe("true");
  expect(document.activeElement).toBe(row);
  fireEvent.keyDown(row, { key: "Enter" });
  expect(within(await screen.findByRole("dialog")).getByText(/Job run-0000/)).toBeTruthy();
});

it("keeps its arrow keys and Enter after a dialog closed with nothing focused before (#543)", async () => {
  serve({ "/api/jobs/tree": tree([group("s1", "Lobby", [job({ id: "run-00001", status: "running" })])]) });
  withClient(<main><RenderQueue /></main>);
  const scene = await screen.findByRole("button", { name: "Toggle Lobby" });
  const main = screen.getByRole("main");
  for (const [open, close] of [["?", "Escape"], ["k", "Escape"], ["k", "k"]]) {
    for (const key of [open, close]) press(key, { ctrlKey: key === "k" });
    await waitFor(() => expect(document.activeElement).toBe(main));
    press("ArrowDown");
    expect(document.activeElement).toBe(scene);
    act(() => scene.blur());
  }
  for (const key of ["?", "Escape"]) press(key);
  await waitFor(() => expect(document.activeElement).toBe(main));
  const expanded = scene.getAttribute("aria-expanded");
  press("Enter");
  expect(scene.getAttribute("aria-expanded")).toBe(expanded === "true" ? "false" : "true");
});

it("R retries the selected failed job through the same cost confirmation", async () => {
  serve({ "/api/jobs/tree": tree([group("s1", "Lobby", [job({ id: "fail-0001", objectName: "Sofa", status: "failed", retryCost: 2 })])]) });
  withClient(<RenderQueue />);
  await screen.findByText("fail-000");
  press("ArrowDown");
  press("ArrowDown");
  press("r");
  const confirm = await screen.findByRole("alertdialog");
  expect(within(confirm).getByText("Retry Sofa")).toBeTruthy();
  expect(within(confirm).getByText("Estimate · 2 credits")).toBeTruthy();
});

it("shows what each job was charged, and labels the price before it as an estimate", async () => {
  serve({ "/api/jobs/tree": tree([group("s1", "Lobby", [
    job({ id: "paid-0001", charge: { state: "settled", credits: 5, reason: null } }),
    job({ id: "held-0001", charge: { state: "reserved", credits: 7, reason: null } }),
    job({ id: "free-0001", status: "failed", charge: { state: "released", credits: 0, reason: "There was no usable result. Not charged." } }),
  ])]) });
  withClient(<RenderQueue />);
  const cell = async (id: string) => (await screen.findByText(id)).closest("tr")!;
  expect(within(await cell("paid-000")).getByText("5")).toBeTruthy();
  expect(within(await cell("held-000")).getByText("7 reserved")).toBeTruthy();
  expect(within(await cell("free-000")).getByText("0").title).toBe("There was no usable result. Not charged.");
  expect(screen.getAllByRole("columnheader").map((h) => h.textContent)).toContain("Credits est.");
  expect(screen.getByTestId("provider-gates").textContent).toMatch(/Provider gates · unavailable/);
  expect(screen.getByTestId("scene-summary").textContent).toMatch(/credits est\./);
});

it("with a provider filter, retry all sends only the shown jobs, not every failed job in their scenes", async () => {
  serve({
    "/api/jobs/tree?provider=meshy": tree([group("s1", "Lobby", [job({ id: "fail-0001", status: "failed", retryCost: 2 })])]),
    "/api/jobs/tree": tree([
      group("s1", "Lobby", [job({ id: "fail-0001", status: "failed", retryCost: 2 }), job({ id: "fail-0009", provider: "tripo", status: "failed", retryCost: 7 })]),
    ]),
    "/api/scenes/s1/jobs/retry-failed": { retried: ["fail-0001"], jobs: ["n1"], skipped: [] },
  });
  withClient(<RenderQueue />);
  await screen.findByRole("button", { name: /Retry all eligible · 2/ });
  fireEvent.change(screen.getByRole("combobox", { name: "Filter by provider" }), { target: { value: "meshy" } });
  await screen.findByRole("button", { name: /Retry all eligible · 1/ });
  press("R", { shiftKey: true });
  const dialog = await screen.findByRole("alertdialog");
  expect(within(dialog).getByText("Estimate · 2 credits")).toBeTruthy();
  fireEvent.click(within(dialog).getByRole("button", { name: "Retry" }));
  // One request, so that the whole run is checked first, naming the shown job and its price only.
  await waitFor(() => expect(calls.filter((c) => c.method === "POST")).toEqual([{
    url: "/api/scenes/s1/jobs/retry-failed", method: "POST",
    body: { jobs: [{ id: "fail-0001", price: { credits: 2, provider: "meshy" } }] },
  }]));
});

describe("a run of retries over two scenes", () => {
  const scenes = tree([
    group("s1", "Lobby", [job({ id: "fail-0001", objectName: "Sofa", status: "failed", retryCost: 2 }), job({ id: "fail-0002", objectName: "Lamp", status: "failed", retryCost: 2 })]),
    group("s2", "Atrium", [job({ id: "fail-0003", objectName: "Desk", status: "failed", retryCost: 3 })]),
  ]);
  async function retry(routes: Record<string, Route>) {
    serve({ "/api/jobs/tree": scenes, ...routes });
    withClient(<><RenderQueue /><Toaster /></>);
    fireEvent.click(await screen.findByRole("button", { name: /Retry all eligible · 3/ }));
    fireEvent.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Retry" }));
  }
  const refusal = (status: number, error: string, reason: string) => () => new Response(JSON.stringify({ error, details: { reason } }), { status });
  const posts = () => calls.filter((c) => c.method === "POST");

  it("names what started, what did not and why, when it stops half way", async () => {
    await retry({
      "/api/scenes/s1/jobs/retry-failed": { retried: ["fail-0001"], jobs: ["n1"], skipped: [{ id: "fail-0002", reason: "Job is still running" }] },
      "/api/scenes/s2/jobs/retry-failed": refusal(402, "There are not enough credits for this. Nothing was sent or charged.", "insufficient"),
    });
    expect(await screen.findByText("Started: Sofa. Not started: Lamp (Job is still running), Desk (There are not enough credits for this).")).toBeTruthy();
    expect(screen.getByText("Some jobs were not retried")).toBeTruthy();
    // The first request also names what is still to come, so that all of it is checked before anything starts.
    expect(posts().map((c) => (c.body as { later?: unknown }).later)).toEqual([[{ id: "fail-0003", price: { credits: 3, provider: "meshy" } }], undefined]);
  });

  it("stops at the first scene when the whole run is refused, and shows the reason in plain words", async () => {
    await retry({ "/api/scenes/s1/jobs/retry-failed": refusal(402, "There are not enough credits for this. Nothing was sent or charged.", "insufficient") });
    expect(await screen.findByText("There are not enough credits for this. Nothing was sent or charged.")).toBeTruthy();
    expect(posts()).toHaveLength(1);
  });

  it("never says that nothing started when there was no answer", async () => {
    await retry({ "/api/scenes/s1/jobs/retry-failed": () => { throw new TypeError("Failed to fetch"); } });
    expect((await screen.findAllByText(/Not known: Sofa \(No answer\. The list shows whether it started/)).length).toBeGreaterThan(0);
    expect(screen.queryByText(/Nothing was sent or charged/)).toBeNull();
  });
});

it("does not call a single retry refused when there was no answer", async () => {
  serve({
    "/api/jobs/tree": tree([group("s1", "Lobby", [job({ id: "fail-0001", objectName: "Sofa", status: "failed", retryCost: 2 })])]),
    "/api/jobs/fail-0001/retry": () => { throw new TypeError("Failed to fetch"); },
  });
  withClient(<><RenderQueue /><Toaster /></>);
  fireEvent.click(await screen.findByRole("button", { name: "Retry" }));
  fireEvent.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Retry" }));
  expect(await screen.findByText("Result not known yet")).toBeTruthy();
  expect(screen.getByText("Sofa: No answer. The list shows whether it started; a job is never retried twice.")).toBeTruthy();
  expect(screen.queryByText("Retry refused")).toBeNull();
});

it("leaves Enter to the Retry button inside a row instead of opening the job", async () => {
  serve({ "/api/jobs/tree": tree([group("s1", "Lobby", [job({ id: "fail-0001", status: "failed" })])]) });
  withClient(<RenderQueue />);
  const row = (await screen.findByText("fail-000")).closest("tr")!;
  press("ArrowDown");
  press("ArrowDown");
  expect(document.activeElement).toBe(row);
  const retry = within(row).getByRole("button", { name: "Retry" });
  retry.focus();
  expect(fireEvent.keyDown(retry, { key: "Enter" })).toBe(true);
  expect(screen.queryByRole("dialog")).toBeNull();
});

/** Scenes without a retryable job start collapsed: expand Lobby, then open the row. */
async function openCollapsed(text: string) {
  fireEvent.click(await screen.findByRole("button", { name: "Toggle Lobby" }));
  fireEvent.click((await screen.findByText(text)).closest("tr")!);
}

it("keeps the recorded estimate and outputs visible without offering retries for an uncertain provider outcome", async () => {
  serve({
    "/api/jobs/tree": tree([group("s1", "Lobby", [job({
      id: "hold-0001", status: "failed", reconciliationRequired: true, cost: 7, retryCost: null,
    })])]),
    "/api/generate/jobs/hold-0001/detail": detail({
      id: "hold-0001", reconciliationRequired: true,
      outputs: [{ key: "historical.glb", url: "/api/assets/historical.glb", provenance: "visual only" }],
    }),
  });
  withClient(<RenderQueue />);
  await screen.findByRole("button", { name: "Toggle Lobby" });
  expect((screen.getByRole("button", { name: /Retry all eligible · 0/ }) as HTMLButtonElement).disabled).toBe(true);
  await openCollapsed("hold-000");
  const panel = within(await screen.findByRole("dialog"));
  expect(panel.getByText(/Reconcile the existing job and its charge/)).toBeTruthy();
  expect(panel.getByText("7")).toBeTruthy();
  expect(panel.queryByRole("button", { name: /^Retry/ })).toBeNull();
  await panel.findByRole("tab", { name: /Outputs/ });
  press("3");
  expect((await panel.findByRole("link", { name: "Open output" })).getAttribute("href")).toBe("/api/assets/historical.glb");
  expect(calls.filter((call) => call.method === "POST")).toEqual([]);
});

it("#159: the status filter offers blocked, interrupted and cancelled, and stopped jobs show their reason", async () => {
  serve({
    "/api/jobs/tree": tree([
      group("s1", "Lobby", [
        job({ id: "stop-0001", objectName: "Sofa", status: "cancelled", reason: "Cancelled by the owner" }),
        job({ id: "stop-0002", objectName: "Lamp", status: "blocked", reason: "Provider disabled" }),
        job({ id: "stop-0003", objectName: "Desk", status: "interrupted", reason: "Worker restarted", retryCost: 3 }),
      ]),
    ]),
  });
  withClient(<RenderQueue />);
  const filter = screen.getByLabelText("Filter by status") as HTMLSelectElement;
  const values = Array.from(filter.options).map((o) => o.value);
  expect(values).toEqual(["", "queued", "running", "succeeded", "failed", "blocked", "interrupted", "cancelled"]);
  expect(await screen.findByText("Cancelled by the owner")).toBeTruthy();
  expect(screen.getByText("Provider disabled")).toBeTruthy();
  // Only the interrupted job is retryable; blocked and cancelled are not.
  const rows = screen.getAllByRole("row").filter((r) => r.textContent?.includes("stop-000"));
  const retryIn = (name: string) => within(rows.find((r) => r.textContent?.includes(name))!).queryByRole("button", { name: "Retry" });
  expect(retryIn("Desk")).toBeTruthy();
  expect(retryIn("Sofa")).toBeNull();
  expect(retryIn("Lamp")).toBeNull();
  expect(screen.getByRole("button", { name: /Retry all eligible · 1/ })).toBeTruthy();
});

it("#159: a cancelled job's detail shows the reason and says it cannot be retried, with no Cancel", async () => {
  serve({
    "/api/jobs/tree": tree([group("s1", "Lobby", [job({ id: "stop-0001", objectName: "Sofa", status: "cancelled", reason: "No longer needed" })])]),
    "/api/generate/jobs/stop-0001/detail": detail({ id: "stop-0001" }),
  });
  withClient(<RenderQueue />);
  await openCollapsed("stop-000");
  const panel = await screen.findByRole("dialog");
  expect(within(panel).getByTestId("job-reason").textContent).toBe("No longer needed");
  expect(within(panel).getByText("A cancelled job cannot be retried.")).toBeTruthy();
  expect(within(panel).queryByRole("button", { name: "Cancel job" })).toBeNull();
  expect(within(panel).queryByRole("button", { name: /^Retry/ })).toBeNull();
});

it("#159: Cancel in the detail panel is a keyboard-reachable button that asks for confirmation before cancelling", async () => {
  const cancelled: string[] = [];
  serve({
    "/api/jobs/tree": tree([group("s1", "Lobby", [job({ id: "queu-0001", objectName: "Sofa", status: "queued" })])], { active: false }),
    "/api/generate/jobs/queu-0001/detail": detail({ id: "queu-0001" }),
    "/api/jobs/queu-0001/cancel": (init?: RequestInit) => {
      cancelled.push(init?.method ?? "GET");
      return { id: "queu-0001", status: "cancelled", reason: "Cancelled by the owner" };
    },
  });
  withClient(<RenderQueue />);
  await openCollapsed("queu-000");
  const panel = await screen.findByRole("dialog");
  const button = within(panel).getByRole("button", { name: "Cancel job" }) as HTMLButtonElement;
  // A native, enabled button with no negative tabindex is in the Tab order.
  expect(button.tagName).toBe("BUTTON");
  expect(button.disabled).toBe(false);
  expect(button.getAttribute("tabindex")).not.toBe("-1");
  button.focus();
  expect(document.activeElement).toBe(button);
  fireEvent.click(button);
  const confirm = await screen.findByRole("alertdialog");
  expect(within(confirm).getByText("Cancel Sofa?")).toBeTruthy();
  expect(cancelled).toEqual([]);
  // Keep job closes the confirmation without a request.
  fireEvent.click(within(confirm).getByRole("button", { name: "Keep job" }));
  await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
  expect(cancelled).toEqual([]);
  fireEvent.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "Cancel job" }));
  fireEvent.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Cancel job" }));
  await waitFor(() => expect(cancelled).toEqual(["POST"]));
  expect(calls.some((c) => c.url === "/api/jobs/queu-0001/cancel" && c.method === "POST")).toBe(true);
});

it("#159: a refused cancel shows a destructive \"Cancel refused\" toast with the server message", async () => {
  serve({
    "/api/jobs/tree": tree([group("s1", "Lobby", [job({ id: "queu-0002", objectName: "Desk", status: "queued" })])], { active: false }),
    "/api/generate/jobs/queu-0002/detail": detail({ id: "queu-0002" }),
    "/api/jobs/queu-0002/cancel": () =>
      new Response(JSON.stringify({ error: "A succeeded job cannot be cancelled" }), { status: 409 }),
  });
  withClient(
    <>
      <RenderQueue />
      <Toaster />
    </>,
  );
  await openCollapsed("queu-000");
  fireEvent.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "Cancel job" }));
  fireEvent.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Cancel job" }));
  const title = await screen.findByText("Cancel refused");
  expect(screen.queryByText("Retry refused")).toBeNull();
  const toast = title.closest("li")!;
  expect(toast.className.split(" ")).toContain("destructive");
  expect(toast.textContent).toContain("A succeeded job cannot be cancelled");
  expect(calls.some((c) => c.url === "/api/jobs/queu-0002/cancel" && c.method === "POST")).toBe(true);
});

it("#159: a running job in the detail panel offers Cancel; a succeeded one does not", async () => {
  serve({
    "/api/jobs/tree": tree([group("s1", "Lobby", [job({ id: "runn-0001", status: "running" }), job({ id: "done-0001", objectName: "Lamp", status: "succeeded" })])]),
    "/api/generate/jobs/runn-0001/detail": detail({ id: "runn-0001" }),
    "/api/generate/jobs/done-0001/detail": detail({ id: "done-0001" }),
  });
  withClient(<RenderQueue />);
  await openCollapsed("runn-000");
  expect(within(await screen.findByRole("dialog")).getByRole("button", { name: "Cancel job" })).toBeTruthy();
  cleanup();
  withClient(<RenderQueue />);
  await openCollapsed("done-000");
  expect(within(await screen.findByRole("dialog")).queryByRole("button", { name: "Cancel job" })).toBeNull();
});

it("#159: a layout or split its owner cancelled, stored as a failure, offers no Retry", async () => {
  serve({
    "/api/jobs/tree": tree([group("s1", "Lobby", [job({ id: "stop-0001", objectName: "Sofa", status: "failed", error: "Cancelled" })])], { active: false }),
    "/api/generate/jobs/stop-0001/detail": detail({ id: "stop-0001" }),
  });
  withClient(<RenderQueue />);
  await openCollapsed("stop-000");
  const dialog = await screen.findByRole("dialog");
  expect(within(dialog).getByText("A cancelled job cannot be retried.")).toBeTruthy();
  expect(within(dialog).queryByRole("button", { name: /^Retry/ })).toBeNull();
});
