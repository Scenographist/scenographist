// The Studio home's own parts: the start row on the one kept draft, the
// projects, what waits, and each part read alone. dashboard.test.tsx has the rest.
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ItemDialogs, openDelete } from "@/components/lists/item-dialogs";
import { NewSceneSheet, type NewSceneInput } from "@/components/new-scene/new-scene-sheet";
import { readKeptBrief } from "@/lib/kept-brief";
import { getQueryFn } from "@/lib/queryClient";
import { handleShortcut } from "@/lib/shortcuts";
import type { ListedSession } from "@shared/session-api";
import type { DashboardScene, NeedsYou, ProjectListItem } from "@shared/schema";
import { answerPaged } from "@/test/paged-answer";
import Dashboard from "./dashboard";

globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} } as unknown as typeof ResizeObserver;
Element.prototype.scrollIntoView ??= () => {};

const project = (id: string, title: string, over: Partial<ProjectListItem> = {}): ProjectListItem => ({
  id, title, sceneCount: 1, lastScene: { title: "Gallery A", footprint: { width: 12, depth: 8, height: 4 } },
  category: "stage-design", chatType: "concept", status: "active", createdAt: "2026-12-01T10:00:00.000Z", updatedAt: new Date().toISOString(), ...over,
} as ProjectListItem);
const scene: DashboardScene = {
  id: "s1", projectId: "p1", title: "Gallery A", discipline: "stage", footprint: { width: 12, depth: 8, height: 4 }, objectCount: 2, latestTake: "Take 2",
  revision: 27, stage: "blockout", latestReview: null, handoffFormats: [], updatedAt: new Date().toISOString(),
};
const nothing: NeedsYou = { reviews: null, comments: null, failedJobs: { count: 0, scenes: [] } };
const session = (over: Partial<ListedSession>): ListedSession => ({
  id: "session-1", projectId: "p1", sceneId: "s1", origin: "new", title: "The reveal", state: "active", createdAt: "2026-12-01T10:00:00.000Z",
  lastActiveAt: "2026-12-01T10:00:00.000Z", waiting: true, projectTitle: "Gallery study", sceneTitle: "Gallery A", sceneDeleted: false, parent: null, ...over,
});
const down = () => Response.json({ error: "Synthetic outage" }, { status: 503 });

let answers: Record<string, () => Response | Promise<Response>>, asked: string[], opened: NewSceneInput[];
const onOpen = (e: Event) => opened.push((e as CustomEvent<NewSceneInput>).detail);
beforeEach(() => {
  localStorage.clear();
  window.history.replaceState(null, "", "/dashboard");
  asked = []; opened = [];
  answers = {
    "/api/auth/user": () => Response.json({ id: "account-home", email: "home@example.test" }),
    "/api/dashboard/scenes": () => Response.json([scene]),
    "/api/projects": () => Response.json([project("p1", "Gallery study", { sceneCount: 2 })]),
    "/api/dashboard/needs-you": () => Response.json(nothing),
    "/api/usage/scenes": () => Response.json({ available: false, unit: null, rows: [] }),
    "/api/sessions?limit=3": () => Response.json({ items: [], counts: { active: 0, archived: 0 }, next: null }),
    "/api/assets": () => Response.json({ key: "users/account-home/plan.png" }),
  };
  vi.stubGlobal("fetch", vi.fn(async (url: string) => { asked.push(url); return answerPaged(url, (path) => answers[path]?.() ?? new Response("not found", { status: 404 })); }));
  window.addEventListener("scenographist:new-scene", onOpen);
});
afterEach(() => {
  window.removeEventListener("scenographist:new-scene", onOpen);
  cleanup();
  localStorage.clear();
  vi.unstubAllGlobals();
});
const client = () => new QueryClient({ defaultOptions: { queries: { queryFn: getQueryFn({ on401: "throw" }), retry: false } } });
const show = (with_: React.ReactNode = null, queries = client()) =>
  render(<QueryClientProvider client={queries}><Dashboard />{with_}</QueryClientProvider>);
