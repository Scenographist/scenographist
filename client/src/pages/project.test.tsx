// The project page (N2): its scenes first, and each part read alone.
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { DashboardScene } from "@shared/schema";
import { queryClient } from "@/lib/queryClient";
import App from "@/App";

globalThis.ResizeObserver ??= class {
  observe() {}
  unobserve() {}
  disconnect() {}
} as unknown as typeof ResizeObserver;
Element.prototype.scrollIntoView ??= () => {};

const at = (day: number) => `2026-12-${String(day).padStart(2, "0")}T10:00:00.000Z`;
const scene = (id: string, projectId: string, day: number, over: Partial<DashboardScene> = {}): DashboardScene => ({
  id, projectId, title: `Scene ${id}`, discipline: "stage", footprint: { width: 20, depth: 15, height: 6 }, objectCount: 6,
  latestTake: null, stage: "blockout", latestReview: null, handoffFormats: [], updatedAt: at(day), ...over,
});
const file = (n: number) => ({ id: String(n).repeat(64), projectId: "p1", name: `Plan ${n}.pdf`, contentType: "application/pdf", size: 1024, createdAt: at(n), url: `/api/projects/p1/files/${n}` });
const chat = (id: string, title: string, day: number) => ({ id, projectId: "p1", title, createdAt: at(1), updatedAt: at(day) });
const down = () => Response.json({ error: "Synthetic outage" }, { status: 503 });

let answers: Record<string, unknown>;
function open(path: string, over: Record<string, unknown> = {}) {
  answers = {
    "/api/auth/user": { id: "u1", email: "project@example.test", firstName: "Sam", lastName: "Fixture", subscriptionTier: "concept" },
    "/api/projects": [{ id: "p1", title: "Gallery study", category: "stage-design", chatType: "concept", status: "draft", updatedAt: at(1) }],
    "/api/projects/p1": { id: "p1", title: "Gallery study", category: "stage-design", chatType: "concept" },
    ...over,
  };
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
    const answer = answers[new URL(String(input), "http://project.test").pathname] ?? [];
    return typeof answer === "function" ? answer() : Response.json(answer);
  }));
  window.history.replaceState(null, "", path);
  render(<App />);
}
const href = (name: string | RegExp, scope: { getByRole: typeof screen.getByRole } = screen) => scope.getByRole("link", { name }).getAttribute("href");

beforeEach(() => {
  vi.stubGlobal("matchMedia", (query: string) => ({ matches: false, media: query, onchange: null, addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {}, dispatchEvent: () => false }));
});
afterEach(() => {
  cleanup();
  queryClient.clear();
  vi.unstubAllGlobals();
  window.localStorage.clear();
  window.sessionStorage.clear();
  window.history.replaceState(null, "", "/");
});

it("lists the project's own scenes, newest first, each with a way into the Studio", async () => {
  open("/projects/p1", {
    "/api/dashboard/scenes": [
      scene("old", "p1", 2, { latestTake: "Take 3", handoffFormats: ["usd"], review: { state: "in_review", decision: "approved", decidedBy: "Ana", decidedAt: at(2), note: null, openPins: 0, outOfDatePins: 0 } as DashboardScene["review"] }),
      scene("new", "p1", 9),
      scene("away", "p2", 12),
    ],
  });
  await screen.findByRole("heading", { level: 2, name: "Scenes · 2" });
  expect(screen.getByRole("heading", { level: 1, name: "Gallery study" })).toBeTruthy();
  expect(screen.getAllByTestId(/^project-scene-/).map((card) => card.dataset.testid)).toEqual(["project-scene-new", "project-scene-old"]);
  expect(href("Resume Scene new")).toBe("/studio/new");
  const old = within(screen.getByTestId("project-scene-old"));
  expect(href("Open Scene old", old)).toBe("/studio/old");
  expect(old.getByText("Take 3")).toBeTruthy();
  expect(old.getByText(/^Approved by Ana, .*A review link is open$/)).toBeTruthy();
  expect(old.getByText("usd")).toBeTruthy();
  expect(within(screen.getByTestId("project-scene-new")).getByText("No take saved yet")).toBeTruthy();
  expect(screen.queryByText(/Scene away/)).toBeNull();
});

it("says a project has no scenes only once the list is read, and where the others are", async () => {
  let release!: (answer: Response) => void;
  open("/projects/p1", { "/api/dashboard/scenes": () => new Promise<Response>((done) => { release = done; }) });
  await screen.findByText("Reading scenes…");
  expect(screen.queryByText("No scenes in this project")).toBeNull();
  await act(async () => release(Response.json([scene("a", "p2", 3), scene("b", "p3", 5)])));
  const empty = within(await screen.findByTestId("project-empty"));
  expect(empty.getByText("Your 2 scenes are in other projects.")).toBeTruthy();
  expect(empty.getByRole("button", { name: "+ New scene here" })).toBeTruthy();
  expect(href("All projects", empty)).toBe("/projects");
  expect(href("Resume Scene b", empty)).toBe("/studio/b");
});

