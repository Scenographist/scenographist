import { readFileSync } from "node:fs";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { WORKSPACE_TOOLS } from "@/components/workspace-help";
import { HELP_SHORTCUTS, helpArticles, publicArticles } from "@/lib/help-articles";
import { queryClient } from "@/lib/queryClient";
import { registerShortcut } from "@/lib/shortcuts";
import { publicHref } from "@shared/help-article";
import HelpPage from "./help";
import KnowledgePage from "./knowledge";

const user = { id: "user-help", email: "help@example.test" };
const show = (article?: string) => render(<QueryClientProvider client={queryClient}><HelpPage article={article} /></QueryClientProvider>);
const search = (value: string) => fireEvent.change(screen.getByRole("searchbox", { name: "Search help" }), { target: { value } });

beforeEach(() => {
  queryClient.setQueryData(["/api/auth/user"], user);
  vi.stubGlobal("fetch", vi.fn(async () => Response.json([])));
});
afterEach(() => {
  cleanup();
  queryClient.clear();
  vi.unstubAllGlobals();
  window.history.replaceState(null, "", "/");
});

it("shows the examples, every guide, the limits, every tool and the way to support", () => {
  show();
  const href = (name: string | RegExp) => screen.getByRole("link", { name }).getAttribute("href");
  for (const article of helpArticles.filter((entry) => entry.section !== "limits"))
    expect(href(new RegExp(`^${article.title}`))).toBe(`/help/${article.id}`);
  expect(within(screen.getByRole("region", { name: "What does not work yet" })).getAllByRole("listitem").length).toBeGreaterThan(3);
  expect(screen.getAllByRole("term").map((term) => term.textContent)).toEqual(WORKSPACE_TOOLS.map(([name]) => name));
  expect(screen.getByRole("button", { name: "Open the free sample" })).toBeTruthy();
  expect(screen.getByRole("button", { name: "Open the three-room recipe" })).toBeTruthy();
  expect(href("Read the exhibition revision guide")).toBe("/knowledge/exhibition/visitor-reveal");
  expect(href("Contact support")).toBe("/support.html");
});

it("lists the keys to learn, then the ones this page has now", () => {
  show();
  const keys = screen.getByRole("table", { name: "Keyboard shortcuts" });
  for (const { label } of HELP_SHORTCUTS) expect(within(keys).getByRole("rowheader", { name: label })).toBeTruthy();
  expect(within(keys).getByRole("row", { name: /^Save a typed size/ }).textContent).toBe("Save a typed sizeEnter");
  let off = () => {}, unavailable = () => {};
  act(() => {
    off = registerShortcut({ id: "test-here", label: "Works here", key: "mod+b", run() {} });
    unavailable = registerShortcut({ id: "test-off", label: "Off here", key: "z", run() {}, enabled: () => false });
  });
  expect(within(keys).getByRole("row", { name: /Works here/ }).textContent).toContain("⌘ / Ctrl+b");
  expect(within(keys).queryByRole("rowheader", { name: "Off here" })).toBeNull();
  act(() => { off(); unavailable(); });
});

it("searches in the page, says how many it found, and sends nothing", () => {
  show();
  search("change width");
  const results = within(screen.getByRole("list", { name: "Search results" }));
  expect(results.getByRole("link", { name: "Change one size and check it" }).getAttribute("href")).toBe("/help/change-one-size");
  expect(screen.getByRole("status").textContent).toMatch(/^\d+ results?$/);
  search("render queue");
  expect(screen.getByRole("list", { name: "Search results" }).textContent).toContain("No job is started by opening Queue.");
  search("xyzzy");
  expect(screen.getByRole("status").textContent).toBe("Nothing found. Try another word, or contact support.");
  expect(screen.getByRole("link", { name: "Contact support" })).toBeTruthy();
  search(" ");
  expect(screen.getByRole("heading", { name: "Learn from an example" })).toBeTruthy();
  expect(fetch).not.toHaveBeenCalled();
});

it.each([["recipe", "Open the three-room recipe"], ["three-room recipe", "Open the three-room recipe"], ["free sample", "Open the free sample"]])("finds and opens what %s names", (query, name) => {
  const opened = vi.fn();
  window.addEventListener("scenographist:new-scene", opened);
  show();
  search(query);
  const first = within(screen.getByRole("list", { name: "Search results" })).getAllByRole("listitem")[0];
  fireEvent.click(within(first).getByRole("button", { name }));
  expect(opened).toHaveBeenCalledOnce();
  window.removeEventListener("scenographist:new-scene", opened);
});

