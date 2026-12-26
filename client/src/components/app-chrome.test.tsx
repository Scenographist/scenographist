import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, expect, it, vi } from "vitest";
import type { Scene } from "@shared/scene";
import { sceneOutboxes } from "@/lib/scene-outbox";
import { WorkspaceStatus } from "./app-chrome";

const user = { id: "user-status", email: "status@example.test", firstName: "Sam", lastName: "Fixture" };
let authStatus = 200;
const fetchMock = vi.fn(async () => (authStatus === 200 ? Response.json(user) : new Response("{}", { status: authStatus })));

function renderStatus() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, refetchOnWindowFocus: false } } });
  render(
    <QueryClientProvider client={client}>
      <WorkspaceStatus />
    </QueryClientProvider>,
  );
  return client;
}
const status = () => screen.getByTestId("connection-status");

afterEach(() => {
  cleanup();
  authStatus = 200;
  fetchMock.mockClear();
  vi.unstubAllGlobals();
});

it("shows each status bar note once, with no repeated default log text", () => {
  vi.stubGlobal("fetch", fetchMock);
  renderStatus();
  const notes = Array.from(screen.getByRole("contentinfo", { name: "Workspace status" }).children).map((n) => n.textContent?.trim());
  expect(notes.length).toBeGreaterThan(0);
  expect(new Set(notes).size).toBe(notes.length);
  // Phones show the short form; the full convention is still in the text.
  expect(screen.getByTestId("coordinate-convention").textContent).toBe("Scene coordinates · m · Y up");
});

it("says in place when a signed-in session expires, and recovers once signed in again (#149)", async () => {
  vi.stubGlobal("fetch", fetchMock);
  const client = renderStatus();
  await waitFor(() => expect(client.getQueryData(["/api/auth/user"])).toEqual(user));
  expect(status().textContent).toBe("Signed in");
  authStatus = 401;
  await act(() => client.refetchQueries({ queryKey: ["/api/auth/user"] }));
  await waitFor(() => expect(status().textContent).toBe("Session expired · this page and your edits stay open; sign in again to save"));
  // The account stays loaded, so nothing that reads it is torn down.
  expect(client.getQueryData(["/api/auth/user"])).toEqual(user);
  const signIn = screen.getByRole("link", { name: "Sign in in a new tab" });
  expect(signIn.getAttribute("href")).toBe("/login");
  expect(signIn.getAttribute("target")).toBe("_blank");
  authStatus = 200;
  fireEvent.click(screen.getByRole("button", { name: "Check again" }));
  await waitFor(() => expect(status().textContent).toBe("Signed in"));
  expect(screen.queryByRole("button", { name: "Check again" })).toBeNull();
});

it("says the account is stale when it cannot be refreshed, and retries on request (#149)", async () => {
  vi.stubGlobal("fetch", fetchMock);
  const client = renderStatus();
  await waitFor(() => expect(client.getQueryData(["/api/auth/user"])).toEqual(user));
  authStatus = 503;
  await act(() => client.refetchQueries({ queryKey: ["/api/auth/user"] }));
  await waitFor(() => expect(status().textContent).toBe("Signed in · could not refresh your account; showing what was loaded"));
  authStatus = 200;
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  await waitFor(() => expect(status().textContent).toBe("Signed in"));
});

it("checks the session again when the connection comes back (#149)", async () => {
  vi.stubGlobal("fetch", fetchMock);
  const client = renderStatus();
  await waitFor(() => expect(client.getQueryData(["/api/auth/user"])).toEqual(user));
  act(() => void window.dispatchEvent(new Event("offline")));
  expect(status().textContent).toBe("Offline · this page stays open; reconnect to save");
  authStatus = 401;
  const calls = fetchMock.mock.calls.length;
  act(() => void window.dispatchEvent(new Event("online")));
  await waitFor(() => expect(fetchMock.mock.calls.length).toBeGreaterThan(calls));
  await waitFor(() => expect(status().textContent).toBe("Session expired · this page and your edits stay open; sign in again to save"));
});

