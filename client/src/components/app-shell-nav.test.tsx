// Focused shell (#149): rail, breadcrumb workspace chooser, More and Commands,
// against synthetic users and empty fixture responses only.
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { onlineManager } from "@tanstack/react-query";
import { queryClient } from "@/lib/queryClient";
import App from "@/App";
import { CommandPalette } from "@/components/command-palette";
import { registerCommandSource } from "@/lib/command-sources";
import { registerShortcut } from "@/lib/shortcuts";
import { answerPaged } from "@/test/paged-answer";

globalThis.ResizeObserver ??= class {
  observe() {}
  unobserve() {}
  disconnect() {}
} as unknown as typeof ResizeObserver;
Element.prototype.scrollIntoView ??= () => {};

const user = { id: "user-shell", email: "shell@example.test", firstName: "Sam", lastName: "Fixture", subscriptionTier: "concept" };
function serve(me: object, scenes: object[] = []) {
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
    const url = new URL(String(input), "http://shell.test");
    if (url.pathname === "/api/auth/user") return Response.json(me);
    if (url.pathname === "/api/stripe/products") return Response.json({ data: [] });
    if (url.pathname === "/api/dashboard/scene-titles") return Response.json(scenes);
    if (url.pathname === "/api/usage/scenes") return Response.json({ scenes: [] });
    return answerPaged(String(input), () => Response.json([]));
  }));
}
const open = (path: string) => {
  window.history.replaceState(null, "", path);
  return render(<App />);
};

// App loads Studio on first use. Load it once here, so that no test's wait
// includes compiling it: on a busy machine that alone can take longer than the wait.
beforeAll(() => import("@/pages/studio"), 60_000);
beforeEach(() => {
  vi.stubGlobal("matchMedia", (query: string) => ({ matches: false, media: query, onchange: null, addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {}, dispatchEvent: () => false }));
});
afterEach(() => {
  cleanup();
  queryClient.clear();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  onlineManager.setOnline(true);
  window.localStorage.clear();
  window.sessionStorage.clear();
  window.history.replaceState(null, "", "/");
});

