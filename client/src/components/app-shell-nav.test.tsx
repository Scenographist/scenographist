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

globalThis.ResizeObserver ??= class {
  observe() {}
  unobserve() {}
  disconnect() {}
} as unknown as typeof ResizeObserver;
Element.prototype.scrollIntoView ??= () => {};

const user = { id: "user-shell", email: "shell@example.test", firstName: "Sam", lastName: "Fixture", subscriptionTier: "concept" };
function serve(me: object) {
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
    const url = new URL(String(input), "http://shell.test");
    if (url.pathname === "/api/auth/user") return Response.json(me);
    if (url.pathname === "/api/stripe/products") return Response.json({ data: [] });
    if (url.pathname === "/api/usage/scenes") return Response.json({ scenes: [] });
    return Response.json([]);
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
  it("keeps only Scenes, the returning user's last workspace and sessions", async () => {
    window.localStorage.setItem("scenographist.shell.workspace", JSON.stringify({ account: user.id, id: "studio", href: "/studio/scene-7" }));
    serve(user);
    open("/files");
    const rail = await screen.findByRole("navigation", { name: "Primary" });
    const links = within(rail).getAllByRole("link").filter((a) => a.getAttribute("data-testid") !== "link-logo");
    expect(links.map((a) => a.textContent?.replace(/S$/, ""))).toEqual(["Scenes", "Studio", "+ New session", "All sessions"]);
    expect(within(rail).getByTestId("link-active-workspace").getAttribute("href")).toBe("/studio/scene-7");
    expect(rail.textContent).toContain("Apps, Jobs, Files and Account are in More");
    for (const gone of ["link-draw", "link-voice", "link-apps", "link-render-queue", "button-user-menu"]) expect(within(rail).queryByTestId(gone)).toBeNull();
  });

  it("does not link to a scene another account had open", async () => {
    window.localStorage.setItem("scenographist.shell.workspace", JSON.stringify({ account: "user-other", id: "studio", href: "/studio/scene-9" }));
    serve(user);
    open("/tasks");
    expect((await screen.findByTestId("link-active-workspace")).getAttribute("href")).toBe("/studio");
  });

  it.each([404, 403])("forgets the last scene once Studio is told %i for it", async (status) => {
    window.localStorage.setItem("scenographist.shell.workspace", JSON.stringify({ account: user.id, id: "studio", href: "/studio/scene-7" }));
    window.sessionStorage.setItem("scenographist.shell.open-scene", JSON.stringify({ account: user.id, id: "scene-7" }));
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
      const path = new URL(String(input), "http://shell.test").pathname;
      if (path === "/api/auth/user") return Response.json(user);
      if (path.startsWith("/api/scenes/scene-7")) return Response.json({ error: "Not here" }, { status });
      return Response.json([]);
    }));
    open("/tasks");
    fireEvent.click(await screen.findByTestId("link-active-workspace"));
    await waitFor(() => expect(window.location.pathname).toBe("/studio/scene-7"));
    await screen.findByRole("heading", { name: "You cannot open this scene" }, { timeout: 15_000 });
    await waitFor(() => expect(window.localStorage.getItem("scenographist.shell.workspace")).toBeNull());
    expect(window.sessionStorage.getItem("scenographist.shell.open-scene")).toBeNull();
    act(() => { fireEvent.keyDown(window, { key: "g" }); fireEvent.keyDown(window, { key: "c" }); });
    await waitFor(() => expect(window.location.pathname).toBe("/apps"));
    expect(screen.getByTestId("link-active-workspace").getAttribute("href")).toBe("/studio");
  }, 20_000);

  it("keeps the last scene when it only could not be read this time", async () => {
    window.localStorage.setItem("scenographist.shell.workspace", JSON.stringify({ account: user.id, id: "studio", href: "/studio/scene-7" }));
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
      const path = new URL(String(input), "http://shell.test").pathname;
      if (path === "/api/auth/user") return Response.json(user);
      return path.startsWith("/api/scenes/scene-7") ? new Response("{}", { status: 503 }) : Response.json([]);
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
    expect(within(list).getByRole("link", { name: /Experience Studio/ }).getAttribute("href")).toBe("/studio");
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
    serve(user);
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
    expect(within(list).getByTestId("link-workspace-studio").getAttribute("href")).toBe("/studio");
  });
});

