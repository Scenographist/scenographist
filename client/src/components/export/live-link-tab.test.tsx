import { cleanup, render, screen, waitFor } from "@testing-library/react";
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

it("reads 'not installed' with disabled buttons when link state is unavailable", async () => {
  renderTab(new Response("{}", { status: 404 }));
  await waitFor(() => expect(screen.getAllByText("not installed")).toHaveLength(3));
  for (const name of ["Blender", "Unreal Engine", "Unity"]) expect(screen.getByText(name)).toBeTruthy();
  for (const b of screen.getAllByRole("button")) expect((b as HTMLButtonElement).disabled).toBe(true);
});

it("shows state, pending counts and a conflict row from the live-links route", async () => {
  renderTab(
    Response.json({
      clients: [
        { kind: "blender", state: "out of sync", sceneId: "s", sceneTitle: "Main stage", pendingIn: 2, pendingOut: 1, conflicts: [{ objectId: "truss", objectName: "Truss" }] },
        { kind: "unreal", state: "waiting", sceneId: null, sceneTitle: null, pendingIn: 0, pendingOut: 0, conflicts: [] },
        { kind: "unity", state: "connected", sceneId: "s", sceneTitle: "Main stage", pendingIn: 0, pendingOut: 0, conflicts: [] },
      ],
    }),
  );
  await waitFor(() => expect(screen.getByText("out of sync")).toBeTruthy());
  expect(screen.getByText("Pull changes (2)")).toBeTruthy();
  expect(screen.getByText("Push changes (1)")).toBeTruthy();
  expect(screen.getByText(/Truss moved on both sides/)).toBeTruthy();
});