const row = async () => within(await screen.findByTestId("start-row"));
const settled = () => screen.findByTestId("resume");

it("Continue, Voice and Draw open New scene with the words of the one kept draft, in its project", async () => {
  show();
  await settled();
  await screen.findByTestId("home-project-p1");
  const box = (await row()).getByRole("textbox", { name: "Describe a new scene" });
  fireEvent.change(box, { target: { value: "A dark gallery." } });
  expect(readKeptBrief("account-home")).toMatchObject({ brief: "A dark gallery.", open: false });
  expect(screen.getByTestId("start-kept").textContent).toMatch(/^Draft kept .+ this device$/);
  // The full box holds the same text.
  expect(screen.getByTestId("input-brief")).toHaveProperty("value", "A dark gallery.");
  for (const press of [
    async () => fireEvent.click((await row()).getByRole("button", { name: /^Continue/ })),
    () => fireEvent.keyDown(box, { key: "Enter" }),
    async () => fireEvent.click((await row()).getByRole("button", { name: "Voice" })),
    async () => fireEvent.click((await row()).getByRole("button", { name: "Draw" })),
  ]) {
    await press();
    await act(() => new Promise((r) => setTimeout(r, 310)));
  }
  const words = { projectId: "p1", brief: "A dark gallery.", discipline: "stage" };
  expect(opened).toMatchObject([words, words, { ...words, speak: true }, { ...words, sketch: true }]);
  // The form opens where the person left off, not on the review.
  for (const one of opened) expect(one).not.toHaveProperty("startBreakdown");
  // A new line, and a word still being composed, go nowhere.
  fireEvent.keyDown(box, { key: "Enter", shiftKey: true });
  fireEvent.keyDown(box, { key: "Enter", isComposing: true });
  expect(opened).toHaveLength(4);
});

it("the New scene form goes on with the row's words, and the row follows it", async () => {
  show(<NewSceneSheet />);
  await settled();
  const box = (await row()).getByRole("textbox", { name: "Describe a new scene" });
  fireEvent.change(box, { target: { value: "A dark gallery." } });
  fireEvent.click((await row()).getByRole("button", { name: /^Continue/ }));
  const brief = await within(await screen.findByRole("dialog", { name: "New scene" })).findByLabelText("Brief");
  expect(brief).toHaveProperty("value", "A dark gallery.");
  fireEvent.change(brief, { target: { value: "A dark gallery with one lit opening." } });
  await waitFor(() => expect(box).toHaveProperty("value", "A dark gallery with one lit opening."));
  expect(readKeptBrief("account-home")?.brief).toBe("A dark gallery with one lit opening.");
});

it("Attach adds the picture to the same draft, and it can be taken off again", async () => {
  show();
  await settled();
  fireEvent.change(screen.getByTestId("input-reference"), { target: { files: [new File(["x"], "plan.png", { type: "image/png" })] } });
  expect(await (await row()).findByText("plan.png")).toBeTruthy();
  expect((await row()).getByRole("button", { name: "Attach · 1" })).toBeTruthy();
  expect(readKeptBrief("account-home")?.references).toMatchObject([{ name: "plan.png" }]);
  fireEvent.click((await row()).getByRole("button", { name: /^Continue/ }));
  expect(opened[0]).toMatchObject({ referenceKeys: ["users/account-home/plan.png"] });
  fireEvent.click((await row()).getByRole("button", { name: "Remove plan.png" }));
  expect(readKeptBrief("account-home")).toBeNull();
});