it("counts edits that are not saved yet, and saves them after signing in again", async () => {
  let session = false;
  const scene: Scene = { id: "s", projectId: "p", title: "s", discipline: "stage", revision: 1, bounds: { width: 24, height: 12, depth: 18 }, settings: {}, objects: [] };
  const grid = { type: "set scene setting" as const, key: "blockout", value: { structureLocked: false, centreLine: 1, settingLine: 0, northAngle: 0 } };
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) =>
    !session ? Response.json({ error: "Unauthorized" }, { status: 401 })
      : url === "/api/auth/user" ? Response.json(user)
      : Response.json(init?.method === "POST" ? { ...scene, revision: 2 } : scene)));
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  client.setQueryData(["/api/auth/user"], user);
  client.setQueryData(["/api/scenes", "s"], scene);
  render(<QueryClientProvider client={client}><WorkspaceStatus /></QueryClientProvider>);
  await act(() => sceneOutboxes(client).for("s").edit([grid]));
  expect(status().textContent).toBe("Session expired · 1 change not saved yet; sign in again to save it");
  expect(screen.getByRole("link", { name: "Sign in in a new tab" }).getAttribute("target")).toBe("_blank");
  session = true;
  fireEvent.click(await screen.findByRole("button", { name: "Check again" }));
  await waitFor(() => expect(status().textContent).toBe("Signed in"));
  expect(sceneOutboxes(client).for("s").snapshot().count).toBe(0);
});

it.each([
  ["conflict", "1 change to Orbital not saved · the scene changed meanwhile", "Open the scene to choose", "Discard 1 change"],
  ["refused", "2 changes to Orbital not saved · Object lies outside the footprint", "Open the scene to see it", "Dismiss"],
] as const)("says on any page that held edits ended in a %s, with a way to the scene", async (kind, words, open, letGo) => {
  const scene: Scene = { id: "s", projectId: "p", title: "Orbital", discipline: "stage", revision: 1, bounds: { width: 24, height: 12, depth: 18 }, settings: {}, objects: [] };
  const grid = (centreLine: number) => ({ type: "set scene setting" as const, key: "blockout", value: { structureLocked: false, centreLine, settingLine: 0, northAngle: 0 } });
  const leaving = () => !window.dispatchEvent(new Event("beforeunload", { cancelable: true }));
  let online = false;
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
    if (!online) throw new TypeError("Failed to fetch");
    if (url === "/api/auth/user") return Response.json(user);
    if (init?.method === "POST") return Response.json({ error: "Object lies outside the footprint" }, { status: 422 });
    if (url.includes("/ops")) return Response.json([]);
    return Response.json({ ...scene, revision: kind === "conflict" ? 2 : 1 });
  }));
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  client.setQueryData(["/api/auth/user"], user);
  client.setQueryData(["/api/scenes", "s"], scene);
  render(<QueryClientProvider client={client}><WorkspaceStatus /></QueryClientProvider>);
  const box = sceneOutboxes(client).for("s"), note = screen.getByTestId("unsaved-elsewhere");
  // While Studio shows the scene, its own banner carries this.
  const close = box.watch(() => {});
  await act(() => box.edit([grid(1)]));
  if (kind === "refused") await act(() => box.edit([grid(2)]));
  act(close);
  expect(note.textContent).toBe("");
  online = true;
  act(() => void window.dispatchEvent(new Event("online")));
  await waitFor(() => expect(note.textContent).toBe(words));
  expect(status().textContent).toBe("Signed in · back online");
  expect(leaving()).toBe(true);
  expect(screen.getByRole("link", { name: open }).getAttribute("href")).toBe("/studio/s");
  expect(screen.getByRole("button", { name: letGo })).toBeTruthy();
  act(() => { box.watch(() => {}); });
  expect(note.textContent).toBe("");
  act(() => { box.dismissConflict(); box.dismissRefused(); });
});