it("does not believe an earlier empty list before it is read again", async () => {
  queryClient.setQueryData(["/api/dashboard/scenes"], []);
  let release!: (answer: Response) => void;
  open("/projects/p1", { "/api/dashboard/scenes": () => new Promise<Response>((done) => { release = done; }) });
  await screen.findByText("Reading scenes…");
  expect(screen.queryByTestId("project-empty")).toBeNull();
  await act(async () => release(Response.json([scene("a", "p1", 3)])));
  expect(await screen.findByTestId("project-scene-a")).toBeTruthy();
});

it("a part that cannot be read says why, hides no other and can be retried", async () => {
  open("/projects/p1", {
    "/api/dashboard/scenes": down,
    "/api/projects/p1/files": [1, 2, 3, 4, 5].map(file),
    "/api/projects/p1/chats": [chat("c1", "Ring truss", 4)],
  });
  expect((await screen.findByRole("alert")).textContent).toContain("Your scenes could not be read. Synthetic outage");
  expect(screen.queryByText("No scenes in this project")).toBeNull();
  await screen.findByRole("heading", { level: 2, name: "Files · 5" });
  // The newest three, then the way to the rest.
  expect(screen.getAllByRole("link", { name: /^Plan/ }).map((a) => a.textContent!.slice(0, 10))).toEqual(["Plan 5.pdf", "Plan 4.pdf", "Plan 3.pdf"]);
  expect(href(/^2 more/)).toBe("/files?project=p1");
  expect(href(/^Ring truss/)).toBe("/projects/p1/conversations?chat=c1");

  answers["/api/dashboard/scenes"] = [scene("a", "p1", 3)];
  fireEvent.click(screen.getByRole("button", { name: "Retry reading scenes" }));
  expect(await screen.findByTestId("project-scene-a")).toBeTruthy();
  expect(document.activeElement).toBe(screen.getByRole("heading", { level: 2, name: "Scenes · 1" }));
});

it("keeps every other tool of the project one step away", async () => {
  open("/projects/p1");
  await screen.findByRole("heading", { level: 1, name: "Gallery study" });
  expect(href("Open conversations")).toBe("/projects/p1/conversations");
  expect(href("Add files")).toBe("/files?project=p1");
  expect(href("Tasks")).toBe("/tasks?project=p1");
  expect(href("Estimates")).toBe("/projects/p1/estimates");
  // One in the top bar and one in the page: a screen shows only one of them.
  expect(screen.getAllByRole("button", { name: "Share" })).toHaveLength(2);
  expect(screen.getByRole("button", { name: "Project options" })).toBeTruthy();
  fireEvent.click(screen.getByRole("link", { name: "Instructions" }));
  expect(await screen.findByRole("dialog", { name: "Edit Project" })).toBeTruthy();
});

it.each([
  ["the one its link names", "?chat=c1", "First ideas"],
  ["the newest when that one is gone", "?chat=gone", "Ring truss"],
])("conversations open %s", async (_, search, title) => {
  const says = (text: string) => [{ id: `m-${text}`, projectId: "p1", chatId: "c", role: "user", content: `Said in ${text}`, createdAt: at(1) }];
  open(`/projects/p1/conversations${search}`, {
    "/api/projects/p1/chats": [chat("c2", "Ring truss", 9), chat("c1", "First ideas", 4)],
    "/api/chats/c1/messages": says("First ideas"),
    "/api/chats/c2/messages": says("Ring truss"),
  });
  expect(await screen.findByText(`Said in ${title}`)).toBeTruthy();
  expect(href("Back to project")).toBe("/projects/p1");
});

it("tasks opened from a project show only its tasks, and a project that is gone narrows nothing", async () => {
  const task = (id: string, projectId?: string) => ({ id, title: `Task ${id}`, status: "todo", priority: "low", tags: [], projectId });
  const tasks = { "/api/tasks": [task("mine", "p1"), task("other", "p2"), task("loose")] };
  open("/tasks?project=p1", tasks);
  expect(await screen.findByText("Task mine")).toBeTruthy();
  expect(href("Gallery study", within(screen.getByRole("main")))).toBe("/projects/p1");
  expect(screen.queryByText("Task other")).toBeNull();
  expect(screen.queryByText("Task loose")).toBeNull();
  fireEvent.click(screen.getByRole("link", { name: "Show all tasks" }));
  expect(await screen.findByText("Task other")).toBeTruthy();
  act(() => window.history.pushState(null, "", "/tasks?project=gone"));
  await waitFor(() => expect(screen.getByText("Task loose")).toBeTruthy());
  expect(screen.queryByText(/^Only tasks of/)).toBeNull();
});
