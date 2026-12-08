import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClientProvider } from "@tanstack/react-query";
import { afterEach, expect, it, vi } from "vitest";
import { queryClient } from "@/lib/queryClient";
import { ShareSheet } from "./share-sheet";

const respond = (status: number, body: unknown) =>
  Promise.resolve(new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } }));
const take = (n: number) => ({
  id: `take-${n}`,
  sceneId: "s1",
  parentTakeId: null,
  number: n,
  name: `Take ${n}`,
  summary: "",
  sceneRevision: n,
  thumbnailKey: null,
  thumbnailUrl: null,
  author: "You",
  createdAt: "2026-12-04T10:00:00Z",
  current: n === 2,
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  queryClient.clear();
});

it("lists the scene's real takes, newest first, and pins the latest by default", async () => {
  const posts: unknown[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn((url: string, init?: RequestInit) => {
      if (url.endsWith("/takes")) return respond(200, { takes: [take(1), take(2)], settings: {} });
      if (url.endsWith("/review-links") && init?.method === "POST") {
        posts.push(JSON.parse(init.body as string));
        return respond(201, { path: "/review/abc", token: "abc", link: {} });
      }
      return respond(200, []);
    }),
  );
  render(
    <QueryClientProvider client={queryClient}>
      <ShareSheet open onOpenChange={() => {}} sceneId="s1" />
    </QueryClientProvider>,
  );
  await waitFor(() => expect(screen.getByTestId("share-take").textContent).toContain("Take 2"));
  expect(screen.getByTestId("share-take").textContent).toContain("latest");
  fireEvent.click(screen.getByTestId("share-create"));
  await waitFor(() => expect(posts).toHaveLength(1));
  expect(posts[0]).toMatchObject({ takeId: "take-2", access: "comment" });
});

it("does not claim clipboard success when permission is denied", async () => {
  Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: vi.fn(async () => { throw new Error("Denied"); }) } });
  vi.stubGlobal("fetch", vi.fn((url: string, init?: RequestInit) => {
    if (url.endsWith("/takes")) return respond(200, { takes: [take(1)] });
    return init?.method === "POST" ? respond(201, { path: "/review/abc" }) : respond(200, []);
  }));
  render(<QueryClientProvider client={queryClient}><ShareSheet open onOpenChange={() => {}} sceneId="s1" /></QueryClientProvider>);
  await waitFor(() => expect((screen.getByTestId("share-create") as HTMLButtonElement).disabled).toBe(false));
  fireEvent.click(screen.getByTestId("share-create"));
  await screen.findByText("Link created. Copy or select it before closing this sheet.");
  expect(screen.queryByText(/^Copied\./)).toBeNull();
  expect(screen.getByLabelText("Created review link")).toBeTruthy();
});