describe("rail", () => {
  const names = (rail: HTMLElement) => within(rail).getAllByRole("link").filter((a) => a.getAttribute("data-testid") !== "link-logo")
    .map((a) => [a.querySelector("span")?.textContent, a.getAttribute("href")]);

  it("has Search, the pages, the returning user's last scene, sessions and the foot, in that order", async () => {
    window.localStorage.setItem("scenographist.shell.workspace", JSON.stringify({ account: user.id, id: "studio", href: "/studio/scene-7" }));
    // Its name is not known while the list of scenes cannot be read.
    answer({ "/api/dashboard/scene-titles": () => new Response("{}", { status: 503 }) });
    open("/files");
    const rail = await screen.findByRole("navigation", { name: "Primary" });
    expect(names(rail)).toEqual([
      ["Studio", "/dashboard"], ["New scene", "/projects/new"], ["Renders", "/queue"], ["Last open scene", "/studio/scene-7"], ["Files", "/files"],
      ["+ New session", "/sessions/new"], ["All sessions", "/sessions"], ["Help", "/help"], ["Settings", "/settings"],
    ]);
    expect(within(rail).getByRole("link", { name: "Files" }).getAttribute("aria-current")).toBe("page");
    expect(rail.querySelectorAll("[aria-current]")).toHaveLength(1);
    for (const gone of ["link-draw", "link-voice", "link-apps", "link-render-queue", "button-user-menu", "link-operations"]) expect(within(rail).queryByTestId(gone)).toBeNull();
    // No entry for a page that is not here yet.
    expect(rail.textContent).not.toContain("Knowledge");
    fireEvent.click(within(rail).getByRole("button", { name: "Search" }));
    expect(await screen.findByRole("dialog", { name: "Commands" })).toBeTruthy();
  });

  /** Answers by path; everything else is an empty list. */
  const answer = (answers: Record<string, () => Response | Promise<Response>>, me: object = user) => {
    const asked: string[] = [];
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
      const path = new URL(String(input), "http://shell.test").pathname;
      asked.push(path);
      return path === "/api/auth/user" ? Response.json(me) : answers[path]?.() ?? answerPaged(String(input), () => Response.json([]));
    }));
    return asked;
  };
  const jobs = (count: number, running: number) => () => Response.json(Array.from({ length: count }, (_, i) => ({ status: i < running ? "running" : "queued" })));

  it("names the last scene from the list Scenes shows, and asks for no list with no scene", async () => {
    window.localStorage.setItem("scenographist.shell.workspace", JSON.stringify({ account: user.id, id: "review", href: "/studio/scene-7?review=1" }));
    const asked = answer({ "/api/dashboard/scene-titles": () => Response.json([{ id: "scene-7", title: "Harbour light" }]) });
    open("/tasks");
    const row = await screen.findByTestId("link-active-workspace");
    await waitFor(() => expect(row.textContent).toBe("Harbour lightLast open scene · Review"));
    expect(row.getAttribute("href")).toBe("/studio/scene-7?review=1");
    expect(row.hasAttribute("aria-current")).toBe(false);
    // What the Studio read has its name too, but not after the scene was renamed from a list.
    act(() => void queryClient.setQueryData(["/api/scenes", "scene-7"], { title: "Old name" }));
    expect(row.textContent).toContain("Old name");
    act(() => void queryClient.invalidateQueries({ queryKey: ["/api/scenes", "scene-7"] }));
    await waitFor(() => expect(row.textContent).toContain("Harbour light"));
    cleanup();
    queryClient.clear();
    window.localStorage.clear();
    asked.length = 0;
    open("/tasks");
    await screen.findByTestId("rail-jobs");
    expect(screen.queryByTestId("link-active-workspace")).toBeNull();
    expect(asked).not.toContain("/api/dashboard/scene-titles");
  });

  it("drops the last scene once the list of scenes no longer has it, but not while the list loads or fails", async () => {
    window.localStorage.setItem("scenographist.shell.workspace", JSON.stringify({ account: user.id, id: "studio", href: "/studio/scene-7" }));
    let list = () => Promise.resolve(Response.json([{ id: "scene-7", title: "Harbour light" }]));
    answer({ "/api/dashboard/scene-titles": () => list() });
    open("/tasks");
    const row = () => screen.queryByTestId("link-active-workspace");
    const read = () => queryClient.invalidateQueries({ queryKey: ["/api/dashboard/scene-titles"] });
    await waitFor(() => expect(row()?.textContent).toContain("Harbour light"));
    // A list that is being read, or could not be, does not say that the scene is gone.
    let answered = (_: Response) => {};
    list = () => new Promise((done) => { answered = done; });
    const reading = read();
    await waitFor(() => expect(queryClient.isFetching({ queryKey: ["/api/dashboard/scene-titles"] })).toBe(1));
    expect(row()).toBeTruthy();
    answered(new Response("{}", { status: 503 }));
    await reading;
    expect(queryClient.getQueryState(["/api/dashboard/scene-titles"])?.status).toBe("error");
    expect(row()).toBeTruthy();
    // Deleted here: the list is read again while the rail stays. The scene is forgotten, so the next read does not bring its row back.
    list = () => Promise.resolve(Response.json([]));
    await read();
    await waitFor(() => expect(row()).toBeNull());
    expect(window.localStorage.getItem("scenographist.shell.workspace")).toBeNull();
    list = () => new Promise(() => {});
    void read();
    await new Promise((done) => setTimeout(done, 50));
    expect(row()).toBeNull();
    cleanup();
    queryClient.clear();
    window.localStorage.setItem("scenographist.shell.workspace", JSON.stringify({ account: user.id, id: "studio", href: "/studio/scene-7" }));
    // Deleted on another device: a new page load finds the remembered scene missing from the list.
    list = () => Promise.resolve(Response.json([{ id: "scene-8", title: "Other" }]));
    open("/files");
    await screen.findByTestId("rail-files");
    await waitFor(() => expect(queryClient.getQueryState(["/api/dashboard/scene-titles"])?.status).toBe("success"));
    await waitFor(() => expect(row()).toBeNull());
  });

  it("on the Studio home takes the last scene's name from the page of scenes there, and asks for the titles only without it", async () => {
    let items = [{ id: "scene-7", title: "Harbour light", updatedAt: "2026-12-01T10:00:00.000Z" }];
    const asked = answer({
      "/api/dashboard/scenes": () => Response.json({ items: items.map((s) => ({ ...s, projectId: "p", discipline: "stage", stage: "blockout", footprint: { width: 4, depth: 3, height: 2 }, objectCount: 0, latestTake: null, latestReview: null, handoffFormats: [] })), next: null, total: items.length, formats: [] }),
      "/api/projects": () => Response.json({ items: [], next: null, total: 0 }),
      "/api/dashboard/needs-you": () => Response.json({ reviews: null, comments: null, failedJobs: { count: 0, scenes: [] } }),
      "/api/usage/scenes": () => Response.json({ available: false, unit: null, rows: [] }),
      "/api/sessions": () => Response.json({ items: [], counts: { active: 0, archived: 0 }, next: null }),
      "/api/dashboard/scene-titles": () => Response.json([{ id: "scene-7", title: "Harbour light" }]),
    });
    for (const [elsewhere, titles] of [[false, 0], [true, 1]] as const) {
      window.localStorage.setItem("scenographist.shell.workspace", JSON.stringify({ account: user.id, id: "studio", href: "/studio/scene-7" }));
      if (elsewhere) items = [{ ...items[0], id: "scene-8", title: "Other" }];
      open("/dashboard");
      await screen.findByTestId("resume", {}, { timeout: 15_000 });
      await waitFor(() => expect(screen.getByTestId("link-active-workspace").textContent).toContain("Harbour light"));
      expect(asked.filter((path) => path === "/api/dashboard/scene-titles")).toHaveLength(titles);
      cleanup();
      queryClient.clear();
    }
  }, 30_000);

  it("does not go on saying that a job runs when Renders shows it finished", async () => {
    let status = "running";
    const group = () => ({ sceneId: "s1", title: "Lobby", summary: { objectsDone: 0, objectsTotal: 1, credits: null, elapsedMs: 0, progress: 0 }, jobs: [{ id: "job-1", kind: "object", objectId: "o", objectName: "Sofa", provider: "meshy", quality: "draft", status, progress: null, durationMs: null, cost: null, charge: { state: "none", credits: null, reason: null }, retryCost: null, superseded: false, supersededBy: null, error: null, createdAt: "2026-12-04T12:00:00Z", triangleCount: null }] });
    answer({
      "/api/generate/jobs": () => Response.json([{ status }]),
      "/api/jobs/tree": () => Response.json({ available: true, scenes: [group()], nextCursor: null, active: status === "running" }),
    });
    open("/queue");
    await waitFor(() => expect(screen.getByTestId("rail-jobs").textContent).toBe("Renders1 running"));
    // All job details stays closed, as a person finds it.
    await screen.findByText(/Sofa/, {}, { timeout: 15_000 });
    status = "succeeded";
    // The page's own timer, not one of the rail, finds out.
    await waitFor(() => expect(screen.getByTestId("rail-jobs").textContent).toBe("Renders"), { timeout: 8_000 });
  }, 30_000);

  it("goes on with this tab's scene when Operations was the last workspace", async () => {
    window.localStorage.setItem("scenographist.shell.workspace", JSON.stringify({ account: user.id, id: "operations", href: "/admin" }));
    window.sessionStorage.setItem("scenographist.shell.open-scene", JSON.stringify({ account: user.id, id: "scene-7" }));
    serve(user, [{ id: "scene-7", title: "Harbour light" }]);
    open("/tasks");
    expect((await screen.findByTestId("link-active-workspace")).getAttribute("href")).toBe("/studio/scene-7");
  });

  it("drops a scene deleted on another device also when an earlier search on the Studio home still has it", async () => {
    window.localStorage.setItem("scenographist.shell.workspace", JSON.stringify({ account: user.id, id: "studio", href: "/studio/scene-7" }));
    const row = (id: string, title: string) => ({ id, title, updatedAt: "2026-12-01T10:00:00.000Z", projectId: "p", discipline: "stage", stage: "blockout", footprint: { width: 4, depth: 3, height: 2 }, objectCount: 0, latestTake: null, latestReview: null, handoffFormats: [] });
    let items = [row("scene-7", "Harbour light"), row("scene-8", "Other")];
    const asked = answer({
      "/api/dashboard/scenes": () => Response.json({ items, next: null, total: items.length, formats: [] }),
      "/api/projects": () => Response.json({ items: [], next: null, total: 0 }),
      "/api/dashboard/needs-you": () => Response.json({ reviews: null, comments: null, failedJobs: { count: 0, scenes: [] } }),
      "/api/usage/scenes": () => Response.json({ available: false, unit: null, rows: [] }),
      "/api/sessions": () => Response.json({ items: [], counts: { active: 0, archived: 0 }, next: null }),
      "/api/dashboard/scene-titles": () => Response.json(items.map(({ id, title }) => ({ id, title }))),
    });
    open("/dashboard");
    await screen.findByTestId("resume", {}, { timeout: 15_000 });
    const search = screen.getByLabelText("Search scenes by name");
    fireEvent.change(search, { target: { value: "harbour" } });
    await waitFor(() => expect(asked.filter((path) => path === "/api/dashboard/scenes")).toHaveLength(2));
    fireEvent.change(search, { target: { value: "" } });
    items = [items[1]];
    await act(() => queryClient.invalidateQueries({ queryKey: ["/api/dashboard/scenes"] }));
    await waitFor(() => expect(screen.getByTestId("scenes-status").textContent).toMatch(/^1 scene /));
    await waitFor(() => expect(screen.queryByTestId("link-active-workspace")).toBeNull());
  });

  it.each([[4, 2, "Renders2 running"], [50, 50, "Renders50+ running"], [3, 0, "Renders"]])("says what runs beside Renders: %i jobs, %i running", async (count, running, text) => {
    const asked = answer({ "/api/generate/jobs": jobs(count, running) });
    open("/tasks");
    await waitFor(() => expect(asked).toContain("/api/generate/jobs"));
    await waitFor(() => expect(screen.getByTestId("rail-jobs").textContent).toBe(text));
  });

  it("never says none run when the count could not be read, and reads it again when the tab is shown again", async () => {
    let fail = true;
    answer({ "/api/generate/jobs": () => fail ? new Response("{}", { status: 503 }) : jobs(2, 1)() });
    open("/tasks");
    await waitFor(() => expect(screen.getByTestId("rail-jobs").textContent).toBe("RendersCount unavailable"));
    fail = false;
    act(() => void window.dispatchEvent(new Event("visibilitychange")));
    await waitFor(() => expect(screen.getByTestId("rail-jobs").textContent).toBe("Renders1 running"));
  });

  it("asks nothing while it is closed", async () => {
    window.localStorage.setItem("scenographist.shell.workspace", JSON.stringify({ account: user.id, id: "studio", href: "/studio/scene-7" }));
    const asked = answer({});
    open("/tasks");
    fireEvent.click(await screen.findByTestId("button-sidebar-toggle-desktop"));
    await waitFor(() => expect(asked).toContain("/api/generate/jobs"));
    asked.length = 0;
    queryClient.removeQueries({ queryKey: ["/api/generate/jobs"] });
    act(() => void window.dispatchEvent(new Event("visibilitychange")));
    fireEvent.click(screen.getByTestId("link-logo"));
    await waitFor(() => expect(window.location.pathname).toBe("/dashboard"));
    expect(asked).not.toContain("/api/generate/jobs");
  });

  it("shows nothing another account read when the account changes in place", async () => {
    let running = 2, title = "Private session", hold = Promise.resolve();
    answer({
      "/api/generate/jobs": () => jobs(3, running)(),
      "/api/sessions": async () => { await hold; return Response.json({ items: [{ id: "s", title, origin: "session", projectId: "p", sceneId: "x", sceneTitle: "Private room", waiting: false }], total: 1 }); },
    });
    open("/tasks");
    await waitFor(() => expect(screen.getByTestId("rail-jobs").textContent).toBe("Renders2 running"));
    await screen.findByText("Private session");
    running = 0; title = "Own session"; hold = new Promise(() => {});
    act(() => void queryClient.setQueryData(["/api/auth/user"], { ...user, id: "user-other", email: "other@example.test" }));
    await waitFor(() => expect(screen.queryByText("Private session")).toBeNull());
    await waitFor(() => expect(screen.getByTestId("rail-jobs").textContent).toBe("Renders"));
  });

  it("on a phone is not there, and More holds the same rows in the same order", async () => {
    vi.stubGlobal("innerWidth", 390);
    window.localStorage.setItem("scenographist.shell.workspace", JSON.stringify({ account: user.id, id: "studio", href: "/studio/scene-7" }));
    const asked = answer({
      "/api/dashboard/scene-titles": () => Response.json([{ id: "scene-7", title: "Harbour light" }]),
      "/api/sessions": () => Response.json({ items: [{ id: "s", title: "The reveal", origin: "session", projectId: "p", sceneId: "scene-7", sceneTitle: "Harbour light", waiting: true }], total: 1 }),
    }, { ...user, isSuperAdmin: true });
    open("/tasks");
    const more = await screen.findByRole("button", { name: /^More: / });
    await waitFor(() => expect(screen.queryByRole("navigation", { name: "Primary" })).toBeNull());
    for (const path of ["/api/generate/jobs", "/api/dashboard/scene-titles"]) expect(asked).not.toContain(path);
    fireEvent.click(more);
    const panel = await screen.findByTestId("more-menu");
    await within(panel).findByText("The reveal");
    await within(panel).findByText("Harbour light");
    const rows = Array.from(panel.querySelectorAll("li")).map((row) => row.querySelector("a, button")?.querySelector("span")?.textContent);
    expect(rows).toEqual(["Search", "Studio", "New scene", "Renders", "Harbour light", "Files", "Knowledge", "+ New session", "The reveal", "All sessions", "Apps", "Tasks", "Notices", "Help", "Settings", "Operations", "Sign out"]);
    // The first row has the focus, and Search opens Commands and gives the focus back to More.
    await waitFor(() => expect(document.activeElement?.getAttribute("data-testid")).toBe("menu-commands"));
    fireEvent.click(within(panel).getByTestId("menu-commands"));
    expect(await screen.findByRole("dialog", { name: "Commands" })).toBeTruthy();
  });

  it("does not link to a scene another account had open", async () => {
    window.localStorage.setItem("scenographist.shell.workspace", JSON.stringify({ account: "user-other", id: "studio", href: "/studio/scene-9" }));
    serve(user);
    open("/tasks");
    const rail = await screen.findByRole("navigation", { name: "Primary" });
    expect(within(rail).queryByTestId("link-active-workspace")).toBeNull();
    expect(rail.innerHTML).not.toContain("scene-9");
  });

  it.each([404, 403])("forgets the last scene once Studio is told %i for it", async (status) => {
    window.localStorage.setItem("scenographist.shell.workspace", JSON.stringify({ account: user.id, id: "studio", href: "/studio/scene-7" }));
    window.sessionStorage.setItem("scenographist.shell.open-scene", JSON.stringify({ account: user.id, id: "scene-7" }));
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
      const path = new URL(String(input), "http://shell.test").pathname;
      if (path === "/api/auth/user") return Response.json(user);
      if (path.startsWith("/api/scenes/scene-7")) return Response.json({ error: "Not here" }, { status });
      if (path === "/api/dashboard/scene-titles") return Response.json([{ id: "scene-7", title: "Harbour light" }]);
      return answerPaged(String(input), () => Response.json([]));
    }));
    open("/tasks");
    fireEvent.click(await screen.findByTestId("link-active-workspace"));
    await waitFor(() => expect(window.location.pathname).toBe("/studio/scene-7"));
    await screen.findByRole("heading", { name: "You cannot open this scene" }, { timeout: 15_000 });
    await waitFor(() => expect(window.localStorage.getItem("scenographist.shell.workspace")).toBeNull());
    expect(window.sessionStorage.getItem("scenographist.shell.open-scene")).toBeNull();
    act(() => { fireEvent.keyDown(window, { key: "g" }); fireEvent.keyDown(window, { key: "c" }); });
    await waitFor(() => expect(window.location.pathname).toBe("/apps"));
    expect(screen.queryByTestId("link-active-workspace")).toBeNull();
    expect(screen.getByRole("navigation", { name: "Primary" }).innerHTML).not.toContain("scene-7");
  }, 20_000);

  it("keeps the last scene when it only could not be read this time", async () => {
    window.localStorage.setItem("scenographist.shell.workspace", JSON.stringify({ account: user.id, id: "studio", href: "/studio/scene-7" }));
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
      const path = new URL(String(input), "http://shell.test").pathname;
      if (path === "/api/auth/user") return Response.json(user);
      return path.startsWith("/api/scenes/scene-7") ? new Response("{}", { status: 503 }) : answerPaged(String(input), () => Response.json([]));
    }));
    open("/studio/scene-7");
    await waitFor(() => expect(queryClient.getQueryState(["/api/scenes", "scene-7"])?.error).toBeTruthy(), { timeout: 15_000 });
    expect(JSON.parse(window.localStorage.getItem("scenographist.shell.workspace")!).href).toBe("/studio/scene-7");
  }, 20_000);
});

