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