describe("Projects", () => {
  it("has its own name in the breadcrumb, a way back and a command, and no new rail or More item", async () => {
    serve(user);
    open("/projects");
    expect((await screen.findByRole("button", { name: /Switch workspace/ })).textContent).toBe("Projects");
    expect(screen.getByRole("link", { name: "Back to Scenes" }).getAttribute("href")).toBe("/dashboard");
    expect(screen.getByTestId("link-scenes").hasAttribute("aria-current")).toBe(false);
    expect(document.querySelector('a[href="/projects"]')).toBeNull();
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
      if (path === "/api/dashboard/scenes") return fail ? new Response("{}", { status: 503 }) : Response.json([{ id: "scene-3", title: "Mirror pavilion" }, { id: "scene-4", title: "Orbital Opera" }]);
      return Response.json([]);
    }));
    open("/tasks");
    fireEvent.click(await screen.findByRole("button", { name: /^Open commands/ }));
    let input = await screen.findByPlaceholderText("Find a command");
    expect(asked).not.toContain("/api/dashboard/scenes");
    fireEvent.change(input, { target: { value: "mirror" } });
    // The found row is chosen, so Enter opens it.
    await waitFor(() => expect(screen.getByRole("option", { name: /Mirror pavilion/ }).getAttribute("aria-selected")).toBe("true"));
    fireEvent.keyDown(input, { key: "Enter" });
    await waitFor(() => expect(window.location.pathname).toBe("/studio/scene-3"));

    fail = true;
    queryClient.removeQueries({ queryKey: ["/api/dashboard/scenes"] });
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Commands" })).toBeNull());
    fireEvent.click(await screen.findByRole("button", { name: /^Open commands/ }));
    input = await screen.findByPlaceholderText("Find a command");
    fireEvent.change(input, { target: { value: "mirror" } });
    expect(await screen.findByText(/^Scenes could not be loaded to search/)).toBeTruthy();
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
      if (path === "/api/dashboard/scenes") { await gate; return Response.json(scenes); }
      return Response.json([]);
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
      return answers[path]?.() ?? Response.json([]);
    }));
    return asked;
  };
  const token = { id: "t", access: "write", revokedAt: null, expiresAt: null };
  it("counts running jobs and connections and shows the balance, asking only when it opens", async () => {
    const asked = live({
      "/api/generate/jobs": () => Response.json([{ status: "running" }, { status: "queued" }, { status: "queued" }, { status: "failed" }]),
      "/api/tokens": () => Response.json([token, { ...token, id: "u", revokedAt: "2026-12-01T00:00:00Z" }]),
      "/api/billing/credits": () => Response.json({ status: "funded", unit: "microcredits", available: 1_240_500_000, reserved: 0, spent: 0 }),
    });
    open("/tasks");
    const more = await screen.findByRole("button", { name: /^More: / });
    for (const path of ["/api/generate/jobs", "/api/tokens", "/api/billing/credits"]) expect(asked).not.toContain(path);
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
      "/api/dashboard/scenes": () => Response.json([{ id: "scene-3", title: "Mirror pavilion" }]),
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
  it("holds Apps, Jobs, Files and the account in one disclosure, also reachable from Commands", async () => {
    serve(user);
    open("/dashboard");
    const more = await screen.findByRole("button", { name: /^More: new scene,\s*apps, jobs, files, account$/ });
    // Phones only, like the row it names: from md up the name starts at apps.
    expect(within(more).getByText("new scene,").className).toBe("md:hidden");
    fireEvent.click(more);
    const nav = await screen.findByRole("navigation", { name: "More" });
    expect(within(nav).getAllByRole("link").map((a) => [a.querySelector("span")?.textContent, a.getAttribute("href")])).toEqual([
      ["New scene", "/projects/new"], ["Apps", "/apps"], ["Jobs", "/queue"], ["Files", "/files"], ["Tasks", "/tasks"], ["Sessions", "/sessions"],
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
    for (const label of ["Go to Scenes", "Open Apps", "Voice: speak a brief (New scene)", "Draw: sketch a reference (New scene)", "Open Jobs (render queue)", "Open Files", "Open Tasks", "Open Settings", "Open More: apps, jobs, files, account", "Switch workspace", "Workspace: First project", "Workspace: Connect"])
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