describe("workspace chooser", () => {
  it("lists every workspace with its keys, says why Review and Operations are unavailable, and returns focus on Esc", async () => {
    serve(user);
    open("/dashboard");
    const trigger = await screen.findByRole("button", { name: /Switch workspace/ });
    expect(trigger.textContent).toBe("Workspace");
    fireEvent.click(trigger);
    const list = await screen.findByRole("navigation", { name: "Workspaces" });
    expect(within(list).getByRole("link", { name: /First project/ }).getAttribute("href")).toBe("/projects/new");
    expect(within(list).getByRole("link", { name: /Experience Studio/ }).getAttribute("href")).toBe("/dashboard");
    expect(within(list).getByRole("link", { name: /Connect/ }).textContent).toContain("G C");
    const review = within(list).getByRole("button", { name: /Review and installation/ });
    expect(review.getAttribute("aria-disabled")).toBe("true");
    expect(review.textContent).toContain("Open a scene first");
    const ops = within(list).getByTestId("workspace-operations-locked");
    expect(ops.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(ops);
    expect(ops.getAttribute("aria-expanded")).toBe("true");
    expect(screen.getByText(/Operations needs the Admin role/)).toBeTruthy();
    expect(screen.queryByTestId("link-operations")).toBeNull();
    expect(screen.queryByTestId("link-workspace-operations")).toBeNull();
    fireEvent.keyDown(document.activeElement!, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("navigation", { name: "Workspaces" })).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(trigger));
  });

  it("G then F opens First project from anywhere outside a field", async () => {
    serve(user);
    open("/files");
    await screen.findByRole("button", { name: /Switch workspace/ });
    act(() => {
      fireEvent.keyDown(window, { key: "g" });
      fireEvent.keyDown(window, { key: "f" });
    });
    // First project is /projects/new, which opens the New scene sheet over Scenes.
    expect(await screen.findByRole("dialog", { name: "New scene" })).toBeTruthy();
    expect(window.location.pathname).toBe("/dashboard");
  });

  it("S, the Studio row's key, keeps the open scene like the row does", async () => {
    serve(user);
    open("/studio/scene-7?review=1");
    await screen.findByRole("button", { name: /Switch workspace/ });
    act(() => {
      fireEvent.keyDown(window, { key: "s" });
    });
    await waitFor(() => expect(window.location.pathname).toBe("/studio/scene-7"));
    expect(window.location.search).toBe("");
  });

  it("gives an operator on Operations one link-operations (the rail) and a separate chooser row", async () => {
    serve({ ...user, isSuperAdmin: true });
    open("/admin");
    fireEvent.click(await screen.findByRole("button", { name: /Switch workspace/ }));
    const list = await screen.findByRole("navigation", { name: "Workspaces" });
    expect(screen.getAllByTestId("link-operations")).toHaveLength(1);
    expect(within(screen.getByRole("navigation", { name: "Primary" })).getByTestId("link-operations")).toBeTruthy();
    expect(within(list).getByTestId("link-workspace-operations").getAttribute("href")).toBe("/admin");
  });
});