it("More brief options shows the full box in the row's place, and Close brief brings the row back", async () => {
  show();
  await settled();
  fireEvent.change((await row()).getByRole("textbox"), { target: { value: "A dark gallery." } });
  fireEvent.click(screen.getByRole("button", { name: /^More brief options/ }));
  expect(screen.queryByTestId("start-row")).toBeNull();
  const full = within(screen.getByRole("region", { name: "Brief" }));
  expect(full.getByRole("textbox", { name: "Brief" })).toHaveProperty("value", "A dark gallery.");
  expect(await full.findByText("Saved draft and experience details")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: /^Close brief/ }));
  expect((await row()).getByRole("textbox")).toHaveProperty("value", "A dark gallery.");
});

it("Resume names the project, the revision and what waits in that scene", async () => {
  answers["/api/dashboard/needs-you"] = () => Response.json({
    reviews: { count: 3, scenes: [{ sceneId: "s1", title: "Gallery A", count: 1 }, { sceneId: "other", title: "Other", count: 2 }] },
    comments: { count: 2, scenes: [{ sceneId: "s1", title: "Gallery A", count: 2 }] }, decisions: null, failedJobs: { count: 0, scenes: [] },
    items: [{ id: "review:1", kind: "review", text: "Take 2 is awaiting a decision", sceneId: "s1", sceneTitle: "Gallery A", at: scene.updatedAt, target: "review", href: "/studio/s1?review=1" }],
  });
  answers["/api/sessions?limit=3"] = () => Response.json({ items: [session({ id: "elsewhere", sceneId: "other", title: "Not this scene" }), session({})], counts: { active: 2, archived: 0 }, next: null });
  show();
  const resume = within(await settled());
  await waitFor(() => expect(resume.getByTestId("resume-place").textContent).toBe("Gallery study · revision 27"));
  await waitFor(() => expect(resume.getByTestId("resume-waiting").textContent)
    .toBe("Waiting for you: 1 proposal in “The reveal” · 1 review link awaiting a decision · 2 unresolved comments"));
  expect(resume.getByRole("link", { name: "1 proposal in “The reveal”" }).getAttribute("href")).toBe("/studio/s1?session=session-1");
  expect(screen.getByRole("region", { name: "Needs you" })).toBeTruthy();
});

it("says nothing waits only where it was asked, and shows no Needs you on the page for it", async () => {
  delete scene.revision;
  try {
    show();
    const resume = within(await settled());
    await waitFor(() => expect(resume.getByTestId("resume-place").textContent).toBe("Gallery study"));
    expect(resume.queryByTestId("resume-waiting")).toBeNull();
    expect(screen.getByTestId("scene-options").contains(await screen.findByLabelText("Needs you"))).toBe(true);
  } finally { scene.revision = 27; }
});

it("shows the newest projects with their scenes, last change, kind and last scene to scale, and the way to all", async () => {
  answers["/api/projects"] = () => Response.json([
    project("p1", "Gallery study", { sceneCount: 2 }), project("p2", "Depot retrospective", { sceneCount: 0, lastScene: null }),
    ...Array.from({ length: 6 }, (_, i) => project(`q${i}`, `Project ${i}`)),
  ]);
  show();
  const projects = within(await screen.findByRole("region", { name: "Projects · 8" }));
  expect(projects.getAllByRole("listitem")).toHaveLength(6);
  expect(projects.getByRole("link", { name: "All projects" }).getAttribute("href")).toBe("/dashboard?show=projects");
  const card = within(projects.getByTestId("home-project-p1"));
  expect(card.getByRole("link", { name: "Gallery study" }).getAttribute("href")).toBe("/projects/p1");
  expect(card.getByText("2 scenes · changed just now")).toBeTruthy();
  expect(card.getByText("Stage Design")).toBeTruthy();
  expect(card.getByRole("img", { name: "Floor of Gallery A: 12.0 m by 8.0 m" })).toBeTruthy();
  expect(card.getByRole("button", { name: "Actions for Gallery study" })).toBeTruthy();
  const empty = within(projects.getByTestId("home-project-p2"));
  expect(empty.getByText(/^No scenes yet · changed/)).toBeTruthy();
  expect(empty.queryByRole("img")).toBeNull();
});

