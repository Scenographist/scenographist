// All sessions, search, New session and the rail's list (#1368), against a synthetic server.
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { SidebarProvider } from "@/components/ui/sidebar";
import { ProjectSessions } from "@/components/sessions/project-sessions";
import { RailSessions } from "@/components/sessions/rail-sessions";
import { getQueryFn } from "@/lib/queryClient";
import type { ListedSession } from "@shared/session-api";
import NewSession from "./session-new";
import Sessions from "./sessions";

const session = (id: string, title: string, more: Partial<ListedSession> = {}): ListedSession => ({
  id, title, projectId: "p1", projectTitle: "Gallery study", sceneId: "a", sceneTitle: "Gallery A", sceneDeleted: false, origin: "new", parent: null,
  state: "active", waiting: false, createdAt: "2026-12-20T10:00:00.000Z", lastActiveAt: "2026-12-20T10:00:00.000Z", ...more,
});
const scene = (id: string, title: string, latestTake: string | null = null) => ({ id, title, projectId: "p1", updatedAt: "2026-12-20T10:00:00.000Z", latestTake });
let stored: ListedSession[], scenes: ReturnType<typeof scene>[];
let refuse: Record<string, () => Response>;
const sent = (method: string) => vi.mocked(fetch).mock.calls.filter(([, init]) => init?.method === method).map(([url, init]) => [String(url), JSON.parse(String(init!.body))]);

beforeEach(() => {
  scenes = [scene("a", "Gallery A"), scene("b", "Second room"), scene("c", "Foyer"), scene("d", "Depot"), scene("e", "Main stage")];
  stored = [
    session("s1", "The reveal", { waiting: true }), session("s2", "Check the sightline"),
    session("s3", "Gone for now", { sceneId: "x", sceneTitle: "Old hall", sceneDeleted: true }), session("s4", "Gone", { sceneId: null, sceneTitle: null }),
    session("c1", "New Chat", { origin: "chat", sceneId: null, sceneTitle: null }), session("s5", "Fair stand", { state: "archived" }),
  ];
  refuse = {};
  vi.stubGlobal("matchMedia", (query: string) => ({ matches: false, media: query, addEventListener() {}, removeEventListener() {} }));
  vi.stubGlobal("fetch", vi.fn(async (input: string, init?: RequestInit) => {
    const url = new URL(input, "http://sessions.test"), method = init?.method ?? "GET";
    const refused = refuse[`${method} ${url.pathname}`];
    if (refused) return refused();
    if (url.pathname === "/api/projects") return Response.json([{ id: "p1", title: "Gallery study", sceneCount: 5 }]);
    if (url.pathname === "/api/dashboard/scenes") return Response.json(scenes);
    if (url.pathname === "/api/scenes/a/takes") return Response.json({ takes: [{ id: "t1", number: 1 }, { id: "t2", number: 2 }] });
    if (url.pathname === "/api/sessions" && method === "POST") return Response.json({ session: session("made", "x") }, { status: 201 });
    if (url.pathname === "/api/sessions") {
      const p = url.searchParams, size = Number(p.get("limit")), from = Number(p.get("cursor") ?? 0);
      const listed = stored.filter((s) => (p.get("chats") || s.origin !== "chat") && s.title.toLowerCase().includes((p.get("q") ?? "").toLowerCase()) && (!p.get("projectId") || s.projectId === p.get("projectId")) && (!p.get("sceneId") || s.sceneId === p.get("sceneId")));
      const rows = listed.filter((s) => s.state === (p.get("state") ?? "active"));
      const count = (state: string) => listed.filter((s) => s.state === state).length;
      return Response.json({ items: rows.slice(from, from + size), counts: { active: count("active"), archived: count("archived") }, next: rows.length > from + size ? String(from + size) : null });
    }
    const found = stored.find((s) => url.pathname === `/api/sessions/${s.id}`);
    if (!found || method !== "PATCH") return Response.json({ error: "Not found" }, { status: 404 });
    Object.assign(found, JSON.parse(String(init!.body)));
    return Response.json({ session: found });
  }));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); window.history.replaceState(null, "", "/"); });
