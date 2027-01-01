// The Studio home's two long lists, read a page at a time (#1089), against the
// server's own rule for pages (shared/paging.ts). Synthetic data only.
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider, onlineManager } from "@tanstack/react-query";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ItemDialogs, openRename } from "@/components/lists/item-dialogs";
import { Toaster } from "@/components/ui/toaster";
import { getQueryFn } from "@/lib/queryClient";
import { readCursor, takePage } from "@shared/paging";
import type { DashboardScene, ProjectListItem } from "@shared/schema";
import Dashboard from "./dashboard";

globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} } as unknown as typeof ResizeObserver;
Element.prototype.scrollIntoView ??= () => {};

const at = (n: number) => new Date(Date.UTC(2026, 11, 1) + n * 60_000).toISOString();
/** Project 0 is the oldest. */
const project = (n: number, over: Partial<ProjectListItem> = {}) => ({
  id: `p${n}`, title: `Hall ${n}`, sceneCount: 1, lastScene: { title: `Room ${n}`, footprint: { width: 12, depth: 8, height: 4 } },
  category: "stage-design", chatType: "concept", status: "active", createdAt: at(0), updatedAt: at(n), ...over,
} as ProjectListItem);
const scene = (n: number, over: Partial<DashboardScene> = {}): DashboardScene => ({
  id: `s${n}`, projectId: `p${n}`, title: `Room ${n}`, discipline: "stage", footprint: { width: 12, depth: 8, height: 4 }, objectCount: 2, latestTake: null,
  revision: 1, stage: "blockout", latestReview: null, handoffFormats: [], updatedAt: at(n), ...over,
});
const PROJECTS = "/api/projects", SCENES = "/api/dashboard/scenes";
type Rows = { projects: ProjectListItem[]; scenes: DashboardScene[] };
let rows: Rows, asked: string[], before: (url: string) => void | Response | Promise<void | Response>, sent: [string, unknown][];
const lists = () => asked.filter((url) => url.startsWith(PROJECTS) || url.startsWith(SCENES));
function page<T extends ProjectListItem | DashboardScene>(all: T[], query: URLSearchParams) {
  const found = all.filter((row) => row.title.toLowerCase().includes((query.get("q") ?? "").toLowerCase())
    && ["category", "status", "discipline", "stage"].every((name) => !query.has(name) || row[name as keyof T] === query.get(name)));
  const cursor = query.get("cursor");
  return { ...takePage(found.map((row): (ProjectListItem | DashboardScene) & { at: string } => ({ ...row, at: row.updatedAt })), Number(query.get("limit")), cursor ? readCursor(cursor) : null), formats: ["glTF"] };
}
beforeEach(() => {
  localStorage.clear();
  window.history.replaceState(null, "", "/dashboard");
  rows = { projects: Array.from({ length: 60 }, (_, n) => project(n)), scenes: Array.from({ length: 60 }, (_, n) => scene(n)) };
  asked = []; sent = []; before = () => {};
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
    asked.push(url);
    const early = await before(url);
    if (early) return early;
    const { pathname, searchParams } = new URL(url, "http://home.test");
    const id = /^\/api\/projects\/(\w+)$/.exec(pathname)?.[1];
    if (id && init?.method === "PATCH") {
      const change = JSON.parse(String(init.body));
      sent.push([id, change]);
      rows.projects = rows.projects.map((p) => (p.id === id ? { ...p, ...change, updatedAt: at(1000 + sent.length) } : p));
      return Response.json({});
    }
    if (id) return Response.json(rows.projects.find((p) => p.id === id));
    if (pathname === PROJECTS) return Response.json(searchParams.has("limit") ? page(rows.projects, searchParams) : rows.projects);
    if (pathname === SCENES) return Response.json(page(rows.scenes, searchParams));
    if (pathname === "/api/auth/user") return Response.json({ id: "account-pages", email: "pages@example.test" });
    if (pathname === "/api/dashboard/needs-you") return Response.json({ reviews: null, comments: null, failedJobs: { count: 0, scenes: [] } });
    return new Response("not found", { status: 404 });
  }));
});
afterEach(() => {
  cleanup();
  onlineManager.setOnline(true);
  localStorage.clear();
  vi.unstubAllGlobals();
});
const client = () => new QueryClient({ defaultOptions: { queries: { queryFn: getQueryFn({ on401: "throw" }), retry: false } } });
const show = (address = "/dashboard", queries = client()) => {
  window.history.replaceState(null, "", address);
  return render(<QueryClientProvider client={queries}><Dashboard /><ItemDialogs /><Toaster /></QueryClientProvider>);
};
const gallery = () => within(screen.getByTestId("home-projects"));
const titles = () => gallery().queryAllByRole("listitem").map((item) => within(item).getByRole("heading").textContent);
const first = async () => { await screen.findByTestId("resume"); await waitFor(() => expect(titles().length).toBeGreaterThan(0)); };
const more = (what = "projects") => screen.getByRole("button", { name: `Show more ${what}` });
const halls = (from: number, count: number) => Array.from({ length: count }, (_, i) => `Hall ${from - i}`);
const pause = (ms: number) => act(() => new Promise((r) => setTimeout(r, ms)));

