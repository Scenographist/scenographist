// A project chat opened by its address (#1368), against a synthetic server.
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import App from "@/App";
import { queryClient } from "@/lib/queryClient";

globalThis.ResizeObserver ??= class {
  observe() {}
  unobserve() {}
  disconnect() {}
} as unknown as typeof ResizeObserver;

const chat = (id: string) => ({ id, projectId: "p1", title: id, createdAt: "2026-12-20T10:00:00.000Z", updatedAt: "2026-12-20T10:00:00.000Z" });
let chats: () => Response;
const messagesRead = () => vi.mocked(fetch).mock.calls.map(([url]) => String(url)).filter((url) => url.endsWith("/messages"));
beforeEach(() => {
  queryClient.clear();
  vi.stubGlobal("matchMedia", (query: string) => ({ matches: false, media: query, addEventListener() {}, removeEventListener() {} }));
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
    const url = new URL(String(input), "http://chats.test");
    if (url.pathname === "/api/auth/user") return Response.json({ id: "u1", email: "chats@example.test", subscriptionTier: "concept" });
    if (url.pathname === "/api/stripe/products") return Response.json({ data: [] });
    if (url.pathname === "/api/projects/p1") return Response.json({ id: "p1", title: "Gallery study", category: "stage-design", chatType: "concept" });
    if (url.pathname === "/api/projects/p1/chats") return chats();
    return Response.json([]);
  }));
  // Read on an earlier visit, before the second chat was made.
  queryClient.setQueryData(["/api/projects", "p1", "chats"], [chat("first")]);
});
afterEach(() => { cleanup(); queryClient.clear(); vi.unstubAllGlobals(); window.history.replaceState(null, "", "/"); });
const show = (path: string) => { window.history.replaceState(null, "", path); render(<App />); };

it("opens a linked chat that an earlier list lacks, and no other one", async () => {
  chats = () => Response.json([chat("second"), chat("first")]);
  show("/projects/p1/conversations?chat=second");
  await waitFor(() => expect(messagesRead()).toEqual(["/api/chats/second/messages"]), { timeout: 10_000 });
  expect(screen.queryByTestId("linked-chat")).toBeNull();
}, 20_000);

it("says when the linked chat is gone or could not be looked for, and opens another only when asked", async () => {
  chats = () => Response.json({ error: "x" }, { status: 500 });
  show("/projects/p1/conversations?chat=second");
  await waitFor(() => expect(screen.getByTestId("linked-chat").textContent).toContain("could not be read"), { timeout: 10_000 });
  chats = () => Response.json([chat("first")]);
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  await waitFor(() => expect(screen.getByTestId("linked-chat").textContent).toContain("is not in this project any more. It was deleted."));
  expect(messagesRead()).toEqual([]);
  fireEvent.click(screen.getByRole("button", { name: "Open the newest chat" }));
  await waitFor(() => expect(messagesRead()).toEqual(["/api/chats/first/messages"]));
  expect(screen.queryByTestId("linked-chat")).toBeNull();
}, 20_000);
