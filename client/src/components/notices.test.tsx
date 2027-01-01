// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { focusManager, onlineManager, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { queryClient } from "@/lib/queryClient";
import type { Notice } from "@shared/schema";
import { MoreMenu } from "./app-shell-nav";
import { Notices } from "./notices";

const notice = (seq: number, over: Partial<Notice> = {}): Notice => ({
  id: `n${seq}`, seq, kind: "review_decision", text: `Ada approved Take ${seq}`, sceneId: "s1", sceneTitle: "Hall", at: "2026-12-02T09:00:00Z", href: "/studio/s1?review=1", read: false, ...over,
});
let waiting: { notices: number; proposals: number } | null;
let rows: Notice[], posts: { url: string; body: unknown }[];
beforeEach(() => {
  rows = []; posts = []; waiting = null;
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
    const answer = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json" } });
    if (init?.method === "POST") {
      posts.push({ url, body: JSON.parse(String(init.body)) });
      const through = (posts.at(-1)!.body as { through?: number }).through;
      rows = rows.map((n) => ({ ...n, read: n.read || (through !== undefined ? n.seq <= through : url.includes(`/${n.id}/`)) }));
      return answer({ unread: 0 });
    }
    if (url === "/api/auth/user") return answer({ id: "u1", email: "u@example.test", waiting });
    return answer(url === "/api/notifications" ? { notifications: rows, unread: rows.filter((n) => !n.read).length, cursor: Math.max(0, ...rows.map((n) => n.seq)) } : []);
  }));
  vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
  window.history.replaceState(null, "", "/dashboard");
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); queryClient.clear(); focusManager.setFocused(undefined); onlineManager.setOnline(true); });
const show = (node: JSX.Element) => render(<QueryClientProvider client={queryClient}>{node}</QueryClientProvider>);

it("shows unread notices, and clears each one when it is read", async () => {
  rows = [notice(2), notice(1), notice(0, { read: true })];
  show(<Notices />);
  expect((await screen.findByRole("heading")).textContent).toBe("Notices · 2 unread");
  expect(screen.getAllByTestId("notice")).toHaveLength(2);
  expect(screen.getByRole("link", { name: "Ada approved Take 2" }).getAttribute("href")).toBe("/studio/s1?review=1");
  fireEvent.click(screen.getByRole("button", { name: "Mark read: Ada approved Take 2" }));
  await waitFor(() => expect(screen.getByRole("heading").textContent).toBe("Notices · 1 unread"));
  fireEvent.click(screen.getByRole("button", { name: "Mark all read" }));
  await waitFor(() => expect(screen.queryByTestId("notices")).toBeNull());
  expect(posts).toEqual([{ url: "/api/notifications/n2/read", body: {} }, { url: "/api/notifications/read", body: { through: 2 } }]);
});

it("reads what arrived while the tab was away, on focus and on reconnect", async () => {
  show(<Notices />);
  await waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
  rows = [notice(1)];
  act(() => { focusManager.setFocused(false); focusManager.setFocused(true); });
  await screen.findByText("Ada approved Take 1");
  rows = [notice(2), ...rows];
  act(() => { onlineManager.setOnline(false); onlineManager.setOnline(true); });
  await screen.findByText("Ada approved Take 2");
});

it("opens from More with the ones already read, and takes focus", async () => {
  window.history.replaceState(null, "", "/dashboard?notices=1");
  rows = [notice(1, { read: true })];
  show(<Notices />);
  await screen.findByText("Ada approved Take 1");
  expect(document.activeElement).toBe(screen.getByRole("heading"));
  expect(screen.queryByRole("button")).toBeNull();
});

it("marks More with the unread count, in words too", async () => {
  rows = [notice(1)];
  show(<MoreMenu />);
  await screen.findByTestId("unread-notices");
  expect(screen.getByTestId("button-more").textContent).toContain("1 unread notice");
});

it("takes the count from the account answer, and asks for the notices only when they are shown or the tab comes back", async () => {
  rows = [notice(2), notice(1)]; waiting = { notices: 2, proposals: 0 };
  const lists = () => vi.mocked(fetch).mock.calls.filter(([url]) => url === "/api/notifications").length;
  show(<MoreMenu />);
  await waitFor(() => expect(screen.getByTestId("button-more").textContent).toContain("2 unread notices"));
  expect(lists()).toBe(0);
  rows = [notice(3), ...rows];
  act(() => { focusManager.setFocused(false); focusManager.setFocused(true); });
  await waitFor(() => expect(screen.getByTestId("button-more").textContent).toContain("3 unread notices"));
  expect(lists()).toBe(1);
});

it("does not ask for the notices when the account says none is unread, until they are opened or the tab comes back", async () => {
  const none = { notifications: [], unread: 0, cursor: -1 };
  const lists = () => vi.mocked(fetch).mock.calls.filter(([url]) => url === "/api/notifications").length;
  queryClient.setQueryData(["/api/notifications"], none);
  rows = [notice(1, { read: true })];
  show(<Notices />);
  await act(async () => {});
  expect(lists()).toBe(0);
  act(() => window.history.pushState(null, "", "/dashboard?notices=1"));
  await screen.findByText("Ada approved Take 1");
  expect(lists()).toBe(1);
  cleanup();
  window.history.replaceState(null, "", "/dashboard");
  queryClient.setQueryData(["/api/notifications"], none);
  rows = [notice(2)];
  show(<Notices />);
  act(() => { focusManager.setFocused(false); focusManager.setFocused(true); });
  await screen.findByText("Ada approved Take 2");
  expect(lists()).toBe(2);
});

it("does not call a count without its list an empty list", async () => {
  window.history.replaceState(null, "", "/dashboard?notices=1");
  queryClient.setQueryData(["/api/notifications"], { notifications: [], unread: 1, cursor: -1 });
  rows = [notice(1)];
  show(<Notices />);
  expect(screen.queryByText("No notices yet.")).toBeNull();
  expect(screen.queryByRole("button")).toBeNull();
  await screen.findByText("Ada approved Take 1");
});