/** `earlier`: the scenes that another page read before this one. */
const show = (page: JSX.Element, path = "/sessions", earlier?: typeof scenes) => {
  window.history.replaceState(null, "", path);
  const client = new QueryClient({ defaultOptions: { queries: { queryFn: getQueryFn({ on401: "throw" }), retry: false } } });
  if (earlier) client.setQueryData(["/api/dashboard/scenes"], earlier);
  return render(<QueryClientProvider client={client}>{page}</QueryClientProvider>);
};
const row = (id: string) => screen.findByTestId(`session-${id}`);
const search = (text: string) => fireEvent.change(screen.getByRole("searchbox", { name: "Search the names of projects, scenes and sessions" }), { target: { value: text } });

it("lists sessions and project chats with counts, and every row leads somewhere that works", async () => {
  show(<Sessions />);
  const link = async (id: string) => within(await row(id)).getByRole("link").getAttribute("href");
  expect(await link("s1")).toBe("/studio/a?session=s1");
  expect((await row("s1")).textContent).toContain("1 proposal waiting for you");
  expect((await row("s2")).textContent).toContain("Gallery study / Gallery A");
  expect([await link("s3"), (await row("s3")).textContent]).toEqual(["/recently-deleted", expect.stringContaining("Its scene is in Recently deleted")]);
  expect([await link("s4"), (await row("s4")).textContent]).toEqual(["/projects/p1", expect.stringContaining("It has no scene any more")]);
  expect([await link("c1"), (await row("c1")).textContent]).toEqual(["/projects/p1/conversations?chat=c1", expect.stringContaining("Project chat")]);
  expect(within(await row("c1")).queryByRole("button")).toBeNull();
  expect(screen.getByRole("button", { name: "Open · 5" }).getAttribute("aria-pressed")).toBe("true");
  expect(screen.getByTestId("session-today").textContent).toContain("It keeps what you ask there, the answers, text you have not sent yet");
});

it("archives and brings back, says so and puts focus on the sentence", async () => {
  show(<Sessions />);
  fireEvent.click(await screen.findByRole("button", { name: "Archive: The reveal" }));
  await waitFor(() => expect(screen.queryByTestId("session-s1")).toBeNull());
  const said = screen.getByTestId("sessions-said");
  expect([said.textContent, document.activeElement]).toEqual(["“The reveal” is archived. The scene has not changed.", said]);
  fireEvent.click(await screen.findByRole("button", { name: "Archived · 2" }));
  fireEvent.click(await screen.findByRole("button", { name: "Bring back: The reveal" }));
  await waitFor(() => expect(screen.queryByTestId("session-s1")).toBeNull());
  expect([said.textContent, document.activeElement]).toEqual(["“The reveal” is back in your list.", said]);
  expect(sent("PATCH").map(([, body]) => body)).toEqual([{ state: "archived" }, { state: "active" }]);
});

it("keeps the row when archiving fails, and says when the session is gone", async () => {
  refuse["PATCH /api/sessions/s1"] = () => Response.json({ error: "Something is still running in this session. Try again when it is done." }, { status: 409 });
  show(<Sessions />);
  fireEvent.click(await screen.findByRole("button", { name: "Archive: The reveal" }));
  await waitFor(() => expect(screen.getByTestId("sessions-said").textContent).toBe("“The reveal” was not archived. Something is still running in this session. Try again when it is done."));
  expect(await row("s1")).toBeTruthy();
  refuse["PATCH /api/sessions/s1"] = () => { stored = stored.filter((s) => s.id !== "s1"); return Response.json({ error: "Not found" }, { status: 404 }); };
  await waitFor(() => { fireEvent.click(screen.getByRole("button", { name: "Archive: The reveal" })); expect(screen.getByTestId("sessions-said").textContent).toContain("is not in your sessions any more"); });
  await waitFor(() => expect(screen.queryByTestId("session-s1")).toBeNull());
});