it("keeps the search for Back, and starts empty from a link", () => {
  window.history.replaceState(null, "", "/help");
  const page = (article?: string) => <QueryClientProvider client={queryClient}><HelpPage article={article} /></QueryClientProvider>;
  const { rerender } = render(page());
  const typed = () => (screen.getByRole("searchbox", { name: "Search help" }) as HTMLInputElement).value;
  search("take");
  const step = window.history.state;
  expect(JSON.stringify(step)).not.toContain("take");
  window.history.pushState(null, "", "/help/send-the-right-take");
  rerender(page("send-the-right-take"));
  window.history.pushState(null, "", "/help");
  rerender(page());
  expect(typed()).toBe("");
  rerender(page("send-the-right-take"));
  // jsdom goes back later; this is the history step Back returns to.
  window.history.replaceState(step, "", "/help");
  rerender(page());
  expect(typed()).toBe("take");
  window.history.replaceState(null, "", "/");
});

it("goes back to the scene open last, by its name once Studio has read it", () => {
  show();
  expect(screen.queryByRole("link", { name: /^Back to/ })).toBeNull();
  cleanup();
  window.localStorage.setItem("scenographist.shell.workspace", JSON.stringify({ account: user.id, id: "studio", href: "/studio/scene-7" }));
  show();
  expect(screen.getByRole("link", { name: "Back to your scene" }).getAttribute("href")).toBe("/studio/scene-7");
  cleanup();
  queryClient.setQueryData(["/api/scenes", "scene-7"], { id: "scene-7", title: "The reveal" });
  show();
  expect(screen.getByRole("link", { name: "Back to The reveal" })).toBeTruthy();
  expect(fetch).not.toHaveBeenCalled();
});

it("opens an article, and says so when there is none", () => {
  show("change-one-size");
  expect(screen.getByRole("heading", { level: 1, name: "Change one size and check it" })).toBeTruthy();
  expect(screen.getAllByRole("listitem")).toHaveLength(5);
  expect(document.body.textContent).toContain("Updated December 27, 2026");
  cleanup();
  show("gone");
  expect(screen.getByRole("heading", { level: 1, name: "Help article not found" })).toBeTruthy();
  expect(screen.getByRole("link", { name: "All help" }).getAttribute("href")).toBe("/help");
});

it("lists every public article at /knowledge, with a way to support", () => {
  window.history.replaceState(null, "", "/knowledge");
  render(<KnowledgePage />);
  expect(screen.getByRole("heading", { level: 1, name: "Help" })).toBeTruthy();
  expect(document.title).toBe("Scenographist Help");
  for (const article of publicArticles)
    expect(screen.getByRole("link", { name: article.title }).getAttribute("href")).toBe(publicHref(article));
  expect(screen.getByRole("link", { name: "Contact support" }).getAttribute("href")).toBe("/support.html");
  expect(document.head.querySelector('meta[name="robots"]')).toBeNull();
  expect(fetch).not.toHaveBeenCalled();
});

it("says so when a public address has no article, and keeps it out of search engines", () => {
  window.history.replaceState(null, "", "/knowledge/examples/gone");
  render(<KnowledgePage article="gone" />);
  expect(screen.getByRole("heading", { level: 1, name: "Help article not found" })).toBeTruthy();
  expect(screen.getByRole("link", { name: "All help" }).getAttribute("href")).toBe("/knowledge");
  expect(document.head.querySelector('meta[name="robots"]')?.getAttribute("content")).toBe("noindex, nofollow");
});

it("keeps the public chapters, with their workflow, at their new addresses", () => {
  window.history.replaceState(null, "", "/knowledge/exhibition/crew-drawing");
  render(<KnowledgePage article="crew-drawing" />);
  expect(document.title).toBe("Show the crew what changed - Scenographist Help");
  expect(screen.getByRole("heading", { name: "Show the crew what changed" })).toBeTruthy();
  expect(document.body.textContent).toContain("Change its width from 2.00 m to 2.20 m");
  expect(document.body.textContent).toContain("Reopen the prior take");
  expect(document.body.textContent).toContain("Workflow C06");
  expect(within(screen.getByRole("navigation", { name: "Revise an exhibition" })).getAllByRole("link").map((link) => link.getAttribute("href")))
    .toEqual(["/knowledge/exhibition/visitor-reveal", "/knowledge/exhibition/crew-drawing", "/knowledge/exhibition/second-medium"]);
});

it("gives the app its own title back, though the page arrived with the article's", () => {
  window.history.replaceState(null, "", "/knowledge/exhibition/crew-drawing");
  document.title = "Show the crew what changed - Scenographist Help";
  render(<KnowledgePage article="crew-drawing" />);
  cleanup();
  expect(document.title).toBe(/<title>([^<]*)<\/title>/.exec(readFileSync("client/index.html", "utf8"))![1]);
});