describe("Connect", () => {
  it("is the current workspace, keeps the open scene for S and the chooser, and leaves the rail as the way back", async () => {
    window.localStorage.setItem("scenographist.shell.workspace", JSON.stringify({ account: user.id, id: "studio", href: "/studio/scene-7" }));
    window.sessionStorage.setItem("scenographist.shell.open-scene", JSON.stringify({ account: user.id, id: "scene-7" }));
    serve(user, [{ id: "scene-7", title: "Harbour light" }]);
    open("/apps");
    const trigger = await screen.findByRole("button", { name: "Workspace: Connect. Switch workspace" });
    expect(screen.getByTestId("link-active-workspace").getAttribute("href")).toBe("/studio/scene-7");
    fireEvent.click(trigger);
    const list = await screen.findByRole("navigation", { name: "Workspaces" });
    expect(within(list).getByTestId("link-workspace-connect").getAttribute("aria-current")).toBe("page");
    expect(within(list).getByTestId("link-workspace-connect").textContent).toContain("Current");
    expect(within(list).getByTestId("link-workspace-studio").getAttribute("href")).toBe("/studio/scene-7");
    expect(within(list).getByTestId("link-workspace-review").getAttribute("href")).toBe("/studio/scene-7?review=1");
    // The rail's last workspace is still the scene, not Connect.
    expect(JSON.parse(window.localStorage.getItem("scenographist.shell.workspace")!).href).toBe("/studio/scene-7");
  });

  it("does not offer a scene another account had open", async () => {
    window.sessionStorage.setItem("scenographist.shell.open-scene", JSON.stringify({ account: "user-other", id: "scene-9" }));
    serve(user);
    open("/apps");
    fireEvent.click(await screen.findByRole("button", { name: /Switch workspace/ }));
    const list = await screen.findByRole("navigation", { name: "Workspaces" });
    expect(within(list).getByTestId("link-workspace-studio").getAttribute("href")).toBe("/dashboard");
  });
});

