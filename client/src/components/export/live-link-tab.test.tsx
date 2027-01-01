import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, expect, it, vi } from "vitest";
import { getQueryFn } from "@/lib/queryClient";
import { LiveLinkTab } from "./live-link-tab";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});
function renderTab(response: Response) {
  vi.stubGlobal("fetch", vi.fn(async () => response));
  const client = new QueryClient({
    defaultOptions: { queries: { queryFn: getQueryFn({ on401: "throw" }), retry: false } },
  });
  render(
    <QueryClientProvider client={client}>
      <LiveLinkTab />
    </QueryClientProvider>,
  );
}

it("reports unavailable connection state without claiming tools are absent", async () => {
  renderTab(new Response("{}", { status: 503 }));
  expect((await screen.findByRole("alert")).textContent).toContain("Connection status unavailable");
  expect(screen.queryAllByText("not installed")).toHaveLength(0);
  expect(screen.getByText("Retry connections")).toBeTruthy();
});

it("recovers a failed connection read on Retry", async () => {
  renderTab(new Response("{}", { status: 503 }));
  await screen.findByRole("alert");
  vi.stubGlobal("fetch", vi.fn(async () => Response.json({ clients: [] })));
  fireEvent.click(screen.getByText("Retry connections"));
  await waitFor(() => expect(screen.getByText(/Nothing is connected to your scenes yet/)).toBeTruthy());
  expect(screen.queryByRole("alert")).toBeNull();
  // No row for an application that is not connected.
  expect(screen.queryByText(/Unreal|Unity|Blender/)).toBeNull();
});

it("shows state, pending counts and a conflict row from the live-links route", async () => {
  renderTab(
    Response.json({
      clients: [
        { id: "a", label: "Desk", signIn: false, kind: "blender", state: "out of sync", sceneId: "s", sceneTitle: "Main stage", pendingIn: 2, pendingOut: 1, conflicts: [{ objectId: "truss", objectName: "Truss" }] },
        { id: "b", label: "Level desk", signIn: false, kind: "unreal", state: "waiting", sceneId: null, sceneTitle: null, pendingIn: 0, pendingOut: 0, conflicts: [] },
        { id: "c", label: "My assistant", signIn: true, kind: "claude", state: "connected", sceneId: "s", sceneTitle: "Main stage", pendingIn: 0, pendingOut: 0, conflicts: [] },
      ],
    }),
  );
  await waitFor(() => expect(screen.getByText("Needs synchronization")).toBeTruthy());
  expect(screen.getByText("Waiting for scene read")).toBeTruthy();
  expect(screen.getByText("Scene read recently")).toBeTruthy();
  expect(screen.getByText(/what each connection last read/)).toBeTruthy();
  expect(screen.queryByText("connected", { exact: true })).toBeNull();
  // An assistant that signed in is a row, without the add-on buttons.
  const claude = screen.getByTestId("live-link-c");
  expect(claude.textContent).toContain("Claude · signed in");
  expect(claude.querySelector("button")).toBeNull();
  expect(screen.getByText("Pull changes (2)")).toBeTruthy();
  expect(screen.getByText("Push changes (1)")).toBeTruthy();
  expect(screen.getByText(/Truss changed on both sides/)).toBeTruthy();
});

it("reports that connections are being checked while the first read is pending", () => {
  vi.stubGlobal("fetch", vi.fn(() => new Promise<Response>(() => {})));
  const client = new QueryClient({ defaultOptions: { queries: { queryFn: getQueryFn({ on401: "throw" }), retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <LiveLinkTab sceneId="scene-1" />
    </QueryClientProvider>,
  );
  expect(screen.getByRole("status").textContent).toBe("Checking connections…");
  expect(screen.queryByText(/Nothing is connected/)).toBeNull();
  expect(screen.queryByRole("alert")).toBeNull();
});

const CLIENT = { id: "tok-1", label: "Desk", signIn: false, ended: false, kind: "blender", state: "out of sync", sceneId: "s", sceneTitle: "Main stage", pendingIn: 0, pendingOut: 0, resync: false, conflicts: [], receiver: null };
const finding = (over: object) => ({ row: 0, occurrenceId: "deck", objectName: "Deck", field: "name", state: "ready", ready: true, reason: "external_change", before: "Deck", current: "Deck", returned: "Deck B", ...over });
/** A small server: the live-links answer can change, and every write is recorded. */
function serve(client: object, replies: Record<string, () => Response> = {}) {
  const posts: [string, any][] = [];
  const state = { client: { ...CLIENT, ...client } };
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
    if (init?.method !== "POST") return Response.json({ clients: [state.client] });
    posts.push([url, JSON.parse(String(init.body))]);
    return replies[url]();
  }));
  const client_ = new QueryClient({ defaultOptions: { queries: { queryFn: getQueryFn({ on401: "throw" }), retry: false } } });
  render(<QueryClientProvider client={client_}><LiveLinkTab sceneId="s" /></QueryClientProvider>);
  return { posts, state };
}
const button = (name: RegExp) => screen.getByRole("button", { name }) as HTMLButtonElement;