it("opens with one page of each list, and every count is of the whole list", async () => {
  show();
  await first();
  await pause(300);
  expect(lists().sort()).toEqual([`${SCENES}?limit=24`, `${PROJECTS}?limit=24`]);
  expect(screen.getByTestId("scenes-status").textContent).toMatch(/^60 scenes/);
  expect(gallery().getByRole("heading", { name: "Projects · 60" })).toBeTruthy();
  expect(titles()).toEqual(halls(59, 6));
  expect(screen.getByText("All scenes (60)")).toBeTruthy();
  expect(screen.getByTestId("scene-count").textContent).toBe("60 of 60 scenes");
  // The formats come beside the page, for scenes that are not on it.
  expect(screen.getByRole("option", { name: "glTF" })).toBeTruthy();
});

it("Show more adds a page, keeps the rows and the focus, and says how many of how many", async () => {
  show("/dashboard?show=projects");
  await first();
  expect(screen.getByTestId("projects-shown").textContent).toBe("24 of 60 projects shown");
  expect(gallery().getByTestId("projects-total").textContent).toBe("60 projects");
  let go!: () => void;
  before = (url) => url.includes("cursor") ? new Promise<void>((resolve) => { go = resolve; }) : undefined;
  const button = more();
  button.focus();
  fireEvent.click(button);
  fireEvent.click(button);
  await waitFor(() => expect(button.getAttribute("aria-disabled")).toBe("true"));
  expect(titles()).toEqual(halls(59, 24));
  await act(async () => go());
  await waitFor(() => expect(titles()).toEqual(halls(59, 48)));
  expect(document.activeElement).toBe(button);
  expect(screen.getByTestId("projects-shown").textContent).toBe("48 of 60 projects shown");
  before = () => {};
  fireEvent.click(button);
  await waitFor(() => expect(titles()).toEqual(halls(59, 60)));
  // The button went with the last page; what it leaves is beside it.
  expect(screen.getByTestId("projects-shown").textContent).toBe("All 60 projects are shown");
  expect(document.activeElement).toBe(screen.getByTestId("projects-shown"));
  expect(gallery().getByTestId("projects-total").textContent).toBe("60 projects · 60 scenes");
  expect(lists().filter((url) => url.startsWith(PROJECTS))).toHaveLength(3);
});

it("a scene edited between two pages is neither repeated nor lost", async () => {
  show("/dashboard?show=scenes");
  await first();
  const cards = () => screen.getAllByTestId(/^scene-card-/).map((card) => card.dataset.testid!.slice("scene-card-".length));
  // s5 is on the last page and moves to the front; s50, already here, goes back to the end.
  rows.scenes = rows.scenes.map((s) => (s.id === "s5" ? { ...s, updatedAt: at(500) } : s.id === "s50" ? { ...s, updatedAt: at(-1) } : s));
  fireEvent.click(more("scenes"));
  await waitFor(() => expect(cards()).toHaveLength(48));
  fireEvent.click(more("scenes"));
  // At the end the count does not add up, so the list is read again and says that one is left.
  await waitFor(() => expect(screen.getByTestId("scenes-shown").textContent).toBe("59 of 60 scenes shown"));
  fireEvent.click(more("scenes"));
  await waitFor(() => expect(cards()).toHaveLength(60));
  expect(new Set(cards()).size).toBe(60);
  expect(cards()[0]).toBe("s5");
  expect(cards()[59]).toBe("s50");
  expect(within(screen.getByTestId("resume")).getByText("Room 5")).toBeTruthy();
});

it("a scene deleted elsewhere between two pages corrects the count and goes", async () => {
  show("/dashboard?show=scenes");
  await first();
  rows.scenes = rows.scenes.filter((s) => s.id !== "s55");
  fireEvent.click(more("scenes"));
  await waitFor(() => expect(screen.getByTestId("scenes-shown").textContent).toBe("48 of 59 scenes shown"));
  expect(screen.queryByTestId("scene-card-s55")).toBeNull();
});