describe("Projects", () => {
  it("has its own name in the breadcrumb, a way back and a command, and no new rail or More item", async () => {
    serve(user);
    open("/projects/project-1");
    expect((await screen.findByRole("button", { name: /Switch workspace/ })).textContent).toBe("Projects");
    expect(screen.getByRole("link", { name: "Back to Scenes" }).getAttribute("href")).toBe("/dashboard");
    expect(screen.getByTestId("link-scenes").hasAttribute("aria-current")).toBe(false);
    expect(within(screen.getByRole("navigation", { name: "Primary" })).queryByRole("link", { name: /Projects/ })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /^Open commands/ }));
    expect(within(await screen.findByRole("dialog", { name: "Commands" })).getByText("Go to Projects")).toBeTruthy();
  });
});

describe("scenes in Commands", () => {
  it("load once two letters are typed, and say when they could not", async () => {
    let fail = false;
    const asked: string[] = [];
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
      const path = new URL(String(input), "http://shell.test").pathname;
      asked.push(path);
      if (path === "/api/auth/user") return Response.json(user);
      if (path === "/api/dashboard/scene-titles") return fail ? new Response("{}", { status: 503 }) : Response.json([{ id: "scene-3", title: "Mirror pavilion" }, { id: "scene-4", title: "Orbital Opera" }]);
      return answerPaged(String(input), () => Response.json([]));
    }));
    open("/tasks");
    fireEvent.click(await screen.findByRole("button", { name: /^Open commands/ }));
    let input = await screen.findByPlaceholderText("Find a command");
    expect(asked).not.toContain("/api/dashboard/scene-titles");
    fireEvent.change(input, { target: { value: "mirror" } });
    // The found row is chosen, so Enter opens it.
    await waitFor(() => expect(screen.getByRole("option", { name: /Mirror pavilion/ }).getAttribute("aria-selected")).toBe("true"));
    fireEvent.keyDown(input, { key: "Enter" });
    await waitFor(() => expect(window.location.pathname).toBe("/studio/scene-3"));

    fail = true;
    queryClient.removeQueries({ queryKey: ["/api/dashboard/scene-titles"] });
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Commands" })).toBeNull());
    fireEvent.click(await screen.findByRole("button", { name: /^Open commands/ }));
    input = await screen.findByPlaceholderText("Find a command");
    fireEvent.change(input, { target: { value: "mirror" } });
    expect(await screen.findByText(/^Scenes could not be loaded to search/)).toBeTruthy();
  });
});

describe("Studio home commands", () => {
  it.each([["Go to Scenes", ""], ["Go to Studio", ""], ["Go to Projects", "?show=projects"]])("%s opens its part of the home", async (words, search) => {
    serve(user);
    open("/files");
    fireEvent.click(await screen.findByRole("button", { name: /^Open commands/ }));
    fireEvent.change(await screen.findByPlaceholderText("Find a command"), { target: { value: words } });
    fireEvent.keyDown(screen.getByPlaceholderText("Find a command"), { key: "Enter" });
    await waitFor(() => expect([window.location.pathname, window.location.search]).toEqual(["/dashboard", search]));
  });

  it.each([["/projects?checkout=cancelled&from=mail", "?from=mail&show=projects"], ["/studio?from=mail", "?from=mail"]])("%s leads there with its query, in its own place in the history", async (old, search) => {
    window.localStorage.setItem("scenographist.shell.workspace", JSON.stringify({ account: user.id, id: "studio", href: "/studio/scene-3" }));
    // The list never answers, so nothing else can forget that scene.
    vi.stubGlobal("fetch", vi.fn((input: RequestInfo | URL) => {
      const path = new URL(String(input), "http://shell.test").pathname;
      return path === "/api/dashboard/scene-titles" ? new Promise<Response>(() => {}) : Promise.resolve(Response.json(path === "/api/auth/user" ? user : []));
    }));
    const before = window.history.length;
    open(old);
    await waitFor(() => expect([window.location.pathname, window.location.search]).toEqual(["/dashboard", search]));
    expect(window.history.length).toBe(before);
    // The old address is no workspace: the last scene is still remembered.
    expect(JSON.parse(window.localStorage.getItem("scenographist.shell.workspace")!).href).toBe("/studio/scene-3");
  });
});

