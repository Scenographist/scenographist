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
      "r|Dashboard: retry loading scenes or projects",
      "p|Dashboard: choose the brief's project",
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
  // Start waits until the server confirms there is no project (#514).
  await screen.findByTestId("input-new-project-name");
  fireEvent.change(screen.getByTestId("input-brief"), { target: { value: "Two chairs." } });
  expect((screen.getByTestId("input-new-project-name") as HTMLInputElement).value).toBe("Two chairs.");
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
  await screen.findByTestId("input-new-project-name");
  fireEvent.change(screen.getByTestId("input-brief"), {
    target: { value: "A bare black-box stage for a two-hander with one table and two chairs." },
  });
  fireEvent.click(screen.getByRole("button", { name: "Create project and start" }));
  await waitFor(() => expect(calls).toContain("POST /api/breakdowns"));
  expect(calls.filter((c) => c.startsWith("POST"))).toEqual(["POST /api/projects", "POST /api/breakdowns"]);
  const sent = (vi.mocked(fetch).mock.calls.find(([u, i]) => u === "/api/breakdowns" && i?.method === "POST")![1]!.body) as string;
  expect(JSON.parse(sent).projectId).toBe("p-new");
});

// #514: Start waits for a known destination. The project list can be held,
// failed or answered, and the brief's click and ⌘↵ paths share one guard.
type ProjectsAnswer = { id: string; title: string }[] | "fail";
function serveProjects() {
  const state = { answer: [] as ProjectsAnswer, gate: null as Promise<void> | null, gets: 0, posts: [] as string[] };
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      const method = init?.method ?? "GET";
      if (method !== "GET") state.posts.push(`${method} ${url}`);
      if (url === "/api/dashboard/scenes") return Response.json(fourScenes);
      if (url === "/api/dashboard/needs-you") return Response.json({ reviews: null, comments: null, failedJobs: { count: 0, scenes: [] } });
      if (url === "/api/usage/scenes") return Response.json({ available: false, unit: null, rows: [] });
      if (url === "/api/projects") {
        state.gets++;
        if (state.gate) await state.gate;
        return state.answer === "fail" ? Response.json({ error: "Synthetic outage" }, { status: 503 }) : Response.json(state.answer);
      }
      if (url.startsWith("/api/breakdowns/price")) return Response.json(price);
      return new Response("not found", { status: 404 });
    }),
  );
  return state;
}
function recordOpens() {
  const opened: Record<string, unknown>[] = [];
  const listener = (e: Event) => opened.push((e as CustomEvent).detail);
  window.addEventListener("scenographist:new-scene", listener);
  return { opened, stop: () => window.removeEventListener("scenographist:new-scene", listener) };
}
const destination = () => screen.getByTestId("brief-destination");
const startButton = () => screen.getByTestId("button-start-breakdown") as HTMLButtonElement;
const longBrief = "A bare black-box stage for a two-hander with one table and two chairs.";

it("keeps typing open while projects load, blocks click and ⌘↵ alike, then starts in the most recent project", async () => {
  const api = serveProjects();
  let release!: () => void;
  api.gate = new Promise<void>((r) => (release = r));
  api.answer = [{ id: "p1", title: "Orbital Opera" }, { id: "p2", title: "Mirror pavilion" }];
  const { opened, stop } = recordOpens();
  renderDashboard();
  const brief = (await screen.findByTestId("input-brief")) as HTMLTextAreaElement;
  fireEvent.change(brief, { target: { value: longBrief } });
  expect(destination().dataset.state).toBe("loading");
  expect(destination().textContent).toContain("Loading projects · no project assumed");
  expect(screen.queryByRole("combobox", { name: "Project" })).toBeNull();
  expect(startButton().disabled).toBe(true);
  expect(screen.getByTestId("brief-start-reason").textContent).toBe(
    "Start is unavailable until the project list loads and a project is chosen. Your text is kept.",
  );
  expect(brief.getAttribute("aria-describedby")).toBe("brief-start-reason");
  fireEvent.click(startButton());
  fireEvent.keyDown(brief, { key: "Enter", ctrlKey: true });
  expect(opened).toHaveLength(0);
  expect(screen.queryByTestId("brief-price")).toBeNull();

  release();
  await waitFor(() => expect(destination().dataset.state).toBe("chosen"));
  expect((screen.getByRole("combobox", { name: "Project" }) as HTMLSelectElement).value).toBe("p1");
  expect(destination().textContent).toContain("most recent");
  expect(brief.value).toBe(longBrief);
  expect(screen.queryByTestId("brief-start-reason")).toBeNull();
  fireEvent.keyDown(brief, { key: "Enter", ctrlKey: true });
  await waitFor(() => expect(opened).toHaveLength(1));
  expect(opened[0]).toMatchObject({ projectId: "p1", startBreakdown: true });
  expect(opened[0]).not.toHaveProperty("newProject");
  expect(api.posts).toEqual([]);
  stop();
});