it("shows more, and says when a list is empty or could not be read", async () => {
  stored = Array.from({ length: 31 }, (_, n) => session(`n${n}`, `Number ${n}`));
  show(<Sessions />);
  fireEvent.click(await screen.findByRole("button", { name: "Show more" }));
  expect(await row("n30")).toBeTruthy();
  await waitFor(() => expect(document.activeElement).toBe(screen.getByTestId("sessions-said")));
  expect(screen.queryByRole("button", { name: "Show more" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Archived · 0" }));
  expect(await screen.findByText("Nothing is archived.")).toBeTruthy();
  cleanup();
  refuse["GET /api/sessions"] = () => Response.json({ error: "x" }, { status: 401 });
  show(<Sessions />);
  expect((await screen.findByRole("alert")).textContent).toContain("Your sessions could not be read. You are signed out.");
  delete refuse["GET /api/sessions"];
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  expect(await row("n0")).toBeTruthy();
});

it("searches names only, says so, and says which part could not be searched", async () => {
  show(<Sessions />);
  await row("s1");
  search("gallery");
  expect(within(await screen.findByRole("region", { name: "Scenes" })).getByRole("link").getAttribute("href")).toBe("/studio/a");
  expect(within(screen.getByRole("region", { name: "Projects" })).getByRole("link").getAttribute("href")).toBe("/projects/p1");
  search("fair");
  expect((await screen.findByRole("region", { name: "Sessions" })).textContent).toContain("Archived session");
  await waitFor(() => expect(screen.getByTestId("search-count").textContent).toBe("1 result for “fair”."));
  search("widen the opening");
  await waitFor(() => expect(screen.getByTestId("search-count").textContent).toContain("Search looks only at the names of your projects, scenes and sessions, not inside them."));
  refuse["GET /api/sessions"] = () => Response.json({ error: "Not now" }, { status: 503 });
  search("nowhere");
  expect((await screen.findByRole("alert")).textContent).toContain("Sessions could not be searched. Not now");
  await waitFor(() => expect(screen.getByTestId("search-count").textContent).toBe("Nothing found for “nowhere” in what could be read."));
});

it("starts one session on the scene it came from, also when the first answer was lost", async () => {
  refuse["POST /api/sessions"] = () => { throw new TypeError("Failed to fetch"); };
  show(<NewSession />, "/sessions/new?scene=e");
  expect(((await screen.findByRole("radio", { name: /Main stage/ })) as HTMLInputElement).checked).toBe(true);
  fireEvent.click(screen.getByRole("button", { name: "Start session" }));
  expect((await screen.findByRole("alert")).textContent).toContain("Start it again: it is made once only.");
  delete refuse["POST /api/sessions"];
  fireEvent.click(screen.getByRole("button", { name: "Start session" }));
  await waitFor(() => expect(window.location.pathname + window.location.search).toBe("/studio/e?session=made"));
  const [first, second] = sent("POST").map(([, body]) => body);
  expect(first).toEqual({ operationId: expect.any(String), projectId: "p1", sceneId: "e", title: "Session on Main stage" });
  expect(second).toEqual(first);
});

/** Holds the next answers of a route until the returned function is called. */
const hold = (route: string, answer: () => Response) => {
  let release!: () => void;
  const held = new Promise<void>((resolve) => { release = resolve; });
  refuse[route] = (() => held.then(answer)) as unknown as () => Response;
  return release;
};

it("does not call the open scene deleted, or take another one, while an earlier list is read again", async () => {
  const release = hold("GET /api/dashboard/scenes", () => Response.json(scenes));
  show(<NewSession />, "/sessions/new?scene=b", scenes.slice(0, 1));
  expect(screen.getByText("Reading your scenes…")).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Start session" })).toBeNull();
  release();
  expect(((await screen.findByRole("radio", { name: /Second room/ })) as HTMLInputElement).checked).toBe(true);
  expect(screen.queryByText(/The scene you came from/)).toBeNull();
  cleanup();
  refuse["GET /api/dashboard/scenes"] = () => Response.json({ error: "Not now" }, { status: 503 });
  show(<NewSession />, "/sessions/new?scene=b", scenes.slice(0, 1));
  expect((await screen.findByRole("alert")).textContent).toContain("Your scenes could not be read. Not now");
  expect(screen.queryByText(/The scene you came from/)).toBeNull();
  delete refuse["GET /api/dashboard/scenes"];
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  expect(((await screen.findByRole("radio", { name: /Second room/ })) as HTMLInputElement).checked).toBe(true);
});

it("keeps the scene it showed when a newer list has another order, and asks again when that scene is gone", async () => {
  let newer = [scenes[1], scenes[0]];
  const release = hold("GET /api/dashboard/scenes", () => Response.json(newer));
  show(<NewSession />, "/sessions/new", scenes.slice(0, 2));
  fireEvent.change(screen.getByRole("textbox", { name: "Name, if you want one" }), { target: { value: "Gallery A lights" } });
  release();
  await waitFor(() => expect(screen.getAllByRole("radio")[0].closest("label")!.textContent).toContain("Second room"));
  expect((screen.getByRole("radio", { name: /Gallery A/ }) as HTMLInputElement).checked).toBe(true);
  fireEvent.click(screen.getByRole("button", { name: "Start session" }));
  await waitFor(() => expect(sent("POST")[0]?.[1]).toMatchObject({ sceneId: "a", title: "Gallery A lights" }));
  cleanup();
  newer = [scenes[1]];
  show(<NewSession />, "/sessions/new", scenes.slice(0, 2));
  expect(await screen.findByText(/The scene you chose is not in your scenes any more/)).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Start session" }));
  expect((await screen.findByRole("alert")).textContent).toBe("Choose a scene first.");
  expect(sent("POST")).toHaveLength(1);
});

it("sends the same request again when the count of earlier sessions arrives between the two tries", async () => {
  const release = hold("GET /api/sessions", () => Response.json({ items: [], counts: { active: 1, archived: 0 }, next: null }));
  refuse["POST /api/sessions"] = () => { throw new TypeError("Failed to fetch"); };
  show(<NewSession />, "/sessions/new");
  fireEvent.click(await screen.findByRole("button", { name: "Start session" }));
  await screen.findByRole("alert");
  release();
  await screen.findByText("1 open session already");
  expect(screen.getByRole("textbox", { name: "Name, if you want one" }).getAttribute("placeholder")).toBe("Otherwise “Session on Gallery A”");
  delete refuse["POST /api/sessions"];
  fireEvent.click(screen.getByRole("button", { name: "Start session" }));
  await waitFor(() => expect(window.location.pathname).toBe("/studio/a"));
  const [first, second] = sent("POST").map(([, body]) => body);
  expect(second).toEqual(first);
});

it("offers other scenes, names a further session apart, and takes the person's own name", async () => {
  show(<NewSession />, "/sessions/new");
  expect(await screen.findByText("2 open sessions already")).toBeTruthy();
  expect(screen.getByRole("textbox", { name: "Name, if you want one" }).getAttribute("placeholder")).toBe("Otherwise “Session on Gallery A, 4”");
  expect(screen.getAllByRole("radio")).toHaveLength(4);
  fireEvent.click(screen.getByRole("button", { name: "Another scene (5 in all)" }));
  fireEvent.change(screen.getByRole("searchbox", { name: "Find a scene by name" }), { target: { value: "stage" } });
  expect(screen.getAllByRole("radio")).toHaveLength(2); // the match, and the one chosen
  fireEvent.click(screen.getByRole("radio", { name: /Main stage/ }));
  fireEvent.change(screen.getByRole("textbox", { name: "Name, if you want one" }), { target: { value: " Sightlines " } });
  fireEvent.click(screen.getByRole("button", { name: "Start session" }));
  await waitFor(() => expect(sent("POST")[0]?.[1]).toMatchObject({ sceneId: "e", title: "Sightlines" }));
});

it("says when the scene is gone or not yours, and when there is none", async () => {
  refuse["POST /api/sessions"] = () => { scenes = scenes.slice(1); return Response.json({ error: "Not found" }, { status: 404 }); };
  show(<NewSession />, "/sessions/new?scene=foreign");
  expect(await screen.findByText(/The scene you came from is not in your scenes/)).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Start session" }));
  expect((await screen.findByRole("alert")).textContent).toContain("“Gallery A” is not in your scenes any more.");
  await waitFor(() => expect(screen.queryByRole("radio", { name: /Gallery A/ })).toBeNull());
  cleanup();
  scenes = [];
  show(<NewSession />, "/sessions/new");
  expect(await screen.findByRole("button", { name: "New scene · free" })).toBeTruthy();
});

it("offers to branch from the newest take, only where the scene has one", async () => {
  scenes[0] = scene("a", "Gallery A", "Evening look");
  show(<NewSession />, "/sessions/new");
  expect((await screen.findByRole("link", { name: "Branch from Take 2 instead" })).getAttribute("href")).toBe("/studio/a?take=t2");
  fireEvent.click(screen.getByRole("radio", { name: /Second room/ }));
  await waitFor(() => expect(screen.queryByRole("link", { name: /Branch from/ })).toBeNull());
});

it("lists a project's own sessions on its page, and says when there are none or they could not be read", async () => {
  stored.push(session("s9", "Elsewhere", { projectId: "p2" }));
  show(<ProjectSessions projectId="p1" />);
  expect((await screen.findByRole("link", { name: /The reveal/ })).getAttribute("href")).toBe("/studio/a?session=s1");
  expect(screen.getByRole("heading", { name: "Sessions · 4" })).toBeTruthy();
  expect(screen.queryByText("Elsewhere")).toBeNull();
  // Without a scene it would lead to this same page.
  expect(screen.getByText("It has no scene any more").closest("a")).toBeNull();
  cleanup();
  show(<ProjectSessions projectId="p3" />);
  expect(await screen.findByText("No open sessions on this project’s scenes.")).toBeTruthy();
  cleanup();
  refuse["GET /api/sessions"] = () => Response.json({ error: "x" }, { status: 500 });
  show(<ProjectSessions projectId="p1" />);
  expect((await screen.findByRole("alert")).textContent).toContain("The sessions could not be read.");
  expect(screen.getByRole("link", { name: "All sessions" }).getAttribute("href")).toBe("/sessions");
});

it("keeps the three newest sessions in the rail, marks the open one, and starts on the open scene", async () => {
  show(<SidebarProvider><RailSessions /></SidebarProvider>, "/studio/a?session=s2");
  expect((await screen.findByTestId("rail-session-s2")).getAttribute("aria-current")).toBe("true");
  const links = screen.getAllByRole("link");
  expect(links.map((a) => a.getAttribute("href"))).toEqual(["/sessions/new?scene=a", "/studio/a?session=s1", "/studio/a?session=s2", "/recently-deleted", "/sessions"]);
  expect(links[1].textContent).toBe("The reveal1 proposal waiting");
  cleanup();
  refuse["GET /api/sessions"] = () => Response.json({ error: "x" }, { status: 500 });
  show(<SidebarProvider><RailSessions /></SidebarProvider>);
  expect(await screen.findByText("Recent sessions could not be read")).toBeTruthy();
  expect(screen.getByRole("link", { name: "All sessions" }).getAttribute("aria-current")).toBe("page");
});
