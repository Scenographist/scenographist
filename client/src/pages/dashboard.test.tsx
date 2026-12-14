import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { getQueryFn } from "@/lib/queryClient";
import { handleShortcut, useShortcuts } from "@/lib/shortcuts";
import { NewSceneSheet } from "@/components/new-scene/new-scene-sheet";
import type { DashboardScene } from "@shared/schema";
import Dashboard from "./dashboard";

beforeEach(() => window.addEventListener("keydown", handleShortcut));
afterEach(() => {
  window.removeEventListener("keydown", handleShortcut);
  cleanup();
  vi.unstubAllGlobals();
});

const scene = (over: Partial<DashboardScene>): DashboardScene => ({
  id: "s1",
  projectId: "p1",
  title: "Scene",
  discipline: "stage",
  footprint: { width: 10, depth: 8, height: 6 },
  objectCount: 3,
  latestTake: null,
  stage: "blockout",
  latestReview: null,
  handoffFormats: [],
  updatedAt: "",
  ...over,
});
const fourScenes = [
  scene({ id: "a", title: "Opera stage", discipline: "stage" }),
  scene({ id: "b", title: "Freighter", discipline: "game" }),
  scene({ id: "c", title: "Terrace", discipline: "interior", stage: "handed_off", handoffFormats: ["IFC4", "CSV"] }),
  scene({ id: "d", title: "Pavilion", discipline: "architecture", stage: "brief" }),
];
const price = { state: "known", credits: 1, usd: 0.02, unit: "credits", minutes: 1, model: "m", readsImages: false, imagesNote: null };