it("picks no project after a load failure, and Retry or R reloads in place without losing the brief", async () => {
  const api = serveProjects();
  api.answer = "fail";
  const { opened, stop } = recordOpens();
  renderDashboard();
  const brief = (await screen.findByTestId("input-brief")) as HTMLTextAreaElement;
  fireEvent.change(brief, { target: { value: longBrief } });
  await waitFor(() => expect(destination().dataset.state).toBe("failed"));
  expect(within(destination()).getByRole("alert").textContent).toContain("Couldn't load projects");
  expect(screen.queryByRole("combobox", { name: "Project" })).toBeNull();
  expect(screen.queryByTestId("input-new-project-name")).toBeNull();
  expect(startButton().textContent).toContain("Start breakdown");
  expect(startButton().disabled).toBe(true);
  expect(screen.getByTestId("brief-start-reason").textContent).toBe("Start needs a project. Retry, then choose one. Your text is kept.");
  fireEvent.click(startButton());
  fireEvent.keyDown(brief, { key: "Enter", metaKey: true });
  expect(opened).toHaveLength(0);

  // R retries; still failing, still no project.
  const before = api.gets;
  key("r");
  await waitFor(() => expect(api.gets).toBe(before + 1));
  await waitFor(() => expect(destination().dataset.state).toBe("failed"));
  // The Retry button reloads in place.
  api.answer = [{ id: "p9", title: "Skyline terrace lounge" }];
  fireEvent.click(within(destination()).getByRole("button", { name: "Retry" }));
  await waitFor(() => expect(destination().dataset.state).toBe("chosen"));
  expect(brief.value).toBe(longBrief);
  fireEvent.click(startButton());
  await waitFor(() => expect(opened).toHaveLength(1));
  expect(opened[0]).toMatchObject({ projectId: "p9" });
  expect(api.posts).toEqual([]);
  stop();
});

it("names a new project only after the list is confirmed empty, and needs a name to start", async () => {
  const api = serveProjects();
  const { opened, stop } = recordOpens();
  renderDashboard();
  const brief = (await screen.findByTestId("input-brief")) as HTMLTextAreaElement;
  const name = (await screen.findByTestId("input-new-project-name")) as HTMLInputElement;
  expect(destination().textContent).toContain("No projects yet · confirmed");
  fireEvent.change(brief, { target: { value: "Harbour light exhibition, three rooms" } });
  expect(name.value).toBe("Harbour light exhibition, three rooms");
  expect(startButton().textContent).toContain("Create project and start");
  fireEvent.change(name, { target: { value: "  " } });
  expect(startButton().disabled).toBe(true);
  expect(screen.getByTestId("brief-start-reason").textContent).toContain("Name the new project before starting.");
  fireEvent.change(name, { target: { value: "Harbour light" } });
  fireEvent.change(brief, { target: { value: "Harbour light exhibition, three rooms, one way" } });
  expect(name.value).toBe("Harbour light"); // an edited name no longer follows the brief
  fireEvent.keyDown(brief, { key: "Enter", ctrlKey: true });
  await waitFor(() => expect(opened).toHaveLength(1));
  expect(opened[0]).toMatchObject({ newProject: { title: "Harbour light", category: "stage-design" } });
  expect(opened[0]).not.toHaveProperty("projectId");
  // Naming is not creating: the New scene flow creates it when it first sends.
  expect(api.posts).toEqual([]);
  stop();
});