describe("Enter in Commands", () => {
  const scenes = [{ id: "scene-5", title: "Winter gallery" }, { id: "scene-6", title: "Winter terrace" }, { id: "scene-8", title: "Files hall" }];
  /** Commands with the scene list held back until release(). */
  const held = async () => {
    let release = () => {};
    const gate = new Promise<void>((done) => { release = done; });
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
      const path = new URL(String(input), "http://shell.test").pathname;
      if (path === "/api/auth/user") return Response.json(user);
      if (path === "/api/dashboard/scene-titles") { await gate; return Response.json(scenes); }
      return answerPaged(String(input), () => Response.json([]));
    }));
    window.sessionStorage.setItem("scenographist.shell.open-scene", JSON.stringify({ account: user.id, id: "scene-7" }));
    open("/apps");
    fireEvent.click(await screen.findByRole("button", { name: /^Open commands/ }));
    const input = await screen.findByPlaceholderText("Find a command");
    fireEvent.change(input, { target: { value: "winter" } });
    const loose = await screen.findByRole("option", { name: /^Workspace: Review/ });
    await waitFor(() => expect(loose.getAttribute("aria-selected")).toBe("true"));
    return { input, loose, release };
  };

  it("opens the named scene listed first, though it came after a command that matches loosely", async () => {
    const { input, release } = await held();
    release();
    const row = await screen.findByRole("option", { name: /Winter gallery/ });
    await waitFor(() => expect(row.getAttribute("aria-selected")).toBe("true"));
    fireEvent.keyDown(input, { key: "Enter" });
    await waitFor(() => expect(window.location.pathname).toBe("/studio/scene-5"));
  });

  it("leaves the row the person moved to alone when names arrive, until the text changes", async () => {
    const { input, loose, release } = await held();
    fireEvent.keyDown(input, { key: "End" });
    fireEvent.keyDown(input, { key: "Home" });
    release();
    await screen.findByRole("option", { name: /Winter gallery/ });
    expect(loose.getAttribute("aria-selected")).toBe("true");
    fireEvent.change(input, { target: { value: "winter t" } });
    await waitFor(() => expect(screen.getByRole("option", { name: /Winter terrace/ }).getAttribute("aria-selected")).toBe("true"));
    // Fewer letters bring back a command with a word that starts with them: it goes above the name.
    fireEvent.change(input, { target: { value: "files h" } });
    await screen.findByRole("option", { name: /Files hall/ });
    fireEvent.change(input, { target: { value: "files" } });
    await screen.findByRole("option", { name: /^Open Files/ });
    const first = screen.getAllByRole("option").find((row) => row.getAttribute("aria-disabled") !== "true")!;
    expect(first.textContent).toMatch(/^Open Files/);
    expect(first.getAttribute("aria-selected")).toBe("true");
    expect(screen.getByRole("option", { name: /^Files hall/ })).toBeTruthy();
  });

  /** Commands over synthetic names: this scene's objects, then scenes. */
  const listed = (objects: string[], titles: string[], labels: [string, boolean?][]) => {
    const ran: string[] = [];
    const source = (id: string, heading: string, names: string[]) =>
      registerCommandSource({ id, heading, items: () => names.map((name, i) => ({ id: `${id}-${i}`, name, run: () => ran.push(`${id}: ${name}`) })) });
    offs = [
      source("object", "Objects in this scene", objects),
      source("scene", "Scenes", titles),
      ...labels.map(([label, enabled], i) => registerShortcut({ id: `studio-test-${i}`, label, key: "", run: () => ran.push(label), enabled: () => enabled !== false })),
    ];
    render(<CommandPalette />);
    fireEvent.click(screen.getByRole("button", { name: /^Open commands/ }));
    const input = screen.getByPlaceholderText("Find a command");
    return {
      ran,
      type: (text: string) => fireEvent.change(input, { target: { value: text } }),
      enter: () => fireEvent.keyDown(input, { key: "Enter" }),
      rows: () => screen.getAllByRole("option").map((row) => row.textContent),
      chosen: () => screen.getAllByRole("option").filter((row) => row.getAttribute("aria-selected") === "true").map((row) => row.textContent),
    };
  };
  let offs: (() => void)[] = [];
  afterEach(() => { offs.forEach((off) => off()); offs = []; });
  const labels: [string, boolean?][] = [["Experience Port of call"], ["Export handoff package"], ["Export schedule", false], ["Share for review"]];

  it("lists the name itself, commands with a word that starts with the text, names that contain it, then loose matches", () => {
    const { type, rows, chosen } = listed(["Export desk", "Export"], ["Backstage export", "EXPORT"], labels);
    // At once, as a paste does, and letter by letter.
    for (const steps of [["export"], ["e", "ex", "exp", "expo", "expor", "export"]]) {
      steps.forEach(type);
      expect(rows()).toEqual(["Export", "EXPORT", "Export handoff package", "Export desk", "Backstage export", "Experience Port of call", "Export schedule"]);
      expect(chosen()).toEqual(["Export"]);
      type("");
    }
  });

  it.each([["export", "Export handoff package"], ["exp hand", "Export handoff package"], ["package exp", "Export handoff package"], ["share", "Share for review"], ["backstage", "scene: Backstage export"], ["port", "Experience Port of call"], ["stage exp", "scene: Backstage export"]])("runs the row on top for %s", (text, expected) => {
    const { type, enter, ran } = listed([], ["Backstage export", "Timeshare lounge"], labels);
    type(text);
    enter();
    expect(ran).toEqual([expected]);
  });

  it("prefers an object with the typed name to a scene and to commands", () => {
    const { type, rows, enter, ran } = listed(["Projection screen", "Screen"], ["Screening room"], [["Toggle full screen"], ["Scene: renumber"]]);
    type("Screen");
    expect(rows().slice(0, 4)).toEqual(["Screen", "Toggle full screen", "Projection screen", "Screening room"]);
    enter();
    expect(ran).toEqual(["object: Screen"]);
  });

  it("runs a command that its page turns off while a dialog is open", () => {
    const { ran } = listed([], [], []);
    act(() => { offs.push(registerShortcut({ id: "studio-test-page", label: "Search by name", key: "", run: () => ran.push("search"), enabled: () => !document.querySelector("[role=dialog]") })); });
    fireEvent.keyDown(document.activeElement!, { key: "Escape" });
    fireEvent.click(screen.getByRole("button", { name: /^Open commands/ }));
    fireEvent.change(screen.getByPlaceholderText("Find a command"), { target: { value: "search" } });
    fireEvent.keyDown(screen.getByPlaceholderText("Find a command"), { key: "Enter" });
    expect(ran).toEqual(["search"]);
  });

  it("lists every command in its own order again when the text is cleared", () => {
    const { type, rows, chosen } = listed(["Export"], [], labels);
    const all = rows();
    expect(all).toEqual(["Find a task", ...labels.map(([label]) => label)]);
    type("export");
    type("");
    expect(rows()).toEqual(all);
    expect(chosen()).toEqual(["Find a task"]);
  });
});

