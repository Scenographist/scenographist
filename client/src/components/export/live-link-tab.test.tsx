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
  expect(screen.getByText(/Truss moved on both sides/)).toBeTruthy();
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