it("when the rows cannot be read again after Show more, they stay, with the focus, and Retry corrects them", async () => {
  show("/dashboard?show=scenes");
  await first();
  rows.scenes = rows.scenes.filter((s) => s.id !== "s55");
  before = (url) => url === `${SCENES}?limit=48` ? Response.json({ error: "Synthetic outage" }, { status: 503 }) : undefined;
  const button = more("scenes");
  button.focus();
  fireEvent.click(button);
  const failed = within(await screen.findByTestId("scenes-failed"));
  expect(failed.getByRole("alert").textContent).toContain("Your scenes could not be read. Synthetic outage What is shown may be out of date.");
  expect(screen.getAllByTestId(/^scene-card-/)).toHaveLength(48);
  expect(screen.getByTestId("resume")).toBeTruthy();
  expect(screen.getByTestId("recent-scenes")).toBeTruthy();
  expect(document.activeElement).toBe(button);
  // The next page follows what is really there, so that is read first; when it fails again nothing goes.
  fireEvent.click(button);
  expect(await screen.findByText(/^More scenes could not be read\./)).toBeTruthy();
  expect(screen.getAllByTestId(/^scene-card-/)).toHaveLength(48);
  expect(document.activeElement).toBe(button);
  before = () => {};
  fireEvent.click(failed.getByRole("button", { name: "Retry reading scenes" }));
  await waitFor(() => expect(screen.queryByTestId("scenes-failed")).toBeNull());
  expect(screen.queryByTestId("scene-card-s55")).toBeNull();
  expect(screen.getByTestId("scenes-shown").textContent).toContain("48 of 59 scenes shown");
  expect(document.activeElement).toBe(screen.getByRole("heading", { level: 1 }));
});

it("a page whose rows were all deleted meanwhile leads on to the next one", async () => {
  show("/dashboard?show=projects");
  await first();
  let empty = true;
  before = (url) => {
    if (!url.includes("cursor") || !empty) return;
    empty = false;
    const next = page(rows.projects, new URL(url, "http://home.test").searchParams);
    rows.projects = rows.projects.filter((p) => !next.items.some((gone) => gone.id === p.id));
    return Response.json({ ...next, items: [] });
  };
  fireEvent.click(more());
  await waitFor(() => expect(titles()).toHaveLength(36));
  expect(titles().slice(24)).toEqual(halls(11, 12));
});

it("a next page that fails keeps what is shown, and Retry goes on from there", async () => {
  show("/dashboard?show=projects");
  await first();
  before = (url) => url.includes("cursor") ? Response.json({ error: "Synthetic outage" }, { status: 503 }) : undefined;
  const button = more();
  button.focus();
  fireEvent.click(button);
  expect((await gallery().findByRole("alert")).textContent).toBe("More projects could not be read. Synthetic outage What is shown stays.");
  expect(titles()).toHaveLength(24);
  expect(document.activeElement).toBe(button);
  expect(button.textContent).toBe("Retry");
  before = () => {};
  fireEvent.click(button);
  await waitFor(() => expect(titles()).toEqual(halls(59, 48)));
  expect(gallery().queryByRole("alert")).toBeNull();
  expect(document.activeElement).toBe(button);
});

it("offline, Show more waits and says so, and goes on with the connection", async () => {
  show("/dashboard?show=projects");
  await first();
  act(() => onlineManager.setOnline(false));
  fireEvent.click(more());
  await waitFor(() => expect(screen.getByTestId("projects-shown").textContent).toBe("24 of 60 projects shown · more are read when there is a connection"));
  act(() => onlineManager.setOnline(true));
  await waitFor(() => expect(titles()).toHaveLength(48));
});

it("asks the server once typing stops, and an older answer never replaces a newer one", async () => {
  show("/dashboard?show=projects");
  await first();
  asked = [];
  const search = gallery().getByRole("searchbox");
  for (const text of ["h", "ha", "hall 5"]) fireEvent.change(search, { target: { value: text } });
  expect(titles()).toHaveLength(24);
  let late!: () => void;
  before = (url) => url.endsWith("q=hall+5") ? new Promise<void>((resolve) => { late = resolve; }) : undefined;
  await waitFor(() => expect(lists()).toEqual([`${PROJECTS}?limit=24&q=hall+5`]));
  // The rows of before stay until there is an answer.
  expect(titles()).toHaveLength(24);
  fireEvent.change(search, { target: { value: "hall 12" } });
  await waitFor(() => expect(titles()).toEqual(["Hall 12"]));
  await act(async () => late());
  await pause(30);
  expect(titles()).toEqual(["Hall 12"]);
  expect(gallery().getByTestId("projects-total").textContent).toBe("1 of 60 projects · 1 scene");
  expect(lists()).toHaveLength(2);
  // Without words nothing waits: all of them are here.
  fireEvent.change(search, { target: { value: "" } });
  expect(titles()).toHaveLength(24);
});