describe("More, live", () => {
  const live = (answers: Record<string, () => Response>) => {
    const asked: string[] = [];
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
      const path = new URL(String(input), "http://shell.test").pathname;
      asked.push(path);
      if (path === "/api/auth/user") return Response.json(user);
      return answers[path]?.() ?? answerPaged(String(input), () => Response.json([]));
    }));
    return asked;
  };
  const token = { id: "t", access: "write", revokedAt: null, expiresAt: null };
  // The rail reads the running count itself, so only what More alone shows waits for it.
  it("counts running jobs and connections and shows the balance, asking only when it opens", async () => {
    const asked = live({
      "/api/generate/jobs": () => Response.json([{ status: "running" }, { status: "queued" }, { status: "queued" }, { status: "failed" }]),
      "/api/tokens": () => Response.json([token, { ...token, id: "u", revokedAt: "2026-12-01T00:00:00Z" }]),
      "/api/billing/credits": () => Response.json({ status: "funded", unit: "microcredits", available: 1_240_500_000, reserved: 0, spent: 0 }),
    });
    open("/tasks");
    const more = await screen.findByRole("button", { name: /^More: / });
    for (const path of ["/api/tokens", "/api/billing/credits"]) expect(asked).not.toContain(path);
    fireEvent.click(more);
    await waitFor(() => expect(screen.getByTestId("more-note-jobs").textContent).toBe("1 running · 2 queued"));
    await waitFor(() => expect(screen.getByTestId("more-note-apps").textContent).toBe("1 connection"));
    await waitFor(() => expect(screen.getByTestId("more-credits").textContent).toBe("Credits 1240.5"));
  });
  it("does not count more than it read: the jobs list stops at 50", async () => {
    live({ "/api/generate/jobs": () => Response.json(Array.from({ length: 50 }, (_, i) => ({ status: i < 2 ? "running" : "succeeded" }))) });
    open("/tasks");
    fireEvent.click(await screen.findByRole("button", { name: /^More: / }));
    await waitFor(() => expect(screen.getByTestId("more-note-jobs").textContent).toBe("2+ running"));
  });
  it("offline, says what is unavailable in More and in Commands instead of waiting", async () => {
    live({
      "/api/dashboard/scene-titles": () => Response.json([{ id: "scene-3", title: "Mirror pavilion" }]),
      "/api/billing/credits": () => Response.json({ status: "unfunded", unit: "microcredits", available: null, reserved: null, spent: null }),
    });
    open("/tasks");
    const more = await screen.findByRole("button", { name: /^More: / });
    act(() => onlineManager.setOnline(false));
    fireEvent.click(more);
    await waitFor(() => expect(screen.getByTestId("more-credits").textContent).toBe("Credit balance unavailable"));
    for (const id of ["jobs", "apps"]) expect(screen.getByTestId(`more-note-${id}`).textContent).toBe("Count unavailable");
    act(() => onlineManager.setOnline(true));
    await waitFor(() => expect(screen.getByTestId("more-credits").textContent).toBe("No credit balance in this workspace"));
    act(() => onlineManager.setOnline(false));
    fireEvent.keyDown(document.activeElement!, { key: "Escape" });
    fireEvent.click(await screen.findByRole("button", { name: /^Open commands/ }));
    fireEvent.change(await screen.findByPlaceholderText("Find a command"), { target: { value: "mirror" } });
    expect(await screen.findByText(/^Scenes could not be loaded to search/)).toBeTruthy();
  });
  it("says in words when there is no balance, and when something could not be read", async () => {
    live({
      "/api/generate/jobs": () => new Response("{}", { status: 503 }),
      "/api/billing/credits": () => Response.json({ status: "unfunded", unit: "microcredits", available: null, reserved: null, spent: null }),
    });
    open("/tasks");
    fireEvent.click(await screen.findByRole("button", { name: /^More: / }));
    await waitFor(() => expect(screen.getByTestId("more-credits").textContent).toBe("No credit balance in this workspace"));
    await waitFor(() => expect(screen.getByTestId("more-note-jobs").textContent).toBe("Count unavailable"));
    await waitFor(() => expect(screen.getByTestId("more-note-apps").textContent).toBe("No connections"));
  });
});

describe("session", () => {
  it("keeps the shell and the page in place when a signed-in session expires", async () => {
    serve(user);
    open("/files");
    const chooser = await screen.findByRole("button", { name: /Switch workspace/ });
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) =>
      new URL(String(input), "http://shell.test").pathname === "/api/auth/user" ? new Response("{}", { status: 401 }) : Response.json([]),
    ));
    await act(() => queryClient.refetchQueries({ queryKey: ["/api/auth/user"] }));
    expect(await screen.findByText(/^Session expired/)).toBeTruthy();
    expect(chooser.isConnected).toBe(true);
    expect(window.location.pathname).toBe("/files");
  });
});