const many = () => [
  project("p1", "Gallery study", { sceneCount: 2 }), project("p2", "Depot retrospective", { category: "architecture-concept", status: "draft", sceneCount: 0, lastScene: null }),
  ...Array.from({ length: 6 }, (_, i) => project(`q${i}`, `Project ${i}`, { status: "completed" })),
];
const gallery = async (heading = "Projects · 8") => within(await screen.findByRole("region", { name: heading }));

it("All projects opens every project in the same place, in the order it was read, and Show fewer brings the six back", async () => {
  answers["/api/projects"] = () => Response.json(many());
  show();
  const projects = await gallery();
  expect(projects.queryByRole("searchbox")).toBeNull();
  fireEvent.click(projects.getByRole("link", { name: "All projects" }));
  expect(window.location.search).toBe("?show=projects");
  expect(projects.getAllByRole("listitem").map((item) => within(item).getByRole("heading").textContent)).toEqual(many().map((p) => p.title));
  expect(document.activeElement).toBe(projects.getByRole("heading", { name: "Projects · 8" }));
  expect(projects.getByTestId("projects-total").textContent).toBe("8 projects · 8 scenes");
  // The fuller card also says the status, the kind of project and the size.
  const card = projects.getByTestId("home-project-p1");
  expect(card.textContent).toContain("Stage Design · Active · Concept");
  expect(card.textContent).toContain("Last scene: Gallery A, 12.0 m × 8.0 m");
  expect(asked.filter((url) => url === "/api/projects?limit=24")).toHaveLength(1);
  fireEvent.click(projects.getByRole("link", { name: "Show fewer projects" }));
  expect(window.location.search).toBe("");
  expect(projects.getAllByRole("listitem")).toHaveLength(6);
  expect(document.activeElement).toBe(projects.getByRole("heading", { name: "Projects · 8" }));
});

it("?show=projects opens on the Projects heading, with search, both filters, both layouts and X", async () => {
  answers["/api/projects"] = () => Response.json(many());
  window.history.replaceState(null, "", "/dashboard?show=projects");
  show();
  await settled();
  const projects = await gallery();
  // Not on Resume, which has the focus otherwise.
  expect(document.activeElement).toBe(projects.getByRole("heading", { name: "Projects · 8" }));
  const names = () => projects.queryAllByRole("listitem").map((item) => within(item).getByRole("heading").textContent);
  const search = projects.getByRole("searchbox", { name: "Search projects" });
  fireEvent.change(search, { target: { value: " GALLERY " } });
  await waitFor(() => expect(names()).toEqual(["Gallery study"]));
  expect(projects.getByTestId("projects-total").textContent).toBe("1 of 8 projects · 2 scenes");
  fireEvent.change(projects.getByLabelText("Filter by status"), { target: { value: "draft" } });
  expect(await projects.findByText("No projects match “GALLERY” and these filters.")).toBeTruthy();
  expect(names()).toEqual([]);
  act(() => handleShortcut(new KeyboardEvent("keydown", { key: "x" })));
  expect(names()).toHaveLength(8);
  expect(search).toHaveProperty("value", "");
  fireEvent.change(projects.getByLabelText("Filter by category"), { target: { value: "architecture-concept" } });
  await waitFor(() => expect(names()).toEqual(["Depot retrospective"]));
  fireEvent.click(projects.getByRole("button", { name: /^Clear/ }));
  expect(names()).toHaveLength(8);
  expect(document.activeElement).toBe(projects.getByRole("heading", { name: "Projects · 8" }));
  fireEvent.click(projects.getByRole("button", { name: "List view" }));
  expect(projects.getByRole("button", { name: "List view" }).getAttribute("aria-pressed")).toBe("true");
  expect(projects.queryByRole("img")).toBeNull();
  expect(names()).toHaveLength(8);
  expect(projects.getByRole("button", { name: "Actions for Gallery study" })).toBeTruthy();
  fireEvent.click(projects.getByRole("button", { name: "New project · free" }));
  expect(opened).toEqual([{ newProject: { title: "New project", category: "stage-design" } }]);
});

