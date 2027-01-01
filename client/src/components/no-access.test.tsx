// Pages that did not open: only a 403 or 404 may say "You cannot open this".
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { onlineManager } from "@tanstack/react-query";
import { queryClient } from "@/lib/queryClient";
import App from "@/App";
import { LoadFailed } from "./no-access";
import { answerPaged } from "@/test/paged-answer";

globalThis.ResizeObserver ??= class {
  observe() {}
  unobserve() {}
  disconnect() {}
} as unknown as typeof ResizeObserver;
Element.prototype.scrollIntoView ??= () => {};

const user = { id: "user-access", email: "access@example.test", firstName: "Sam", lastName: "Fixture", subscriptionTier: "concept" };
/** The project page, with this answer to its own read. */
function openProject(answer: () => Response) {
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
    const path = new URL(String(input), "http://access.test").pathname;
    if (path === "/api/auth/user") return Response.json(user);
    if (path === "/api/sessions") return Response.json({ items: [], next: null, counts: { active: 0, archived: 0 } });
    return path === "/api/projects/project-7" ? answer() : answerPaged(String(input), () => Response.json([]));
  }));
  window.history.replaceState(null, "", "/projects/project-7");
  render(<App />);
}
const heading = (name: string) => screen.findByRole("heading", { level: 1, name });

beforeEach(() => {
  vi.stubGlobal("matchMedia", (query: string) => ({ matches: false, media: query, onchange: null, addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {}, dispatchEvent: () => false }));
});
afterEach(() => {
  cleanup();
  queryClient.clear();
  vi.unstubAllGlobals();
  onlineManager.setOnline(true);
  window.localStorage.clear();
  window.sessionStorage.clear();
  window.history.replaceState(null, "", "/");
});

it.each([403, 404])("says a project cannot be opened after a %i, with ways on", async (status) => {
  openProject(() => Response.json({ error: "Project not found" }, { status }));
  const title = await heading("You cannot open this project");
  expect(document.activeElement).toBe(title);
  expect(screen.getByText("It was deleted, or it belongs to another account.")).toBeTruthy();
  expect(screen.getByRole("link", { name: "All projects" }).getAttribute("href")).toBe("/dashboard?show=projects");
  expect(screen.getByRole("link", { name: "Recently deleted" }).getAttribute("href")).toBe("/recently-deleted");
  expect(screen.getByRole("button", { name: "Retry" })).toBeTruthy();
});

it.each([
  ["a server failure", () => Response.json({ error: "Storage unavailable" }, { status: 503 }), "Storage unavailable"],
  ["a request that got no answer", () => { throw new TypeError("Failed to fetch"); }, "Scenographist could not be reached. Check your connection."],
])("gives the reason for %s, never that the project is gone, and Retry opens it", async (_, fail, reason) => {
  let failing = true;
  openProject(() => failing ? fail() : Response.json({ id: "project-7", title: "Harbour", category: "stage-design", chatType: "concept" }));
  await heading("Project could not be opened");
  expect(screen.getByText(reason)).toBeTruthy();
  expect(screen.queryByText(/cannot open this|deleted|not found/i)).toBeNull();
  failing = false;
  fireEvent.click(screen.getByRole("button", { name: "Retry" }));
  await waitFor(() => expect(screen.queryByText("Project could not be opened")).toBeNull());
  expect((await screen.findAllByText("Harbour")).length).toBeGreaterThan(0);
});

it("a project opened with no connection says so, then opens by itself once there is one", async () => {
  openProject(() => Response.json({ id: "project-7", title: "Harbour", category: "stage-design", chatType: "concept" }));
  await screen.findAllByText("Harbour");
  act(() => {
    onlineManager.setOnline(false);
    window.history.pushState(null, "", "/projects");
  });
  queryClient.removeQueries({ queryKey: ["/api/projects", "project-7"] });
  act(() => window.history.pushState(null, "", "/projects/project-7"));
  await heading("Project could not be opened");
  expect(screen.getByText("Scenographist could not be reached. Check your connection.")).toBeTruthy();
  act(() => onlineManager.setOnline(true));
  expect((await screen.findAllByText("Harbour")).length).toBeGreaterThan(0);
});

it("offers sign-in when the session ended", () => {
  render(<LoadFailed thing="project" error={new Error('401: {"error":"Unauthorized"}')} onRetry={vi.fn()} others={null} />);
  expect(screen.getByRole("heading", { name: "Project could not be opened" })).toBeTruthy();
  expect(screen.getByRole("link", { name: "Sign in in a new tab" }).getAttribute("href")).toBe("/login");
});

it("says there is no page at an unknown address, not that something was deleted", async () => {
  openProject(() => Response.json([]));
  act(() => window.history.pushState(null, "", "/no-such-page"));
  await heading("You cannot open this page");
  expect(screen.getByText(/^There is no page at this address/)).toBeTruthy();
  expect(screen.getByRole("link", { name: "All projects" }).getAttribute("href")).toBe("/dashboard?show=projects");
  expect(screen.queryByText(/deleted/)).toBeNull();
});