it("a search finds what no page has shown, in pages of its own", async () => {
  rows.scenes = rows.scenes.map((s, n) => ({ ...s, title: n % 2 ? s.title : `Foyer ${n}` }));
  show("/dashboard?show=scenes");
  await first();
  fireEvent.change(screen.getByRole("searchbox", { name: "Search scenes by name" }), { target: { value: "foyer" } });
  await waitFor(() => expect(screen.getByTestId("scenes-shown").textContent).toBe("24 of 30 matching scenes shown"));
  expect(screen.getByTestId("scene-count").textContent).toBe("30 of 60 scenes");
  expect(screen.getByText("· filtered, 30 found")).toBeTruthy();
  fireEvent.click(more("scenes"));
  await waitFor(() => expect(screen.getByTestId("scenes-shown").textContent).toBe("All 30 matching scenes are shown"));
  // The page above still speaks of all scenes.
  expect(screen.getByTestId("scenes-status").textContent).toMatch(/^60 scenes/);
});

it("a search that fails says so and is read again; a filter that finds nothing is no first visit", async () => {
  show("/dashboard?show=scenes");
  await first();
  before = (url) => url.includes("stage=lit") ? Response.json({ error: "Synthetic outage" }, { status: 503 }) : undefined;
  fireEvent.change(screen.getByLabelText("Filter by stage"), { target: { value: "lit" } });
  const all = within(screen.getByTestId("all-scenes"));
  expect((await all.findByRole("alert")).textContent).toContain("Your matching scenes could not be read. Synthetic outage");
  before = () => {};
  const retry = all.getByRole("button", { name: "Retry reading matching scenes" });
  retry.focus();
  fireEvent.click(retry);
  expect(await all.findByText("No scenes match these filters.")).toBeTruthy();
  expect(document.activeElement?.id).toBe("home-scenes");
  expect(screen.queryByTestId("first-run")).toBeNull();
  expect(screen.getByTestId("resume")).toBeTruthy();
});

it("after a rename, the rows that are shown are read again in one request, and stay", async () => {
  show("/dashboard?show=projects");
  await first();
  fireEvent.click(more());
  await waitFor(() => expect(titles()).toHaveLength(48));
  asked = [];
  act(() => openRename({ kind: "project", id: "p30", title: "Hall 30" }));
  fireEvent.change(await screen.findByLabelText("Name"), { target: { value: "River hall" } });
  fireEvent.click(screen.getByRole("button", { name: "Save name" }));
  await waitFor(() => expect(titles()[0]).toBe("River hall"));
  expect(titles()).toHaveLength(48);
  expect(lists().filter((url) => url.startsWith(`${PROJECTS}?`))).toEqual([`${PROJECTS}?limit=48`]);
});

it("opening the page again asks for one page, however many were shown", async () => {
  const queries = client();
  const left = show("/dashboard?show=projects", queries);
  await first();
  fireEvent.click(more());
  await waitFor(() => expect(titles()).toHaveLength(48));
  left.unmount();
  asked = [];
  show("/dashboard?show=projects", queries);
  expect(titles()).toEqual(halls(59, 24));
  await first();
  expect(lists().sort()).toEqual([`${SCENES}?limit=24`, `${PROJECTS}?limit=24`]);
  fireEvent.click(more());
  await waitFor(() => expect(titles()).toEqual(halls(59, 48)));
});

it("a visit has the whole list of projects read anew by whatever needs it next, and asks for nothing itself", async () => {
  const queries = client();
  queries.setQueryData([PROJECTS], [project(1)]);
  show("/dashboard", queries);
  await first();
  expect(queries.getQueryState([PROJECTS])?.isInvalidated).toBe(true);
  expect(asked).not.toContain(PROJECTS);
});