it("changes between all projects and all scenes, with one of the long lists open at a time", async () => {
  answers["/api/projects"] = () => Response.json(many());
  window.history.replaceState(null, "", "/dashboard?show=projects");
  show();
  await settled();
  const projects = await gallery();
  const scenes = screen.getByTestId("all-scenes") as HTMLDetailsElement;
  expect(scenes.open).toBe(false);
  fireEvent.click(projects.getByRole("link", { name: "All scenes" }));
  expect(window.location.search).toBe("?show=scenes");
  expect(scenes.open).toBe(true);
  expect(document.activeElement).toBe(scenes.querySelector("summary"));
  expect(projects.getAllByRole("listitem")).toHaveLength(6);
  fireEvent.click(projects.getByRole("link", { name: "All projects" }));
  expect(scenes.open).toBe(false);
  expect(projects.getAllByRole("listitem")).toHaveLength(8);
});

it("a scene list that fails and comes back does not take the focus from where the person went on", async () => {
  window.history.replaceState(null, "", "/dashboard?show=scenes");
  const queries = client();
  show(null, queries);
  await settled();
  expect(document.activeElement).toBe(screen.getByTestId("all-scenes").querySelector("summary"));
  const box = (await row()).getByRole("textbox");
  box.focus();
  answers["/api/dashboard/scenes"] = down;
  await act(() => queries.refetchQueries({ queryKey: ["/api/dashboard/scenes"] }));
  expect(await screen.findByTestId("scenes-failed")).toBeTruthy();
  answers["/api/dashboard/scenes"] = () => Response.json([scene]);
  await act(() => queries.refetchQueries({ queryKey: ["/api/dashboard/scenes"] }));
  await settled();
  expect(document.activeElement).toBe(box);
});

it.each(["types", "scrolls"])("a scene list that arrives late leaves the page to the person who already %s", async (what) => {
  let answer!: (response: Response) => void;
  answers["/api/dashboard/scenes"] = () => new Promise<Response>((resolve) => { answer = resolve; });
  window.history.replaceState(null, "", "/dashboard?show=scenes");
  const up = vi.spyOn(Element.prototype, "scrollIntoView");
  const queries = client();
  // Signed in before the page opens, as in the app.
  queries.setQueryData(["/api/auth/user"], { id: "account-home", email: "home@example.test" });
  show(null, queries);
  const box = (await row()).getByRole("textbox");
  expect(screen.getByRole("status", { name: "Loading scenes" })).toBeTruthy();
  if (what === "types") {
    box.focus();
    fireEvent.keyDown(box, { key: "A" });
    fireEvent.change(box, { target: { value: "A" } });
  } else fireEvent.wheel(box);
  await act(async () => answer(Response.json([scene])));
  await settled();
  const heading = screen.getByTestId("all-scenes").querySelector("summary");
  expect(document.activeElement).not.toBe(heading);
  if (what === "types") expect(document.activeElement).toBe(box);
  expect(up.mock.contexts).not.toContain(heading);
  up.mockRestore();
});

it.each(["Retry", "R"])("%s on ?show=scenes asks for the scenes again, so their heading takes the focus", async (how) => {
  answers["/api/dashboard/scenes"] = down;
  window.history.replaceState(null, "", "/dashboard?show=scenes");
  show();
  const retry = within(await screen.findByTestId("scenes-failed")).getByRole("button", { name: /^Retry/ });
  answers["/api/dashboard/scenes"] = () => Response.json([scene]);
  fireEvent.keyDown(retry, { key: how === "R" ? "r" : "Enter" });
  if (how === "R") act(() => handleShortcut(new KeyboardEvent("keydown", { key: "r" })));
  else fireEvent.click(retry);
  await settled();
  expect(document.activeElement).toBe(screen.getByTestId("all-scenes").querySelector("summary"));
});