it("lets go of an edit that ended unsaved while its scene was closed", async () => {
  const scene: Scene = { id: "s", projectId: "p", title: "Orbital", discipline: "stage", revision: 1, bounds: { width: 24, height: 12, depth: 18 }, settings: {}, objects: [] };
  vi.stubGlobal("fetch", vi.fn(async (_url: string, init?: RequestInit) => init?.method === "POST" ? Response.json({ error: "Refused" }, { status: 422 }) : Response.json(user)));
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  client.setQueryData(["/api/auth/user"], user);
  client.setQueryData(["/api/scenes", "s"], scene);
  render(<QueryClientProvider client={client}><WorkspaceStatus /></QueryClientProvider>);
  await act(() => sceneOutboxes(client).for("s").edit([{ type: "set scene setting", key: "blockout", value: { structureLocked: false, centreLine: 1, settingLine: 0, northAngle: 0 } }]));
  fireEvent.click(await screen.findByRole("button", { name: "Dismiss" }));
  expect(screen.getByTestId("unsaved-elsewhere").textContent).toBe("");
  expect(window.dispatchEvent(new Event("beforeunload", { cancelable: true }))).toBe(true);
});

it("a phone has one line for the state, opening the full words and actions and staying through recovery (#543)", async () => {
  vi.stubGlobal("matchMedia", (query: string) => ({ matches: query.includes("max-width: 639px"), addEventListener() {}, removeEventListener() {} }));
  vi.stubGlobal("fetch", fetchMock);
  const client = renderStatus();
  await waitFor(() => expect(client.getQueryData(["/api/auth/user"])).toEqual(user));
  // Nothing to do: the plain bar, with nothing to press.
  expect(screen.queryByTestId("button-status-details")).toBeNull();
  authStatus = 401;
  await act(() => client.refetchQueries({ queryKey: ["/api/auth/user"] }));
  const line = await screen.findByRole("button", { name: /Session expired · sign in/ });
  // The whole sentence is still what is announced, once.
  expect(status().textContent).toBe("Session expired · this page and your edits stay open; sign in again to save");
  expect(screen.queryByRole("link", { name: "Sign in in a new tab" })).toBeNull();
  fireEvent.click(line);
  const panel = await screen.findByRole("dialog", { name: "Workspace status details" });
  expect(panel.textContent).toContain("Session expired · this page and your edits stay open; sign in again to save");
  expect(screen.getByRole("link", { name: "Sign in in a new tab" }).getAttribute("target")).toBe("_blank");
  authStatus = 200;
  fireEvent.click(screen.getByRole("button", { name: "Check again" }));
  await waitFor(() => expect(status().textContent).toBe("Signed in"));
  expect(panel.isConnected).toBe(true);
  await waitFor(() => expect(panel.contains(document.activeElement)).toBe(true));
  fireEvent.keyDown(panel, { key: "Escape" });
  await waitFor(() => expect(screen.queryByTestId("button-status-details")).toBeNull());
});

it("a phone line counts every change that is not saved, whatever the state (#543)", async () => {
  vi.stubGlobal("matchMedia", (query: string) => ({ matches: query.includes("max-width: 639px"), addEventListener() {}, removeEventListener() {} }));
  const scene: Scene = { id: "s", projectId: "p", title: "Orbital", discipline: "stage", revision: 1, bounds: { width: 24, height: 12, depth: 18 }, settings: {}, objects: [] };
  const grid = (centreLine: number) => ({ type: "set scene setting" as const, key: "blockout", value: { structureLocked: false, centreLine, settingLine: 0, northAngle: 0 } });
  let refuse = false;
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
    if (init?.method === "POST") { if (!refuse) throw new TypeError("Failed to fetch"); return Response.json({ error: "Refused" }, { status: 422 }); }
    return Response.json(url === "/api/auth/user" ? user : scene);
  }));
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  client.setQueryData(["/api/auth/user"], user);
  client.setQueryData(["/api/scenes", "s"], scene);
  render(<QueryClientProvider client={client}><WorkspaceStatus /></QueryClientProvider>);
  const box = sceneOutboxes(client).for("s");
  await act(() => box.edit([grid(1)]));
  await act(() => box.edit([grid(2)]));
  expect(screen.getByTestId("button-status-details").textContent).toMatch(/^No reply · 2 not saved/);
  refuse = true;
  await act(async () => { await box.retry(); });
  await waitFor(() => expect(screen.getByTestId("button-status-details").textContent).toMatch(/^Signed in · \d not saved/));
  fireEvent.click(screen.getByTestId("button-status-details"));
  fireEvent.click(await screen.findByRole("button", { name: "Dismiss" }));
  expect(screen.getByTestId("unsaved-elsewhere").textContent).toBe("");
});