it("the next page of one account never shows for another", async () => {
  const queries = client();
  show("/dashboard?show=projects", queries);
  await first();
  let go!: () => void;
  const stopped = new Promise<void>((resolve) => { go = resolve; });
  const theirs = page(rows.projects, new URLSearchParams({ limit: "24" }));
  before = async (url) => { if (url.includes("cursor")) { await stopped; return Response.json({ ...theirs, items: [project(99, { title: "Private hall" })] }); } };
  fireEvent.click(more());
  await waitFor(() => expect(go).toBeTruthy());
  rows = { projects: [project(1, { title: "Own hall" })], scenes: [] };
  act(() => { queries.setQueryData(["/api/auth/user"], { id: "account-other", email: "other@example.test" }); });
  await waitFor(() => expect(titles()).toEqual(["Own hall"]));
  await act(async () => go());
  await pause(30);
  expect(titles()).toEqual(["Own hall"]);
});

it("Mark completed and Mark active change a project from its card, by the server's status", async () => {
  show("/dashboard?show=projects");
  await first();
  const press = async (title: string, name: string) => {
    const menu = gallery().getByRole("button", { name: `Actions for ${title}` });
    menu.focus();
    fireEvent.keyDown(menu, { key: "Enter" });
    fireEvent.click(await screen.findByRole("menuitem", { name }));
  };
  await press("Hall 59", "Mark completed");
  await waitFor(() => expect(gallery().getByTestId("home-project-p59").textContent).toContain("Completed"));
  expect(screen.getByText("Marked completed")).toBeTruthy();
  fireEvent.change(gallery().getByLabelText("Filter by status"), { target: { value: "completed" } });
  await waitFor(() => expect(titles()).toEqual(["Hall 59"]));
  await press("Hall 59", "Mark active");
  expect(await gallery().findByText("No projects match these filters.")).toBeTruthy();
  expect(sent).toEqual([["p59", { status: "completed" }], ["p59", { status: "active" }]]);
  // Its card went with the filter; the heading of the list has the focus.
  await waitFor(() => expect(document.activeElement?.id).toBe("home-projects"));
  before = (url) => url.endsWith("/p58") ? Response.json({ error: "Synthetic outage" }, { status: 503 }) : undefined;
  fireEvent.click(gallery().getByRole("button", { name: /^Clear/ }));
  await press("Hall 58", "Mark completed");
  expect(await screen.findByText("The status was not changed")).toBeTruthy();
  expect(gallery().getByTestId("home-project-p58").textContent).toContain("Active");
});

it("a project with nothing in it goes back to draft, and one with a message to active", async () => {
  const none = { sceneCount: 0, lastScene: null };
  rows.projects = [project(1, { ...none, status: "draft" }), project(0, { ...none, lastMessage: "A dark hall" })];
  show("/dashboard?show=projects");
  await first();
  for (const [id, title, back, label] of [["p1", "Hall 1", "Mark draft", "Draft"], ["p0", "Hall 0", "Mark active", "Active"]]) {
    for (const [name, status] of [["Mark completed", "Completed"], [back, label]]) {
      fireEvent.keyDown(gallery().getByRole("button", { name: `Actions for ${title}` }), { key: "Enter" });
      fireEvent.click(await screen.findByRole("menuitem", { name }));
      await waitFor(() => expect(gallery().getByTestId(`home-project-${id}`).textContent).toContain(status));
    }
  }
  expect(sent.map(([, change]) => change)).toEqual([{ status: "completed" }, { status: "draft" }, { status: "completed" }, { status: "active" }]);
});

it("Resume names its project also when that is not among the newest", async () => {
  rows.scenes = [scene(1, { projectId: "p1", updatedAt: at(900) })];
  show();
  await waitFor(() => expect(screen.getByTestId("resume-place").textContent).toBe("Hall 1 · revision 1"));
  expect(asked.filter((url) => url === `${PROJECTS}/p1`)).toHaveLength(1);
});

it("the brief reads the whole list only to choose from it, or to find the draft's own project", async () => {
  show();
  await first();
  expect(asked).not.toContain(PROJECTS);
  fireEvent.click(screen.getByRole("button", { name: /^More brief options/ }));
  const select = await screen.findByRole("combobox", { name: "Project" });
  await waitFor(() => expect(within(select).getAllByRole("option")).toHaveLength(60));
  fireEvent.change(select, { target: { value: "p0" } });
  fireEvent.change(screen.getByTestId("input-brief"), { target: { value: "A dark gallery." } });
  cleanup();
  asked = [];
  // The draft's project is older than the first page, and is not taken for a deleted one.
  show();
  await first();
  await waitFor(() => expect(asked).toContain(PROJECTS));
  await waitFor(() => expect(screen.getByTestId("brief-destination").dataset.state).toBe("chosen"));
  expect(screen.getByRole("combobox", { name: "Project", hidden: true })).toHaveProperty("value", "p0");
});