it("offers Show fewer projects only where fewer would show", async () => {
  answers["/api/projects"] = () => Response.json([project("p1", "Gallery study")]);
  window.history.replaceState(null, "", "/dashboard?show=projects");
  show();
  const projects = await gallery("Projects · 1");
  expect(projects.queryByRole("link", { name: "Show fewer projects" })).toBeNull();
  fireEvent.click(projects.getByRole("link", { name: "Hide search and filters" }));
  expect(window.location.search).toBe("");
  expect(projects.queryByRole("searchbox")).toBeNull();
  expect(document.activeElement).toBe(projects.getByRole("heading", { name: "Projects · 1" }));
});

it("a deleted project leaves the focus on the project list, not at the top of the page", async () => {
  answers["/api/projects"] = () => Response.json(many());
  answers["/api/projects/p2"] = () => new Response(null, { status: 204 });
  window.history.replaceState(null, "", "/dashboard?show=projects");
  show(<ItemDialogs />);
  await settled();
  const projects = await gallery();
  answers["/api/projects"] = () => Response.json(many().filter((p) => p.id !== "p2"));
  projects.getByRole("button", { name: "Actions for Depot retrospective" }).focus();
  openDelete({ kind: "project", id: "p2", title: "Depot retrospective", scenes: 0 });
  fireEvent.click(await screen.findByRole("button", { name: "Delete project" }));
  const heading = await screen.findByRole("heading", { name: "Projects · 7" });
  await waitFor(() => expect(document.activeElement).toBe(heading));
});

it("?show=projects says so when there is no project, or when they could not be read", async () => {
  window.history.replaceState(null, "", "/dashboard?show=projects");
  answers["/api/projects"] = down;
  show();
  const projects = await gallery("Projects");
  expect((await projects.findByRole("alert")).textContent).toContain("Your projects could not be read. Synthetic outage");
  expect(screen.getByTestId("all-scenes")).toBeTruthy();
  answers["/api/projects"] = () => Response.json([]);
  fireEvent.click(projects.getByRole("button", { name: "Retry reading projects" }));
  expect(await projects.findByText(/^No projects yet\./)).toBeTruthy();
  expect(projects.queryByRole("link", { name: /^(Show fewer|Hide|All projects)/ })).toBeNull();
  fireEvent.click(projects.getByRole("button", { name: "New scene · free" }));
  expect(opened).toEqual([{}]);
});