it("offers Push only when the tool has something to read, and says the tool still has to collect it", async () => {
  const { posts, state } = serve({ pendingOut: 2 }, {
    "/api/live-links/tok-1/push": () => {
      state.client.receiver = { offeredRevision: 7, offeredAt: "2026-12-09T00:00:00Z", read: false, application: null, applicationVersion: null, reportedRevision: null, reportedResult: null, reportedAt: null } as never;
      return Response.json({ status: "waiting", pending: 2, resync: false });
    },
  });
  await screen.findByText("Push changes (2)");
  expect(button(/Push/).disabled).toBe(false);
  expect(button(/Pull/).disabled).toBe(true);
  fireEvent.click(button(/Push/));
  await screen.findByText("Pushed up to scene revision 7. Desk has not collected it yet.");
  expect(posts).toEqual([["/api/live-links/tok-1/push", { sceneId: "s" }]]);
  expect(screen.getByText(/Push does not reach into the tool/)).toBeTruthy();
});

it("keeps Push and Pull off when nothing is waiting", async () => {
  serve({ state: "connected" });
  await screen.findByText("Push changes (0)");
  expect(button(/Push/).disabled).toBe(true);
  expect(button(/Pull/).disabled).toBe(true);
});

it("shows Sent, Current and Returned, and accepts only the values that were ticked", async () => {
  const pulled = { sceneId: "s", revision: 5, units: "metric", materials: {}, waiting: 1, changes: [{
    id: "in-1", receivedAt: "2026-12-09T00:00:00Z", takeName: "Sent", returnDigest: "a".repeat(64), problem: null, findings: [
      finding({}),
      finding({ occurrenceId: "riser", objectName: "Riser", field: "position_m", state: "conflict", ready: false, reason: "both_changed", before: { x: 0, y: 0, z: 0 }, current: { x: 3, y: 0, z: 0 }, returned: { x: -3, y: 0, z: 0 } }),
      finding({ row: null, occurrenceId: "truss", objectName: "Truss", field: null, state: "hold", ready: false, reason: "omitted_from_return" }),
    ],
  }] };
  const { posts } = serve({ pendingIn: 1 }, {
    "/api/live-links/tok-1/pull": () => Response.json(pulled),
    "/api/live-links/changes/in-1/accept": () => { pulled.changes = []; pulled.waiting = 0; return Response.json({ status: "accepted", revision: 6 }); },
  });
  await screen.findByText("Pull changes (1)");
  fireEvent.click(button(/Pull/));
  const conflict = await screen.findByRole("group", { name: "Riser · Position" });
  expect(conflict.textContent).toContain("x 3 m");
  expect(conflict.textContent).toContain("x -3 m");
  expect(conflict.textContent).toContain("Changed in both");
  expect(screen.getAllByRole("checkbox")).toHaveLength(1);
  expect(screen.getByText(/1 object was not in the return and is kept/)).toBeTruthy();
  expect(button(/Accept 0/).disabled).toBe(true);
  fireEvent.click(screen.getByRole("checkbox"));
  fireEvent.click(button(/Accept 1/));
  await screen.findByText("Applied as scene revision 6.");
  expect(posts.find(([url]) => url.endsWith("/accept"))![1]).toEqual({ revision: 5, returnDigest: "a".repeat(64), changes: [{ id: "deck", field: "name" }] });
});

it("compares again, with nothing ticked, when the scene moved on, and can reject", async () => {
  let revision = 5;
  const { posts } = serve({ pendingIn: 1 }, {
    "/api/live-links/tok-1/pull": () => Response.json({ revision, units: "metric", materials: {}, waiting: 1, changes: [{ id: "in-1", receivedAt: "2026-12-09T00:00:00Z", takeName: null, returnDigest: "a".repeat(64), problem: null, findings: [finding({})] }] }),
    "/api/live-links/changes/in-1/accept": () => { revision = 6; return Response.json({ error: "The scene has changed since you compared." }, { status: 409 }); },
    "/api/live-links/changes/in-1/reject": () => Response.json({ status: "rejected" }),
  });
  await screen.findByText("Pull changes (1)");
  fireEvent.click(button(/Pull/));
  fireEvent.click(await screen.findByRole("checkbox"));
  fireEvent.click(button(/Accept 1/));
  await screen.findByText("The scene has changed since you compared.");
  await waitFor(() => expect((screen.getByRole("checkbox") as HTMLInputElement).checked).toBe(false));
  fireEvent.click(button(/Reject/));
  await screen.findByText("Rejected. The scene was not changed.");
  expect(posts.filter(([url]) => url.endsWith("/pull")).length).toBeGreaterThanOrEqual(2);
});

it("shows both values of a refused write, and a tool's report as the tool's own word", async () => {
  serve({
    conflicts: [{ objectId: "deck", objectName: "Deck", fields: [{ field: "position", scene: { x: 2, y: 0, z: 0 }, tool: { x: -2, y: 0, z: 0 } }] }],
    receiver: { offeredRevision: null, offeredAt: null, read: false, application: "Blender", applicationVersion: "5.3.1", reportedRevision: 4, reportedResult: "partly", reportedAt: "2026-12-09T00:00:00Z" },
  });
  const alert = await screen.findByRole("alert");
  expect(alert.textContent).toContain("Deck changed on both sides. Desk's change was not applied.");
  expect(alert.textContent).toContain("position: scene x 2, y 0, z 0 · Desk x -2, y 0, z 0");
  expect(screen.getByText(/Blender 5\.3\.1 reported that it applied part of it \(scene revision 4\)\. Scenographist has not checked this\./)).toBeTruthy();
});

it("keeps a connection whose access ended while its returned changes wait, for any kind of app", async () => {
  serve({ kind: "other", label: "Old tool", ended: true, pendingIn: 1 });
  expect((await screen.findByTestId("live-link-tok-1")).textContent).toContain("Other MCP client · access ended");
  expect(button(/Pull/).disabled).toBe(false);
  expect(button(/Push/).disabled).toBe(true);
});