function serve(scenes: DashboardScene[] | "fail", calls: string[] = []) {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) => {
      calls.push(url);
      if (url === "/api/dashboard/scenes")
        return scenes === "fail" ? Response.json({ error: "Database unavailable" }, { status: 503 }) : Response.json(scenes);
      if (url === "/api/dashboard/needs-you") return Response.json({ reviews: null, comments: null, failedJobs: { count: 0, scenes: [] } });
      if (url === "/api/usage/scenes") return Response.json({ available: false, unit: null, rows: [] });
      if (url === "/api/projects") return Response.json([{ id: "p1", title: "Opera" }]);
      if (url.startsWith("/api/breakdowns/price")) return Response.json(price);
      return new Response("not found", { status: 404 });
    }),
  );
  return calls;
}
function renderDashboard(extra?: React.ReactNode) {
  const client = new QueryClient({ defaultOptions: { queries: { queryFn: getQueryFn({ on401: "throw" }), retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <Dashboard />
      {extra}
    </QueryClientProvider>,
  );
}
const key = (k: string, target: EventTarget = document.body, init: KeyboardEventInit = {}) =>
  act(() => {
    target.dispatchEvent(new KeyboardEvent("keydown", { key: k, bubbles: true, cancelable: true, ...init }));
  });

it("shows the handoff formats on each card in API order, or a dash when none", async () => {
  serve(fourScenes);
  renderDashboard();
  const terrace = await screen.findByTestId("scene-card-c");
  expect(within(terrace).getByTestId("handoff-formats").textContent).toBe("Handed off · IFC4 · CSV");
  expect(within(screen.getByTestId("scene-card-a")).getByTestId("handoff-formats").textContent).toBe("Handed off · —");
  expect(within(terrace).getByRole("list", { name: "Stage: Handed off" })).toBeTruthy();
});

it("counts filtered scenes and clears filters with the button, the no-match message and X", async () => {
  serve(fourScenes);
  renderDashboard();
  await screen.findByTestId("scene-card-a");
  expect(screen.getByTestId("scene-count").textContent).toBe("4 of 4 scenes");
  expect(screen.queryByRole("button", { name: "Clear" })).toBeNull();

  fireEvent.change(screen.getByLabelText("Filter by discipline"), { target: { value: "interior" } });
  expect(screen.getByTestId("scene-count").textContent).toBe("1 of 4 scenes");
  expect(screen.queryByTestId("scene-card-a")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Clear" }));
  expect(screen.getByTestId("scene-count").textContent).toBe("4 of 4 scenes");

  fireEvent.change(screen.getByLabelText("Filter by discipline"), { target: { value: "film" } });
  expect(screen.getByText("No scenes match these filters.")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Clear filters" }));
  expect(screen.getByTestId("scene-count").textContent).toBe("4 of 4 scenes");

  fireEvent.change(screen.getByLabelText("Filter by stage"), { target: { value: "brief" } });
  fireEvent.change(screen.getByLabelText("Handoff formats"), { target: { value: "IFC4" } });
  expect(screen.getByTestId("scene-count").textContent).toBe("0 of 4 scenes");
  // X is ignored while typing in the brief, even with a filter active.
  key("x", screen.getByTestId("input-brief"));
  expect(screen.getByTestId("scene-count").textContent).toBe("0 of 4 scenes");
  key("x");
  expect(screen.getByTestId("scene-count").textContent).toBe("4 of 4 scenes");
  expect((screen.getByLabelText("Filter by stage") as HTMLSelectElement).value).toBe("all");
  expect((screen.getByLabelText("Handoff formats") as HTMLSelectElement).value).toBe("all");
});

it("counts a single scene in the singular", async () => {
  serve([fourScenes[0]]);
  renderDashboard();
  await screen.findByTestId("scene-card-a");
  expect(screen.getByTestId("scene-count").textContent).toBe("1 of 1 scene");
});

it("lists the five stages in order on first run and keeps New scene", async () => {
  serve([]);
  const opened = vi.fn();
  window.addEventListener("scenographist:new-scene", opened);
  renderDashboard();
  const firstRun = await screen.findByTestId("first-run");
  const items = within(within(firstRun).getByRole("list", { name: "Scene stages" })).getAllByRole("listitem");
  expect(items.map((li) => li.textContent?.slice(0, 12))).toEqual([
    expect.stringContaining("Brief"),
    expect.stringContaining("Blockout"),
    expect.stringContaining("Dressed"),
    expect.stringContaining("Lit"),
    expect.stringContaining("Handed off"),
  ]);
  expect(within(firstRun).getByText("No scenes yet. Write a brief above to start the first one.")).toBeTruthy();
  fireEvent.click(within(firstRun).getByRole("button", { name: "New scene" }));
  expect(opened).toHaveBeenCalledTimes(1);
  window.removeEventListener("scenographist:new-scene", opened);
});

it("shows a loading status, then a load failure that R retries", async () => {
  const calls = serve("fail");
  renderDashboard();
  expect(screen.getByRole("status", { name: "Loading scenes" })).toBeTruthy();
  const alert = await screen.findByText(/Scenes could not be loaded/);
  expect(alert.textContent).toContain("Database unavailable");
  const before = calls.filter((c) => c === "/api/dashboard/scenes").length;
  key("r");
  await waitFor(() => expect(calls.filter((c) => c === "/api/dashboard/scenes").length).toBe(before + 1));
  expect(screen.getByRole("button", { name: "Retry" })).toBeTruthy();
});

it("does not retry with R while the scene list loaded", async () => {
  const calls = serve(fourScenes);
  renderDashboard();
  await screen.findByTestId("scene-card-a");
  const count = () => calls.filter((c) => c === "/api/dashboard/scenes").length;
  const before = count();
  key("r");
  await new Promise((r) => setTimeout(r, 20));
  expect(count()).toBe(before);
});

it("focuses the brief with N, lets n be typed there, and starts with ⌘⏎ only when ready", async () => {
  serve(fourScenes);
  const opened: unknown[] = [];
  const listener = (e: Event) => opened.push((e as CustomEvent).detail);
  window.addEventListener("scenographist:new-scene", listener);
  renderDashboard();
  await screen.findByTestId("scene-card-a");
  const brief = screen.getByTestId("input-brief") as HTMLTextAreaElement;
  expect(screen.getByTestId("brief-keys").textContent).toBe("N to focus · ⌘⏎ to start");
  key("n");
  expect(document.activeElement).toBe(brief);
  key("x", brief);
  key("n", brief);
  expect(document.activeElement).toBe(brief);

  fireEvent.keyDown(brief, { key: "Enter", metaKey: true });
  expect(opened).toHaveLength(0);
  fireEvent.change(brief, { target: { value: "A bare black-box stage for a two-hander with one table and two chairs." } });
  fireEvent.keyDown(brief, { key: "Enter", ctrlKey: true });
  await waitFor(() => expect(opened).toHaveLength(1));
  expect(opened[0]).toMatchObject({ projectId: "p1", startBreakdown: true, brief: expect.stringContaining("black-box") });
  window.removeEventListener("scenographist:new-scene", listener);
});

function Registered() {
  const commands = useShortcuts();
  return <ul aria-label="Registered">{commands.map((c) => <li key={c.id}>{`${c.key}|${c.label}`}</li>)}</ul>;
}

it("registers N, X and R with labels and opens the New scene sheet without a duplicate key", async () => {
  serve(fourScenes);
  renderDashboard(
    <>
      <NewSceneSheet />
      <Registered />
    </>,
  );
  await screen.findByTestId("scene-card-a");
  const registered = within(screen.getByRole("list", { name: "Registered" })).getAllByRole("listitem").map((li) => li.textContent);
  expect(registered).toEqual(
    expect.arrayContaining([
      "n|Dashboard: write a brief",
      "x|Dashboard: clear filters",
      "r|Dashboard: retry loading scenes",
      "|Dashboard: start breakdown from the brief (⌘ / Ctrl+Enter in the brief)",
    ]),
  );
  fireEvent.change(screen.getByTestId("input-brief"), { target: { value: "A bare black-box stage for a two-hander with one table and two chairs." } });
  fireEvent.click(screen.getByTestId("button-start-breakdown"));
  expect(await screen.findByRole("dialog")).toBeTruthy();
  const after = Array.from(document.querySelectorAll('[aria-label="Registered"] li')).map((li) => li.textContent);
  expect(after).toContain("mod+enter|Draft blockout");
  // Letter keys are off while the sheet is open over the dashboard.
  key("n");
  expect(document.activeElement).not.toBe(screen.getByTestId("input-brief"));
});

/** A first-run user with no project: records each call as "METHOD url". */
function serveNoProject(calls: string[], projects: { id: string; title: string }[] = []) {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      const method = init?.method ?? "GET";
      calls.push(`${method} ${url}`);
      if (url === "/api/capabilities") return Response.json({contract:"scenographist.capabilities/v1",capabilities:[{id:"analysis.breakdown",state:"available",message:"Synthetic recorded-response test only"}]});
      if (url === "/api/dashboard/scenes") return Response.json([]);
      if (url === "/api/dashboard/needs-you") return Response.json({ reviews: null, comments: null, failedJobs: { count: 0, scenes: [] } });
      if (url === "/api/usage/scenes") return Response.json({ available: false, unit: null, rows: [] });
      if (url === "/api/projects" && method === "POST") {
        projects.push({ id: "p-new", title: JSON.parse(String(init!.body)).title });
        return Response.json({ id: "p-new", title: "New" }, { status: 201 });
      }
      if (url === "/api/projects") return Response.json(projects);
      if (url.startsWith("/api/breakdowns/price")) return Response.json(price);
      if (url === "/api/breakdowns" && method === "POST") return Response.json({ error: "Synthetic stop" }, { status: 503 });
      return new Response("not found", { status: 404 });
    }),
  );
}

it("creates no project when a first-run brief fails its check or the sheet is closed", async () => {
  const calls: string[] = [];
  serveNoProject(calls);
  renderDashboard(<NewSceneSheet />);
  await screen.findByTestId("input-brief");
  fireEvent.change(screen.getByTestId("input-brief"), { target: { value: "Two chairs." } });
  fireEvent.click(screen.getByTestId("button-start-breakdown"));
  expect(await screen.findByTestId("brief-precheck")).toBeTruthy();
  // The sheet offers the project it would create, without creating it.
  expect(screen.getByRole("option", { name: "New project: Two chairs." })).toBeTruthy();
  fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(calls.filter((c) => c.startsWith("POST"))).toEqual([]);
});

it("creates the first project once, just before the breakdown is sent", async () => {
  const calls: string[] = [];
  serveNoProject(calls);
  renderDashboard(<NewSceneSheet />);
  await screen.findByTestId("input-brief");
  fireEvent.change(screen.getByTestId("input-brief"), {
    target: { value: "A bare black-box stage for a two-hander with one table and two chairs." },
  });
  fireEvent.click(screen.getByTestId("button-start-breakdown"));
  await waitFor(() => expect(calls).toContain("POST /api/breakdowns"));
  expect(calls.filter((c) => c.startsWith("POST"))).toEqual(["POST /api/projects", "POST /api/breakdowns"]);
  const sent = (vi.mocked(fetch).mock.calls.find(([u, i]) => u === "/api/breakdowns" && i?.method === "POST")![1]!.body) as string;
  expect(JSON.parse(sent).projectId).toBe("p-new");
});