it("a first visit asks what to make, above the sample, blank and brief, and reviews the answer", async () => {
  answers["/api/dashboard/scenes"] = answers["/api/projects"] = () => Response.json([]);
  show();
  const question = await screen.findByRole("textbox", { name: "What do you want to make?" });
  expect(question.compareDocumentPosition(screen.getByTestId("start-sample")) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(screen.getByText("No projects yet. Your first scene makes one, and you can name it then.")).toBeTruthy();
  expect(screen.getByText("Free · 0 credits · Undo kept in Studio")).toBeTruthy();
  expect(document.body.textContent).not.toMatch(/token|Concept, the free plan|See plans/);
  const review = (await row()).getByRole("button", { name: /^Review brief · free/ });
  expect(review).toHaveProperty("disabled", true);
  fireEvent.change(question, { target: { value: "A dark gallery." } });
  // Enter is a new line in the larger box.
  fireEvent.keyDown(question, { key: "Enter" });
  expect(opened).toEqual([]);
  fireEvent.click(review);
  expect(opened).toMatchObject([{ brief: "A dark gallery.", startBreakdown: true, newProject: { title: "A dark gallery." } }]);
});

it.each([
  ["the projects failed", down],
  ["the projects are still read", () => new Promise<Response>(() => {})],
  ["there is a project", () => Response.json([project("p1", "Gallery study", { sceneCount: 0, lastScene: null })])],
])("with no scene it is no first visit while %s, and the starts stay", async (_when, projects) => {
  answers["/api/dashboard/scenes"] = () => Response.json([]);
  answers["/api/projects"] = projects;
  show();
  expect(await screen.findByTestId("start-sample")).toBeTruthy();
  await act(() => new Promise((r) => setTimeout(r, 20)));
  expect((await row()).getByRole("textbox", { name: "Describe a new scene" })).toBeTruthy();
  expect(screen.queryByText(/^No projects yet\. Your first/)).toBeNull();
});

it("an earlier empty list is read again before the page says there is nothing", async () => {
  const queries = client();
  queries.setQueryData(["/api/dashboard/scenes"], []);
  queries.setQueryData(["/api/projects"], []);
  show(null, queries);
  expect(screen.queryByTestId("first-run")).toBeNull();
  expect(screen.queryByText(/^No projects yet\. Your first/)).toBeNull();
  await settled();
  expect(screen.queryByTestId("first-run")).toBeNull();
});

it("each part that fails says so alone and is read again alone", async () => {
  answers["/api/projects"] = answers["/api/dashboard/needs-you"] = answers["/api/sessions?limit=3"] = down;
  show();
  expect(within(await settled()).getByRole("link", { name: /^Resume/ })).toBeTruthy();
  const projects = within(await screen.findByTestId("home-projects"));
  expect((await projects.findByRole("alert")).textContent).toContain("Your projects could not be read. Synthetic outage");
  expect(screen.getByText("Your waiting items could not be read. Synthetic outage")).toBeTruthy();
  expect(screen.getByTestId("all-scenes")).toBeTruthy();
  // The words can still go on: New scene reads the projects itself.
  fireEvent.click((await row()).getByRole("button", { name: /^Continue/ }));
  expect(opened).toEqual([{}]);
  answers["/api/projects"] = () => Response.json([project("p1", "Gallery study")]);
  const scenesRead = asked.filter((url) => url === "/api/dashboard/scenes?limit=24").length;
  fireEvent.click(projects.getByRole("button", { name: "Retry reading projects" }));
  expect(await projects.findByRole("link", { name: "Gallery study" })).toBeTruthy();
  expect(asked.filter((url) => url === "/api/dashboard/scenes?limit=24")).toHaveLength(scenesRead);
});

it("another account in the same tab never sees the projects of the one before", async () => {
  const queries = client();
  show(null, queries);
  await screen.findByRole("link", { name: "Gallery study" });
  answers["/api/projects"] = () => new Promise<Response>(() => {});
  act(() => { queries.setQueryData(["/api/auth/user"], { id: "account-other", email: "other@example.test" }); });
  await waitFor(() => expect(screen.queryByText("Gallery study")).toBeNull());
  expect(screen.getByText("Reading projects…")).toBeTruthy();
});

it("a failed scene list leaves the start row, what waits and the projects", async () => {
  answers["/api/dashboard/scenes"] = down;
  show();
  expect(await screen.findByTestId("scenes-failed")).toBeTruthy();
  expect(await screen.findByRole("link", { name: "Gallery study" })).toBeTruthy();
  expect((await row()).getByRole("button", { name: /^Continue/ })).toBeTruthy();
  expect(screen.queryByTestId("first-run")).toBeNull();
});

it("another account with nothing gets its first visit, also when the page was opened before", async () => {
  const queries = client();
  const first = show(null, queries);
  await settled();
  await screen.findByTestId("home-project-p1");
  first.unmount();
  show(null, queries);
  await settled();
  answers["/api/dashboard/scenes"] = answers["/api/projects"] = () => Response.json([]);
  act(() => {
    queries.setQueryData(["/api/auth/user"], { id: "account-other", email: "other@example.test" });
    // As the rail does beside this page.
    void queries.resetQueries({ queryKey: ["/api/dashboard/scenes"] });
  });
  expect(await screen.findByRole("textbox", { name: "What do you want to make?" })).toBeTruthy();
  expect(screen.getByTestId("start-sample")).toBeTruthy();
  expect(screen.queryByText(/^Reading (scenes|projects)…$/)).toBeNull();
});

it.each([["nothing waits", 0], ["something waits", 1]])("Retry of Needs you keeps the focus on its heading when %s", async (_when, count) => {
  let answer!: (response: Response) => void;
  answers["/api/dashboard/needs-you"] = down;
  show();
  await settled();
  const retry = await screen.findByRole("button", { name: "Retry reading waiting items" });
  answers["/api/dashboard/needs-you"] = () => new Promise<Response>((resolve) => { answer = resolve; });
  retry.focus();
  fireEvent.click(retry);
  const heading = screen.getByRole("heading", { name: "Needs you" });
  expect(await screen.findByText("Reading waiting items…")).toBeTruthy();
  expect(document.activeElement).toBe(heading);
  await act(async () => answer(Response.json({ ...nothing, failedJobs: { count, scenes: [] } })));
  expect(await screen.findByTestId("needs-jobs")).toHaveProperty("textContent", `Jobs failed${count}`);
  expect(heading.isConnected).toBe(true);
  expect(document.activeElement).toBe(heading);
});

it("a later read that fails keeps what was read, and says so only where something is shown", async () => {
  const queries = client();
  queries.setQueryData(["/api/dashboard/needs-you"], { ...nothing, failedJobs: { count: 1, scenes: [{ sceneId: "s1", title: "Gallery A", count: 1 }] } });
  queries.setQueryData(["/api/projects"], []);
  answers["/api/dashboard/needs-you"] = answers["/api/projects"] = down;
  show(null, queries);
  await settled();
  const needs = within(screen.getByRole("region", { name: "Needs you" }));
  expect((await needs.findByRole("alert")).textContent).toContain("What is shown may be out of date.");
  expect(needs.getByRole("link", { name: "Gallery A · 1" })).toBeTruthy();
  const projects = within(screen.getByTestId("home-projects"));
  expect((await projects.findByRole("alert")).textContent).not.toContain("What is shown");
  expect(projects.getByRole("link", { name: "All projects" })).toBeTruthy();
  // Also when the empty list was read on this page.
  answers["/api/projects"] = () => Response.json([]);
  fireEvent.click(projects.getByRole("button", { name: "Retry reading projects" }));
  expect(await projects.findByText(/^No projects yet\./)).toBeTruthy();
  answers["/api/projects"] = down;
  await act(() => queries.refetchQueries({ queryKey: ["/api/projects"] }));
  expect((await projects.findByRole("alert")).textContent).not.toContain("What is shown");
  expect(projects.getByRole("link", { name: "All projects" })).toBeTruthy();
});

it("a first visit says why its brief cannot be reviewed yet", async () => {
  answers["/api/dashboard/scenes"] = answers["/api/projects"] = () => Response.json([]);
  show();
  const question = await screen.findByRole("textbox", { name: "What do you want to make?" });
  expect(screen.queryByTestId("start-blocked")).toBeNull();
  fireEvent.change(question, { target: { value: "A hall" } });
  expect(screen.queryByTestId("start-blocked")).toBeNull();
  fireEvent.click(screen.getByTestId("button-from-brief"));
  fireEvent.change(screen.getByTestId("input-new-project-name"), { target: { value: "" } });
  fireEvent.click(screen.getByTestId("button-from-brief"));
  const why = (await row()).getByText("Name the new project first. The name field is under From brief, below.");
  const review = (await row()).getByRole("button", { name: /^Review brief · free/ });
  expect(review).toHaveProperty("disabled", true);
  expect(review.getAttribute("aria-describedby")).toBe(why.id);
  expect((await row()).getByRole("textbox").getAttribute("aria-describedby")).toBe(why.id);
});