it("keeps an explicit project when the list reloads, and asks again when it was removed", async () => {
  const api = serveProjects();
  api.answer = [{ id: "p1", title: "Orbital Opera" }, { id: "p2", title: "Mirror pavilion" }];
  const { opened, stop } = recordOpens();
  const client = new QueryClient({ defaultOptions: { queries: { queryFn: getQueryFn({ on401: "throw" }), retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <Dashboard />
    </QueryClientProvider>,
  );
  const select = (await screen.findByRole("combobox", { name: "Project" })) as HTMLSelectElement;
  fireEvent.change(select, { target: { value: "p2" } });
  expect(destination().textContent).toContain("chosen");
  // A reload that puts another project first keeps the explicit pick.
  api.answer = [{ id: "p3", title: "Derelict freighter" }, { id: "p1", title: "Orbital Opera" }, { id: "p2", title: "Mirror pavilion" }];
  await act(() => client.invalidateQueries({ queryKey: ["/api/projects"] }));
  await waitFor(() => expect(within(screen.getByRole("combobox", { name: "Project" })).getAllByRole("option")).toHaveLength(3));
  expect((screen.getByRole("combobox", { name: "Project" }) as HTMLSelectElement).value).toBe("p2");
  // The chosen project goes away: no silent swap, Start waits for a new pick.
  api.answer = [{ id: "p3", title: "Derelict freighter" }, { id: "p1", title: "Orbital Opera" }];
  await act(() => client.invalidateQueries({ queryKey: ["/api/projects"] }));
  await waitFor(() => expect(destination().dataset.state).toBe("reselect"));
  expect((screen.getByRole("combobox", { name: "Project" }) as HTMLSelectElement).value).toBe("");
  const brief = screen.getByTestId("input-brief");
  fireEvent.change(brief, { target: { value: longBrief } });
  expect(startButton().disabled).toBe(true);
  expect(screen.getByTestId("brief-start-reason").textContent).toContain("The project you chose is no longer available. Choose again.");
  fireEvent.keyDown(brief, { key: "Enter", ctrlKey: true });
  expect(opened).toHaveLength(0);
  fireEvent.change(screen.getByRole("combobox", { name: "Project" }), { target: { value: "p1" } });
  fireEvent.click(startButton());
  await waitFor(() => expect(opened).toHaveLength(1));
  expect(opened[0]).toMatchObject({ projectId: "p1" });
  stop();
});

it("opens one flow on a rapid double submit, by click or by ⌘↵, and P reaches the project line", async () => {
  const api = serveProjects();
  api.answer = [{ id: "p1", title: "Orbital Opera" }];
  const { opened, stop } = recordOpens();
  renderDashboard();
  await waitFor(() => expect(destination().dataset.state).toBe("chosen"));
  const brief = screen.getByTestId("input-brief");
  fireEvent.change(brief, { target: { value: longBrief } });
  fireEvent.click(startButton());
  fireEvent.click(startButton());
  fireEvent.keyDown(brief, { key: "Enter", ctrlKey: true });
  expect(opened).toHaveLength(1);
  await new Promise((r) => setTimeout(r, 350));
  fireEvent.keyDown(brief, { key: "Enter", ctrlKey: true });
  fireEvent.keyDown(brief, { key: "Enter", ctrlKey: true });
  expect(opened).toHaveLength(2);
  key("p");
  expect(document.activeElement).toBe(screen.getByRole("combobox", { name: "Project" }));
  stop();
});