describe("More", () => {
  it("holds Renders, Files, Apps and the account in one disclosure, also reachable from Commands", async () => {
    serve(user);
    open("/dashboard");
    const more = await screen.findByRole("button", { name: /^More: new scene,\s*renders, files, apps, account$/ });
    // Phones only, like the row it names: from md up the name starts at renders.
    expect(within(more).getByText("new scene,").className).toBe("md:hidden");
    // A popover closes when something outside it takes the focus: a failure says what did, and from where.
    const moves: string[] = [];
    const depth = Error.stackTraceLimit;
    Error.stackTraceLimit = 80;
    const watch = (event: Event) => {
      const at = event.target as HTMLElement, from = new Error().stack?.split("\n").filter((line) => line.includes("/client/src/") && !line.includes(".test.")).slice(0, 3).map((line) => line.trim().replace(/.*\/client\/src\//, ""));
      moves.push(`${event.type} on ${at.tagName ?? "window"} "${at.textContent?.trim().slice(0, 30)}" from ${from?.join(" < ") || "no file of ours"}`);
    };
    const watched = ["focusin", "pointerdown", "keydown"];
    for (const name of watched) document.addEventListener(name, watch, true);
    fireEvent.click(more);
    const nav = await screen.findByRole("navigation", { name: "More" });
    for (const name of watched) document.removeEventListener(name, watch, true);
    Error.stackTraceLimit = depth;
    expect(nav.isConnected, `More closed by itself (its button is ${more.isConnected ? "the same" : "a new one"}). Events: ${moves.join("; ")}`).toBe(true);
    expect(within(nav).getAllByRole("link").map((a) => [a.querySelector("span")?.textContent, a.getAttribute("href")])).toEqual([
      ["New scene", "/projects/new"], ["Renders", "/queue"], ["Files", "/files"], ["Knowledge", "/references"], ["All sessions", "/sessions"], ["Apps", "/apps"], ["Tasks", "/tasks"], ["Notices", "/dashboard?notices=1"],
    ]);
    const account = screen.getByRole("region", { name: "Account" });
    expect(within(account).getByTestId("more-account-name").textContent).toBe("Sam Fixture");
    expect(within(account).getByLabelText("Local time")).toBeTruthy();
    expect(within(account).getByRole("link", { name: /Settings/ }).getAttribute("href")).toBe("/settings");
    expect(within(account).getByRole("button", { name: /Sign out/ })).toBeTruthy();
    fireEvent.keyDown(document.activeElement!, { key: "Escape" });
    await waitFor(() => expect(document.activeElement).toBe(more));

    fireEvent.click(screen.getByRole("button", { name: /^Open commands/ }));
    const palette = await screen.findByRole("dialog", { name: "Commands" });
    for (const label of ["Go to Studio (Scenes and Projects)", "Go to Projects", "Open Apps", "Voice: speak a brief (New scene)", "Draw: sketch a reference (New scene)", "Open Renders (jobs, render queue)", "Open Files", "Open Tasks", "Open Settings", "Open More: renders, files, apps, account", "Switch workspace", "Workspace: First project", "Workspace: Connect"])
      expect(within(palette).getByText(label)).toBeTruthy();
    expect(within(palette).getByText("Workspace: Connect").parentElement?.textContent).toContain("g then c");
  });
});

describe("New scene", () => {
  it("has Speak and Sketch commands that run from Commands, and are off while another dialog is open", async () => {
    serve(user);
    open("/files");
    const commands = await screen.findByRole("button", { name: /^Open commands/ });
    const off = (palette: HTMLElement) => ["Voice: speak a brief (New scene)", "Draw: sketch a reference (New scene)"]
      .map((label) => within(palette).getByText(label).closest("[cmdk-item]")?.getAttribute("aria-disabled"));
    fireEvent.click(commands);
    // The command list is a dialog itself and does not count, or its own rows could never be run.
    expect(off(await screen.findByRole("dialog", { name: "Commands" }))).toEqual(["false", "false"]);
    fireEvent.keyDown(window, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Commands" })).toBeNull());
    // Over another dialog, New scene among them, they would start New scene again and empty its brief.
    const other = document.body.appendChild(document.createElement("div"));
    other.setAttribute("role", "dialog");
    fireEvent.click(commands);
    expect(off(await screen.findByRole("dialog", { name: "Commands" }))).toEqual(["true", "true"]);
    other.remove();
  });

  it("in More closes the panel, opens the creation sheet over Scenes and returns focus to More on Esc", async () => {
    serve(user);
    open("/files");
    const more = await screen.findByRole("button", { name: /^More: / });
    fireEvent.click(more);
    const row = within(await screen.findByRole("navigation", { name: "More" })).getByTestId("menu-new-scene");
    // Focus starts on the first row, never on Sign out (the first non-link).
    await waitFor(() => expect(document.activeElement?.getAttribute("data-testid")).toBe("menu-new-scene"));
    expect(row.textContent).toBe("New sceneBlank, sample or brief");
    // Phones only: from md up the top bar always shows New scene.
    expect(row.closest("li")?.className).toBe("md:hidden");
    fireEvent.click(row);
    const sheet = await screen.findByRole("dialog", { name: "New scene" });
    expect(window.location.pathname).toBe("/dashboard");
    await waitFor(() => expect(screen.queryByRole("navigation", { name: "More", hidden: true })).toBeNull());
    await waitFor(() => expect(sheet.contains(document.activeElement)).toBe(true));
    fireEvent.keyDown(document.activeElement!, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "New scene" })).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(more));
  });

  it("in the top bar is one link with a name that does not depend on its text", async () => {
    serve(user);
    open("/files");
    const header = await screen.findByTestId("button-new-scene-header");
    expect(header.tagName).toBe("A");
    expect(header.getAttribute("href")).toBe("/projects/new");
    expect(header.getAttribute("aria-label")).toBe("New scene");
    expect(header.querySelector("a, button")).toBeNull();
    expect(header.parentElement?.closest("a, button")).toBeNull();
  });
});

describe("status bar", () => {
  it("says offline and back online in words, not colour alone", async () => {
    serve(user);
    open("/dashboard");
    const status = await screen.findByTestId("connection-status");
    expect(status.textContent).toBe("Signed in");
    act(() => void window.dispatchEvent(new Event("offline")));
    expect(status.textContent).toBe("Offline · this page stays open; reconnect to save");
    act(() => void window.dispatchEvent(new Event("online")));
    expect(status.textContent).toBe("Signed in · back online");
  });
});

describe("disclosure triggers", () => {
  it("point aria-controls only at a panel that exists", async () => {
    serve(user);
    open("/dashboard");
    for (const name of [/Switch workspace/, /^More: /]) {
      const trigger = await screen.findByRole("button", { name });
      expect(trigger.getAttribute("aria-expanded")).toBe("false");
      expect(trigger.hasAttribute("aria-controls")).toBe(false);
      fireEvent.click(trigger);
      await waitFor(() => expect(document.getElementById(trigger.getAttribute("aria-controls") ?? "")).toBeTruthy());
      fireEvent.keyDown(document.activeElement!, { key: "Escape" });
      await waitFor(() => expect(trigger.hasAttribute("aria-controls")).toBe(false));
    }
  });
});
