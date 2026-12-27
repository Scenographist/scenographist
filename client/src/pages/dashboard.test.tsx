import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { getQueryFn } from "@/lib/queryClient";
import { Toaster } from "@/components/ui/toaster";
import { keepTypedBrief, readKeptBrief } from "@/lib/kept-brief";
import { handleShortcut, useShortcuts } from "@/lib/shortcuts";
import { NewSceneSheet } from "@/components/new-scene/new-scene-sheet";
import { CommandPalette } from "@/components/command-palette";
import type { DashboardScene } from "@shared/schema";
import Dashboard from "./dashboard";

// cmdk measures its list; jsdom has neither API.
globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} } as unknown as typeof ResizeObserver;
Element.prototype.scrollIntoView ??= () => {};

beforeEach(() => window.addEventListener("keydown", handleShortcut));
afterEach(() => {
  window.removeEventListener("keydown", handleShortcut);
  cleanup();
  vi.unstubAllGlobals();
});

const scene = (over: Partial<DashboardScene>): DashboardScene => ({
  id: "s1",
  projectId: "p1",
  title: "Scene",
  discipline: "stage",
  footprint: { width: 10, depth: 8, height: 6 },
  objectCount: 3,
  latestTake: null,
  stage: "blockout",
  latestReview: null,
  handoffFormats: [],
  updatedAt: "",
  ...over,
});
const fourScenes = [
  scene({ id: "a", title: "Opera stage", discipline: "stage" }),
  scene({ id: "b", title: "Freighter", discipline: "game" }),
  scene({ id: "c", title: "Terrace", discipline: "interior", stage: "handed_off", handoffFormats: ["IFC4", "CSV"] }),
  scene({ id: "d", title: "Pavilion", discipline: "architecture", stage: "brief" }),
];
const price = { state: "known", credits: 1, usd: 0.02, unit: "credits", minutes: 1, model: "m", readsImages: false, imagesNote: null };

let account = "account-a";
function serve(scenes: DashboardScene[] | "fail", calls: string[] = []) {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) => {
      calls.push(url);
      if (url === "/api/auth/user") return Response.json({ id: account, email: `${account}@example.test` });
      if (url === "/api/dashboard/scenes")
        return scenes === "fail" ? Response.json({ error: "Database unavailable" }, { status: 503 }) : Response.json(scenes);
      if (url === "/api/dashboard/needs-you") return Response.json({ reviews: null, comments: null, failedJobs: { count: 0, scenes: [] } });
      if (url === "/api/usage/scenes") return Response.json({ available: false, unit: null, rows: [] });
      if (url === "/api/projects") return Response.json([{ id: "p1", title: "Opera" }]);
      if (url.startsWith("/api/breakdowns/price")) return Response.json(price);
      return new Response("not found", { status: 404 });
    }),
  );
  return calls;
}
function renderDashboard(extra?: React.ReactNode) {
  const client = new QueryClient({ defaultOptions: { queries: { queryFn: getQueryFn({ on401: "throw" }), retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <Dashboard />
      {extra}
    </QueryClientProvider>,
  );
}
const key = (k: string, target: EventTarget = document.body, init: KeyboardEventInit = {}) =>
  act(() => {
    target.dispatchEvent(new KeyboardEvent("keydown", { key: k, bubbles: true, cancelable: true, ...init }));
  });

/** #362: the brief is From brief, one of the starts; open it as a person would. */
async function openBrief() {
  fireEvent.click(await screen.findByTestId("button-from-brief"));
  return screen.getByTestId("input-brief") as HTMLTextAreaElement;
}
/** #362: every card sits under All scenes (N), folded below Resume and Recent. */
async function openAllScenes() {
  const all = (await screen.findByTestId("all-scenes")) as HTMLDetailsElement;
  if (!all.open) fireEvent.click(within(all).getByText(/^All scenes/));
  await waitFor(() => expect(all.open).toBe(true));
  return all;
}

it("shows the handoff formats on each card in API order, or a dash when none", async () => {
  serve(fourScenes);
  renderDashboard();
  await openAllScenes();
  const terrace = await screen.findByTestId("scene-card-c");
  expect(within(terrace).getByTestId("handoff-formats").textContent).toBe("Handed off · IFC4 · CSV");
  expect(within(screen.getByTestId("scene-card-a")).getByTestId("handoff-formats").textContent).toBe("Handed off · —");
  expect(within(terrace).getByRole("list", { name: "Stage: Handed off" })).toBeTruthy();
});

it("finds scenes by name in All scenes, with / to reach the field and X to clear it", async () => {
  serve(fourScenes);
  renderDashboard();
  await screen.findByTestId("scene-card-a");
  const field = screen.getByLabelText("Search scenes by name", { selector: "input" }) as HTMLInputElement;
  const all = screen.getByTestId("all-scenes") as HTMLDetailsElement;
  // Above the list it narrows, so it does not move while the person types.
  expect(field.compareDocumentPosition(within(all).getByTestId("scene-card-a")) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  key("/");
  await waitFor(() => expect(document.activeElement).toBe(field));
  expect(all.open).toBe(true);
  const title = fourScenes[0].title;
  fireEvent.change(field, { target: { value: `  ${title.toUpperCase()} ` } });
  expect(screen.getByTestId("scene-count").textContent).toBe("1 of 4 scenes");
  expect(screen.getByTestId(`scene-card-${fourScenes[0].id}`)).toBeTruthy();
  expect((screen.getByTestId("all-scenes") as HTMLDetailsElement).open).toBe(true);
  fireEvent.change(field, { target: { value: "zz-none" } });
  expect(screen.getByTestId("all-scenes").textContent).toContain("No scenes match “zz-none”.");
  // Typing x in the field is text; on the page it clears.
  key("x", field);
  expect(screen.getByTestId("scene-count").textContent).toBe("0 of 4 scenes");
  // Clear filters goes with its message; the field has the focus instead of the page.
  const clear = within(all).getByRole("button", { name: "Clear filters" });
  clear.focus();
  fireEvent.click(clear);
  expect(document.activeElement).toBe(field);
  expect(field.value).toBe("");
  fireEvent.change(field, { target: { value: "zz-none" } });
  field.blur();
  key("x");
  expect(field.value).toBe("");
  expect(screen.getByTestId("scene-count").textContent).toBe("4 of 4 scenes");
});

it("counts filtered scenes and clears filters with the button, the no-match message and X", async () => {
  serve(fourScenes);
  renderDashboard();
  await screen.findByTestId("scene-card-a");
  expect(screen.getByTestId("scene-count").textContent).toBe("4 of 4 scenes");
  expect(screen.queryByRole("button", { name: "Clear" })).toBeNull();

  fireEvent.change(screen.getByLabelText("Filter by discipline"), { target: { value: "interior" } });
  expect(screen.getByTestId("scene-count").textContent).toBe("1 of 4 scenes");
  expect(screen.queryByTestId("scene-card-a")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Clear" }));
  expect(screen.getByTestId("scene-count").textContent).toBe("4 of 4 scenes");

  fireEvent.change(screen.getByLabelText("Filter by discipline"), { target: { value: "film" } });
  expect(screen.getByText("No scenes match these filters.")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Clear filters" }));
  expect(screen.getByTestId("scene-count").textContent).toBe("4 of 4 scenes");

  fireEvent.change(screen.getByLabelText("Filter by stage"), { target: { value: "brief" } });
  fireEvent.change(screen.getByLabelText("Handoff formats"), { target: { value: "IFC4" } });
  expect(screen.getByTestId("scene-count").textContent).toBe("0 of 4 scenes");
  // X is ignored while typing in the brief, even with a filter active.
  key("x", await openBrief());
  expect(screen.getByTestId("scene-count").textContent).toBe("0 of 4 scenes");
  key("x");
  expect(screen.getByTestId("scene-count").textContent).toBe("4 of 4 scenes");
  expect((screen.getByLabelText("Filter by stage") as HTMLSelectElement).value).toBe("all");
  expect((screen.getByLabelText("Handoff formats") as HTMLSelectElement).value).toBe("all");
});

it("counts a single scene in the singular", async () => {
  serve([fourScenes[0]]);
  renderDashboard();
  await screen.findByTestId("scene-card-a");
  expect(screen.getByTestId("scene-count").textContent).toBe("1 of 1 scene");
});

it("offers a newcomer Try a sample first, then Start blank and From brief, with the five stages beside the task", async () => {
  serve([]);
  const { opened, stop } = recordOpens();
  renderDashboard();
  const firstRun = await screen.findByTestId("first-run");
  expect(screen.getByTestId("scenes-status").textContent).toBe("No scenes yet · nothing unsaved");
  const sample = within(firstRun).getByRole("button", { name: /^Try a sample/ });
  // Initial focus is the primary start, so Enter opens it.
  await waitFor(() => expect(document.activeElement).toBe(sample));
  expect(sample.className).toContain("bg-primary");
  for (const name of [/^Start blank/, /from brief/i]) expect(within(firstRun).getByRole("button", { name }).className).not.toContain("bg-primary");
  // Zero counters, usage and filters are folded into Scene options.
  expect(screen.queryByRole("region", { name: "Needs you" })).toBeNull();
  expect(screen.queryByLabelText("Filter by discipline")).toBeNull();
  expect(screen.getByTestId("scene-options").textContent).toContain("folded while empty");
  const items = within(within(firstRun).getByRole("list", { name: "Scene stages" })).getAllByRole("listitem", { hidden: true });
  expect(items.map((li) => li.textContent?.slice(0, 12))).toEqual([
    expect.stringContaining("Brief"),
    expect.stringContaining("Blockout"),
    expect.stringContaining("Dressed"),
    expect.stringContaining("Lit"),
    expect.stringContaining("Handed off"),
  ]);
  expect(within(screen.getByTestId("beside-this-step")).getByTestId("beside-spend").textContent).toContain("Spend on this path · 0 credits");
  // The sample's own plan, and its first edit named beside it.
  const plan = within(firstRun).getByRole("img", { name: /^Harbour light exhibition plan: Arrival, Archive, Reveal, with Opening A and Opening B/ });
  expect(plan.querySelectorAll("[data-room]")).toHaveLength(3);
  expect(plan.querySelectorAll("[data-opening]")).toHaveLength(2);
  expect(within(firstRun).getByText("Sample · 3 rooms · 1 route · 3 stops")).toBeTruthy();
  expect(within(screen.getByRole("list", { name: "First scene steps" })).getAllByRole("listitem").map((li) => li.textContent)).toEqual([
    "1Open the sample · Try a sample · ↵",
    "2One edit: widen Opening B to 2.20 m · Pick it · Width",
    "3Undo it · Undo scene edit · ⌘Z",
    "4Saved as you go · Studio header",
    "5Reopen from Studio · Resume",
    "6Hand off a revision · Studio · Export",
  ]);
  expect(screen.getByRole("link", { name: "Studio tool guide" }).getAttribute("href")).toBe("/help");
  fireEvent.click(sample);
  fireEvent.click(within(firstRun).getByRole("button", { name: /^Start blank/ }));
  expect(opened).toEqual([{ projectId: "p1", start: "harbour-light" }, { projectId: "p1", start: "blank" }]);
  stop();
});

it("draws the newest scene's objects inside its Resume plan, and only the footprint without them", async () => {
  const room: [number, number][] = [[-5, -4], [0, -4], [0, 0], [-5, 0]];
  serve([scene({ id: "planned", footprint: { width: 10, depth: 8, height: 6 }, plan: [room, room.map(([x, z]) => [x + 5, z] as [number, number])] })]);
  renderDashboard();
  const shapes = Array.from((await screen.findByTestId("resume-preview")).querySelectorAll("polygon"));
  // 10 m across 100 units, centred: the first room fills the upper left quarter.
  expect(shapes.map((shape) => shape.getAttribute("points"))).toEqual(["0,10 50,10 50,50 0,50", "50,10 100,10 100,50 50,50"]);
  cleanup();
  serve([scene({ id: "older-server" })]);
  renderDashboard();
  const preview = await screen.findByTestId("resume-preview");
  expect(preview.querySelectorAll("polygon")).toHaveLength(0);
  expect(preview.querySelector("rect")).toBeTruthy();
});

it.each([
  ["a JSON body", () => Response.json({ error: "Database unavailable" }, { status: 503 }), "Database unavailable"],
  ["an HTML page", () => new Response("<html>Bad gateway</html>", { status: 502 }), "Scenographist is not answering right now."],
  ["no reply", () => Promise.reject(new TypeError("Failed to fetch")), "Scenographist could not be reached. Check your connection."],
])("says why a list failed in plain words for %s", async (_name, answer, text) => {
  vi.stubGlobal("fetch", vi.fn(async (url: string) =>
    url === "/api/auth/user" ? Response.json({ id: "account-plain", email: "account-plain@example.test" }) : answer()));
  renderDashboard();
  const failed = await screen.findByTestId("scenes-failed");
  expect(failed.textContent).toContain(text);
  expect(failed.textContent).not.toMatch(/Failed to fetch|\{"|<html|50[23]:/);
});

it("shows a returning artist Resume on the last saved scene, then the start row, four recent rows and All scenes", async () => {
  const many = Array.from({ length: 12 }, (_, i) =>
    scene({ id: `m${i}`, title: `Scene ${i}`, updatedAt: new Date(Date.UTC(2026, 11, 1 + i)).toISOString(), stage: i === 10 ? "handed_off" : "blockout" }),
  );
  serve(many);
  const { opened, stop } = recordOpens();
  renderDashboard();
  const resume = await screen.findByTestId("resume");
  expect(within(resume).getByRole("heading", { name: "Scene 11" })).toBeTruthy();
  expect(within(resume).getByTestId("resume-saved").textContent).toMatch(/^Saved .+ · Studio$/);
  expect(within(resume).getByRole("img").getAttribute("aria-label")).toBe("Plan footprint 10.0 m by 8.0 m");
  const link = within(resume).getByRole("link", { name: /^Resume/ });
  expect(link.getAttribute("href")).toBe("/studio/m11");
  await waitFor(() => expect(document.activeElement).toBe(link));
  const rows = within(screen.getByTestId("recent-scenes")).getAllByRole("listitem");
  expect(rows.map((r) => r.querySelector("a > span")?.textContent)).toEqual(["Scene 10", "Scene 9", "Scene 8", "Scene 7"]);
  expect(rows[0].textContent).toContain("Handed off");
  expect(rows[0].textContent).not.toContain("not handed off");
  expect(rows[1].textContent).toContain("Blockout · not handed off");
  expect(within(screen.getByTestId("all-scenes")).getByText("All scenes (12)")).toBeTruthy();
  expect(screen.getByTestId("scenes-status").textContent).toMatch(/^12 scenes · last saved/);
  expect(within(resume).getByRole("link", { name: "Open the project" }).getAttribute("href")).toBe("/projects/p1");
  fireEvent.click(within(screen.getByTestId("start-row")).getByRole("button", { name: /^Continue/ }));
  key("n");
  key("b");
  expect(opened).toEqual([{ projectId: "p1" }, { projectId: "p1" }, { projectId: "p1", start: "blank" }]);
  key("f");
  expect(screen.getByRole("region", { name: "Brief" })).toBeTruthy();
  expect(screen.getByTestId("button-from-brief").getAttribute("aria-expanded")).toBe("true");
  stop();
});

it.each([
  ["after the palette closed onto the page", false, false, "button-resume"],
  ["while the palette is open over nothing focused", true, false, "button-resume"],
  ["while the palette is open over a control in use", true, true, "opener"],
])("initial focus when the list arrives %s (#543)", async (_when, whileOpen, fromControl, target) => {
  serve(fourScenes);
  const answer = fetch;
  let arrive!: () => void;
  const listed = new Promise<void>((resolve) => { arrive = resolve; });
  vi.stubGlobal("fetch", vi.fn(async (url: string) => {
    if (url === "/api/dashboard/scenes") await listed;
    return answer(url);
  }));
  render(<main><button data-testid="opener">Opener</button><CommandPalette /></main>);
  renderDashboard();
  if (fromControl) screen.getByTestId("opener").focus();
  fireEvent.keyDown(window, { key: "k", ctrlKey: true });
  if (whileOpen) {
    await act(async () => arrive());
    await waitFor(() => expect(document.querySelector("[data-testid=button-resume]")).toBeTruthy());
    expect(screen.getByRole("dialog").contains(document.activeElement)).toBe(true);
  }
  fireEvent.keyDown(document.activeElement!, { key: "Escape" });
  if (!whileOpen) {
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("main")));
    await act(async () => arrive());
  }
  await waitFor(() => expect(document.activeElement).toBe(screen.getByTestId(target)));
});

it("states the brief's price before it runs, and continues free when assisted breakdown is unavailable", async () => {
  serve([]);
  renderDashboard();
  const choice = await screen.findByTestId("start-brief");
  // The capability probe 404s in this stub: unknown never enables paid work.
  await waitFor(() => expect(within(choice).getByTestId("brief-start-price").textContent).toContain("Assisted breakdown unavailable here"));
  expect(within(choice).getByTestId("brief-start-price").textContent).toContain("Continue free: the brief is kept and you write its rows by hand · 0 credits");
  const toggle = within(choice).getByRole("button", { name: /Continue free from brief/ });
  fireEvent.click(toggle);
  expect(toggle.getAttribute("aria-expanded")).toBe("true");
  const brief = screen.getByTestId("input-brief") as HTMLTextAreaElement;
  fireEvent.change(brief, { target: { value: longBrief } });
  // Closing only folds it away: the text is kept.
  fireEvent.click(within(choice).getByRole("button", { name: /Close brief/ }));
  expect(screen.queryByRole("region", { name: "Brief" })).toBeNull();
  fireEvent.click(within(choice).getByRole("button", { name: /from brief/i }));
  expect(brief.value).toBe(longBrief);
});

it("restores the kept brief on opening, and an untouched empty brief never drops one another tab keeps (#514)", async () => {
  localStorage.clear();
  serve([]);
  const first = renderDashboard();
  const empty = await openBrief();
  expect(empty.value).toBe("");
  // Another tab of this account keeps a brief; this one is only folded and opened.
  const other = { brief: longBrief, discipline: "film", references: [], projectId: "", newName: null, open: true, savedAt: "2026-01-01T10:00:00.000Z" };
  localStorage.setItem("scenographist:brief:kept:account-a", JSON.stringify(other));
  fireEvent.click(screen.getByTestId("button-from-brief"));
  fireEvent.click(screen.getByTestId("button-from-brief"));
  expect(JSON.parse(localStorage.getItem("scenographist:brief:kept:account-a")!)).toEqual(other);
  first.unmount();
  renderDashboard();
  await waitFor(() => expect((screen.getByTestId("input-brief") as HTMLTextAreaElement).value).toBe(longBrief));
  expect(screen.getByRole("region", { name: "Brief" })).toBeTruthy();
  // Not kept today, so its time comes with its date; an edit now is today's.
  expect(screen.getByTestId("brief-kept").textContent).toContain("2026");
  // Folding it keeps the text and its time.
  fireEvent.click(await screen.findByTestId("button-from-brief"));
  expect(JSON.parse(localStorage.getItem("scenographist:brief:kept:account-a")!)).toMatchObject({ brief: longBrief, open: false, savedAt: other.savedAt });
  fireEvent.change(screen.getByTestId("input-brief"), { target: { value: `${longBrief} More.` } });
  await waitFor(() => expect(screen.getByTestId("brief-kept").textContent).toMatch(/^Draft kept \D{0,3}\d{1,2}\D\d{2}\D/));
  expect(screen.getByTestId("brief-kept").textContent).not.toContain(String(new Date().getFullYear()));
  localStorage.clear();
});

it("an empty brief takes up the words kept from the New scene sheet, with their pictures", async () => {
  localStorage.clear();
  serve([]);
  renderDashboard();
  const box = await openBrief();
  const key = "users/account-a/2026-01-01/plan.png";
  act(() => { keepTypedBrief("account-a", { brief: "Typed in the sheet.", discipline: "stage", references: [{ key, name: "Reference 1", ref: { kind: "asset", key } }], projectId: "", newName: null, open: true, savedAt: "2026-12-27T10:00:00.000Z" }); });
  await waitFor(() => expect(box.value).toBe("Typed in the sheet."));
  expect(screen.getByRole("list", { name: "References" }).textContent).toContain("Reference 1");
  expect(readKeptBrief("account-a")).toMatchObject({ brief: "Typed in the sheet.", references: [{ key }] });
  localStorage.clear();
});

it("with storage full, an edit in New scene changes the words here and leaves the details it does not show", async () => {
  localStorage.clear();
  serve([]);
  const full = vi.spyOn(localStorage, "setItem").mockImplementation(() => { throw new DOMException("full", "QuotaExceededError"); });
  try {
    renderDashboard(<NewSceneSheet />);
    const box = await openBrief();
    fireEvent.change(box, { target: { value: longBrief } });
    fireEvent.click(await screen.findByText("Saved draft and experience details"));
    fireEvent.change(screen.getByLabelText("Audience"), { target: { value: "Families" } });
    const sheet = async () => within(await screen.findByRole("dialog", { name: "New scene" }));
    fireEvent.click(screen.getByTestId("button-start-breakdown"));
    fireEvent.click(await (await sheet()).findByRole("button", { name: "Back to the brief" }));
    fireEvent.change((await sheet()).getByLabelText("Brief"), { target: { value: `${longBrief} More.` } });
    fireEvent.click((await sheet()).getByRole("button", { name: "Clear draft" }));
    expect(box.value).toBe("");
    fireEvent.click((await sheet()).getByRole("button", { name: "Undo clear" }));
    fireEvent.click((await sheet()).getByRole("button", { name: "Close" }));
    fireEvent.click(await screen.findByRole("button", { name: "Close anyway" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(box.value).toBe(`${longBrief} More.`);
    expect(screen.getByLabelText("Audience")).toHaveProperty("value", "Families");
    expect(screen.getByTestId("brief-kept").textContent).toBe("Draft not kept · this browser blocks storage or has no room for it");
  } finally { full.mockRestore(); }
  // With room again, the next change keeps all of it.
  fireEvent.change(screen.getByTestId("input-brief"), { target: { value: "A hall." } });
  expect(readKeptBrief("account-a")).toMatchObject({ brief: "A hall.", fields: { audience: "Families" } });
  localStorage.clear();
});

it("a new project named in New scene is the brief's here too, until another is chosen", async () => {
  localStorage.clear();
  serve([]);
  localStorage.setItem("scenographist:brief:kept:account-a", JSON.stringify({ brief: longBrief, discipline: "stage", references: [], projectId: "", newName: "Gala", open: true, savedAt: "2026-01-01T10:00:00.000Z" }));
  renderDashboard(<NewSceneSheet />);
  expect(await screen.findByTestId("input-new-project-name")).toHaveProperty("value", "Gala");
  const picker = screen.getByLabelText<HTMLSelectElement>("Project");
  expect(picker.selectedOptions[0].textContent).toBe("New project…");
  expect(screen.queryByText("No projects yet · confirmed")).toBeNull();
  fireEvent.change(picker, { target: { value: "p1" } });
  expect(screen.queryByTestId("input-new-project-name")).toBeNull();
  fireEvent.change(picker, { target: { value: "" } });
  fireEvent.click(screen.getByTestId("button-start-breakdown"));
  const sheet = within(await screen.findByRole("dialog", { name: "New scene" }));
  fireEvent.click(await sheet.findByRole("button", { name: "Back to the brief" }));
  await waitFor(() => expect(sheet.getByLabelText<HTMLSelectElement>("Project").selectedOptions[0].textContent).toBe("New project…"));
  expect(sheet.getByLabelText("Name of the new project")).toHaveProperty("value", "Gala");
  localStorage.clear();
});

it("offers PNG, JPEG and WebP only, and says so for another file without sending it", async () => {
  localStorage.clear();
  const calls = serve([]);
  renderDashboard(<Toaster />);
  await openBrief();
  const field = screen.getByTestId<HTMLInputElement>("input-reference");
  expect(field.accept).toBe("image/png,image/jpeg,image/webp");
  fireEvent.change(field, { target: { files: [new File(["x"], "loop.gif", { type: "image/gif" })] } });
  expect(await screen.findByText("“loop.gif” cannot be a reference image. Use PNG, JPEG or WebP images")).toBeTruthy();
  expect(calls).not.toContain("/api/assets");
});

it("keeps a resumed draft's details, size and project while the person works elsewhere", async () => {
  localStorage.clear();
  serve([]);
  const page = globalThis.fetch;
  const draft = (projectId: string, brief: string, audience: string) => ({ projectId, version: 4, brief, discipline: "film", references: [], updatedAt: "",
    fields: { audience, access: "Step-free" }, fixedDimensions: { width: 12, depth: 8, height: 4 } });
  const drafts: Record<string, ReturnType<typeof draft>> = { opera: draft("opera", longBrief, "Families"), fair: draft("fair", `${longBrief} For the fair.`, "Trade visitors") };
  let projects = [{ id: "opera", title: "Opera" }, { id: "fair", title: "Fair" }];
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
    const id = /^\/api\/projects\/(\w+)\/brief-draft$/.exec(url)?.[1];
    if (url === "/api/projects") return Response.json(projects);
    if (!id) return page(url, init);
    if (init?.method !== "PUT") return Response.json(drafts[id]);
    const { baseVersion, mutationId: _, ...body } = JSON.parse(String(init.body));
    if (baseVersion !== drafts[id].version) return Response.json({ error: "stale", details: { draft: drafts[id] } }, { status: 409 });
    drafts[id] = { ...body, projectId: id, version: baseVersion + 1, updatedAt: "" };
    return Response.json({ draft: drafts[id] });
  }));
  const press = async (name: string) => { fireEvent.click(await screen.findByRole("button", { name })); };
  const first = renderDashboard();
  const brief = await openBrief();
  fireEvent.click(await screen.findByText("Saved draft and experience details"));
  await press("Resume saved draft");
  await waitFor(() => expect(brief.value).toBe(longBrief));
  fireEvent.change(brief, { target: { value: `${longBrief} Two long benches.` } });
  first.unmount();
  // Work in the other project puts it first in the list.
  projects = projects.reverse();
  renderDashboard();
  fireEvent.click(await screen.findByText("Saved draft and experience details"));
  expect((screen.getByTestId("input-brief") as HTMLTextAreaElement).value).toBe(`${longBrief} Two long benches.`);
  expect(screen.getByLabelText("Audience")).toHaveProperty("value", "Families");
  await press("Save draft");
  await screen.findByText("Draft saved.");
  expect(drafts.opera).toMatchObject({ version: 5, brief: `${longBrief} Two long benches.`, fields: { audience: "Families", access: "Step-free" }, fixedDimensions: { width: 12, depth: 8, height: 4 } });
  expect(drafts.fair.version).toBe(4);
  // Clearing takes the details and the link to that draft with the text; undo brings them back.
  fireEvent.click(screen.getByRole("button", { name: "Clear draft" }));
  expect(screen.getByLabelText("Audience")).toHaveProperty("value", "");
  fireEvent.click(screen.getByRole("button", { name: "Undo clear" }));
  expect(screen.getByLabelText("Audience")).toHaveProperty("value", "Families");
  expect(JSON.parse(localStorage.getItem("scenographist:brief:kept:account-a")!).base).toMatchObject({ projectId: "opera", version: 5 });
  localStorage.clear();
});

it("a save answered after Clear draft does not link the next brief to that draft", async () => {
  localStorage.clear();
  serve([]);
  const page = globalThis.fetch;
  let stored: { version: number; brief: string } | null = null, reply: (() => void) | undefined, held = true;
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
    if (url === "/api/projects") return Response.json([{ id: "opera", title: "Opera" }]);
    if (!url.endsWith("/brief-draft")) return page(url, init);
    if (init?.method !== "PUT") return stored ? Response.json(stored) : new Response("{}", { status: 404 });
    const { baseVersion, mutationId: _, ...body } = JSON.parse(String(init.body));
    if (baseVersion !== (stored?.version ?? 0)) return Response.json({ error: "stale", details: { draft: stored } }, { status: 409 });
    stored = { ...body, projectId: "opera", version: baseVersion + 1, updatedAt: "" };
    if (held) await new Promise<void>(resolve => { reply = resolve; });
    return Response.json({ draft: stored });
  }));
  renderDashboard();
  const brief = await openBrief();
  fireEvent.change(brief, { target: { value: longBrief } });
  fireEvent.click(await screen.findByText("Saved draft and experience details"));
  fireEvent.click(screen.getByRole("button", { name: "Save draft" }));
  await waitFor(() => expect(reply).toBeTruthy());
  fireEvent.click(screen.getByRole("button", { name: "Clear draft" }));
  held = false;
  await act(async () => reply!());
  fireEvent.change(brief, { target: { value: "Another brief" } });
  fireEvent.click(screen.getByRole("button", { name: "Save draft" }));
  expect(await screen.findByText("Which draft version should you continue with?")).toBeTruthy();
  expect(stored).toMatchObject({ version: 1, brief: longBrief });
  localStorage.clear();
});

it("a save does not take the device copy back from another tab's newer text", async () => {
  localStorage.clear();
  serve([]);
  const page = globalThis.fetch;
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
    if (url === "/api/projects") return Response.json([{ id: "opera", title: "Opera" }]);
    if (!url.endsWith("/brief-draft")) return page(url, init);
    if (init?.method !== "PUT") return new Response("{}", { status: 404 });
    const { baseVersion, mutationId: _, ...body } = JSON.parse(String(init.body));
    return Response.json({ draft: { ...body, projectId: "opera", version: baseVersion + 1, updatedAt: "" } });
  }));
  renderDashboard();
  fireEvent.change(await openBrief(), { target: { value: longBrief } });
  fireEvent.click(await screen.findByText("Saved draft and experience details"));
  const key = "scenographist:brief:kept:account-a";
  const theirs = JSON.stringify({ ...JSON.parse(localStorage.getItem(key)!), brief: "Newer text of the other tab" });
  localStorage.setItem(key, theirs);
  act(() => { window.dispatchEvent(new StorageEvent("storage", { key })); });
  fireEvent.click(screen.getByRole("button", { name: "Save draft" }));
  await screen.findByText("Draft saved.");
  expect(localStorage.getItem(key)).toBe(theirs);
  localStorage.clear();
});

it("shows a loading status, then a load failure that R retries", async () => {
  const calls = serve("fail");
  renderDashboard();
  expect(screen.getByRole("status", { name: "Loading scenes" })).toBeTruthy();
  const alert = await screen.findByTestId("scenes-failed");
  expect(alert.getAttribute("role")).toBe("alert");
  expect(alert.textContent).toContain("Scenes did not load");
  expect(alert.textContent).toContain("No scene was deleted");
  expect(alert.textContent).toContain("Database unavailable");
  expect(screen.getByTestId("scenes-status").textContent).toBe("List not loaded");
  const before = calls.filter((c) => c === "/api/dashboard/scenes").length;
  key("r");
  await waitFor(() => expect(calls.filter((c) => c === "/api/dashboard/scenes").length).toBe(before + 1));
  expect(screen.getByRole("button", { name: "Retry" })).toBeTruthy();
});

it("keeps the last listed scene and New scene open when the list fails, and Retry restores Resume in place", async () => {
  localStorage.clear();
  serve(fourScenes);
  const first = renderDashboard();
  await screen.findByTestId("resume");
  first.unmount();
  const calls = serve("fail");
  const { opened, stop } = recordOpens();
  renderDashboard();
  const failed = await screen.findByTestId("scenes-failed");
  expect(within(failed).getByRole("link", { name: "Open Opera stage" }).getAttribute("href")).toBe("/studio/a");
  fireEvent.click(within(failed).getByRole("button", { name: /^New scene/ }));
  expect(opened).toEqual([{ projectId: "p1" }]);
  // The brief opens from the failed state too, and survives the retry.
  fireEvent.click(screen.getByRole("button", { name: /^More brief options/ }));
  const brief = screen.getByTestId("input-brief") as HTMLTextAreaElement;
  fireEvent.change(brief, { target: { value: longBrief } });
  serve(fourScenes, calls);
  fireEvent.click(within(failed).getByRole("button", { name: /^Retry/ }));
  expect(await screen.findByTestId("resume")).toBeTruthy();
  expect(screen.queryByTestId("scenes-failed")).toBeNull();
  expect(screen.getByTestId("input-brief")).toBe(brief);
  expect(brief.value).toBe(longBrief);
  stop();
  localStorage.clear();
});

it("never shows another account's last scene when the list fails on a shared device", async () => {
  localStorage.clear();
  account = "account-a";
  serve(fourScenes);
  const first = renderDashboard();
  await screen.findByTestId("resume");
  await waitFor(() => expect(localStorage.getItem("scenographist:scenes:last:account-a")).toContain("Opera stage"));
  first.unmount();
  account = "account-b";
  serve("fail");
  renderDashboard();
  const failed = await screen.findByTestId("scenes-failed");
  await new Promise((r) => setTimeout(r, 20));
  expect(failed.textContent).not.toContain("Opera stage");
  expect(within(failed).queryByRole("link", { name: /^Open / })).toBeNull();
  account = "account-a";
  localStorage.clear();
});

it("does not retry with R while the scene list loaded", async () => {
  const calls = serve(fourScenes);
  renderDashboard();
  await screen.findByTestId("scene-card-a");
  const count = () => calls.filter((c) => c === "/api/dashboard/scenes").length;
  const before = count();
  key("r");
  await new Promise((r) => setTimeout(r, 20));
  expect(count()).toBe(before);
});

it("opens the brief with F, lets f and n be typed there, and starts with ⌘⏎ only when ready", async () => {
  serve(fourScenes);
  const opened: unknown[] = [];
  const listener = (e: Event) => opened.push((e as CustomEvent).detail);
  window.addEventListener("scenographist:new-scene", listener);
  renderDashboard();
  await screen.findByTestId("resume");
  expect(screen.queryByRole("region", { name: "Brief" })).toBeNull();
  key("f");
  const brief = screen.getByTestId("input-brief") as HTMLTextAreaElement;
  await waitFor(() => expect(document.activeElement).toBe(brief));
  expect(screen.getByTestId("brief-keys").textContent).toBe("F to open · ⌘⏎ to review");
  key("x", brief);
  key("n", brief);
  key("f", brief);
  expect(document.activeElement).toBe(brief);
  expect(opened).toHaveLength(0);

  fireEvent.keyDown(brief, { key: "Enter", metaKey: true });
  expect(opened).toHaveLength(0);
  fireEvent.change(brief, { target: { value: "A bare black-box stage for a two-hander with one table and two chairs." } });
  fireEvent.keyDown(brief, { key: "Enter", ctrlKey: true });
  await waitFor(() => expect(opened).toHaveLength(1));
  expect(opened[0]).toMatchObject({ projectId: "p1", startBreakdown: true, brief: expect.stringContaining("black-box") });
  window.removeEventListener("scenographist:new-scene", listener);
});

function Registered() {
  const commands = useShortcuts();
  return <ul aria-label="Registered">{commands.map((c) => <li key={c.id}>{`${c.key}|${c.label}`}</li>)}</ul>;
}

it("registers N, B, F, X and R with labels and opens the New scene sheet without a duplicate key", async () => {
  serve(fourScenes);
  renderDashboard(
    <>
      <NewSceneSheet />
      <Registered />
    </>,
  );
  await screen.findByTestId("resume");
  const registered = within(screen.getByRole("list", { name: "Registered" })).getAllByRole("listitem").map((li) => li.textContent);
  expect(registered).toEqual(
    expect.arrayContaining([
      "n|Scenes: new scene (free)",
      "b|Scenes: start blank (free)",
      "f|Scenes: from brief",
      "|Scenes: try a sample (free)",
      "|Scenes: resume the last saved scene",
      "x|Dashboard: clear filters",
      "r|Dashboard: retry loading scenes or projects",
      "p|Dashboard: choose the brief's project",
      "|Dashboard: review the brief (⌘ / Ctrl+Enter in the brief)",
    ]),
  );
  fireEvent.change(await openBrief(), { target: { value: "A bare black-box stage for a two-hander with one table and two chairs." } });
  fireEvent.click(screen.getByTestId("button-start-breakdown"));
  expect(await screen.findByRole("dialog")).toBeTruthy();
  const after = Array.from(document.querySelectorAll('[aria-label="Registered"] li')).map((li) => li.textContent);
  expect(after).toContain("mod+enter|Open the scene");
  // Letter keys are off while the sheet is open over the dashboard.
  key("f");
  expect(document.activeElement).not.toBe(screen.getByTestId("input-brief"));
});

/** A first-run user with no project: records each call as "METHOD url". */
function serveNoProject(calls: string[], projects: { id: string; title: string }[] = []) {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      const method = init?.method ?? "GET";
      calls.push(`${method} ${url}`);
      if (url === "/api/capabilities") return Response.json({contract:"scenographist.capabilities/v1",capabilities:[{id:"analysis.breakdown",state:"available",message:"Synthetic recorded-response test only"}]});
      if (url === "/api/dashboard/scenes") return Response.json([]);
      if (url === "/api/dashboard/needs-you") return Response.json({ reviews: null, comments: null, failedJobs: { count: 0, scenes: [] } });
      if (url === "/api/usage/scenes") return Response.json({ available: false, unit: null, rows: [] });
      if (url === "/api/projects" && method === "POST") {
        projects.push({ id: "p-new", title: JSON.parse(String(init!.body)).title });
        return Response.json({ id: "p-new", title: "New" }, { status: 201 });
      }
      if (url === "/api/projects") return Response.json(projects);
      if (url.startsWith("/api/breakdowns/price")) return Response.json(price);
      if (url === "/api/breakdowns" && method === "POST") return Response.json({ error: "Synthetic stop" }, { status: 503 });
      return new Response("not found", { status: 404 });
    }),
  );
}

it("opens the free review of a first-run brief that is too short to be read, and creates nothing", async () => {
  const calls: string[] = [];
  serveNoProject(calls);
  renderDashboard(<NewSceneSheet />);
  await openBrief();
  // Start waits until the server confirms there is no project (#514).
  await screen.findByTestId("input-new-project-name");
  fireEvent.change(screen.getByTestId("input-brief"), { target: { value: "Two chairs." } });
  expect((screen.getByTestId("input-new-project-name") as HTMLInputElement).value).toBe("Two chairs.");
  const field = screen.getByTestId("input-brief"), start = screen.getByTestId("button-start-breakdown") as HTMLButtonElement;
  // Length holds up the paid reading only, and the review says so there.
  expect(start.disabled).toBe(false);
  expect(screen.queryByTestId("brief-start-reason")).toBeNull();
  fireEvent.change(field, { target: { value: "  " } });
  expect(start.disabled).toBe(true);
  fireEvent.change(field, { target: { value: Array(11).fill("word").join(" ") } });
  fireEvent.keyDown(field, { key: "Enter", ctrlKey: true });
  const review = within(await screen.findByRole("dialog"));
  expect(await review.findByRole("button", { name: "Read the brief · 1 credits" })).toHaveProperty("disabled", true);
  expect(review.getByText("Too short to break down: 11 words, and at least 12 are needed.")).toBeTruthy();
  expect(review.getByRole("button", { name: "List the parts yourself · free" })).toHaveProperty("disabled", false);
  expect(calls.filter((c) => c.startsWith("POST"))).toEqual([]);
});

it("creates the first project once, just before the breakdown is sent", async () => {
  const calls: string[] = [];
  serveNoProject(calls);
  renderDashboard(<NewSceneSheet />);
  await openBrief();
  await screen.findByTestId("input-new-project-name");
  fireEvent.change(screen.getByTestId("input-brief"), {
    target: { value: "A bare black-box stage for a two-hander with one table and two chairs." },
  });
  fireEvent.click(screen.getByRole("button", { name: "Review brief · free" }));
  const read = await screen.findByRole("button", { name: "Read the brief · 1 credits" });
  await waitFor(() => expect(read).toHaveProperty("disabled", false));
  // The review alone made nothing.
  expect(calls.filter((c) => c.startsWith("POST"))).toEqual([]);
  fireEvent.click(read);
  await waitFor(() => expect(calls).toContain("POST /api/breakdowns"));
  expect(calls.filter((c) => c.startsWith("POST"))).toEqual(["POST /api/projects", "POST /api/breakdowns"]);
  const sent = (vi.mocked(fetch).mock.calls.find(([u, i]) => u === "/api/breakdowns" && i?.method === "POST")![1]!.body) as string;
  expect(JSON.parse(sent).projectId).toBe("p-new");
});

// #514: Start waits for a known destination. The project list can be held,
// failed or answered, and the brief's click and ⌘↵ paths share one guard.
type ProjectsAnswer = { id: string; title: string }[] | "fail";
function serveProjects() {
  const state = { answer: [] as ProjectsAnswer, gate: null as Promise<void> | null, gets: 0, posts: [] as string[] };
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      const method = init?.method ?? "GET";
      if (method !== "GET") state.posts.push(`${method} ${url}`);
      if (url === "/api/dashboard/scenes") return Response.json(fourScenes);
      if (url === "/api/dashboard/needs-you") return Response.json({ reviews: null, comments: null, failedJobs: { count: 0, scenes: [] } });
      if (url === "/api/usage/scenes") return Response.json({ available: false, unit: null, rows: [] });
      if (url === "/api/projects") {
        state.gets++;
        if (state.gate) await state.gate;
        return state.answer === "fail" ? Response.json({ error: "Synthetic outage" }, { status: 503 }) : Response.json(state.answer);
      }
      if (url.startsWith("/api/breakdowns/price")) return Response.json(price);
      return new Response("not found", { status: 404 });
    }),
  );
  return state;
}
function recordOpens() {
  const opened: Record<string, unknown>[] = [];
  const listener = (e: Event) => opened.push((e as CustomEvent).detail);
  window.addEventListener("scenographist:new-scene", listener);
  return { opened, stop: () => window.removeEventListener("scenographist:new-scene", listener) };
}
const destination = () => screen.getByTestId("brief-destination");
const startButton = () => screen.getByTestId("button-start-breakdown") as HTMLButtonElement;
const longBrief = "A bare black-box stage for a two-hander with one table and two chairs.";

it("keeps typing open while projects load, blocks click and ⌘↵ alike, then starts in the most recent project", async () => {
  const api = serveProjects();
  let release!: () => void;
  api.gate = new Promise<void>((r) => (release = r));
  api.answer = [{ id: "p1", title: "Orbital Opera" }, { id: "p2", title: "Mirror pavilion" }];
  const { opened, stop } = recordOpens();
  renderDashboard();
  const brief = await openBrief();
  fireEvent.change(brief, { target: { value: longBrief } });
  expect(destination().dataset.state).toBe("loading");
  expect(destination().textContent).toContain("Loading projects · no project assumed");
  expect(screen.queryByRole("combobox", { name: "Project" })).toBeNull();
  expect(startButton().disabled).toBe(true);
  expect(screen.getByTestId("brief-start-reason").textContent).toBe(
    "The review opens once the project list loads and a project is chosen. Your text is kept.",
  );
  expect(brief.getAttribute("aria-describedby")).toBe("brief-start-reason");
  fireEvent.click(startButton());
  fireEvent.keyDown(brief, { key: "Enter", ctrlKey: true });
  expect(opened).toHaveLength(0);
  expect(screen.queryByTestId("brief-price")).toBeNull();

  release();
  await waitFor(() => expect(destination().dataset.state).toBe("chosen"));
  expect((screen.getByRole("combobox", { name: "Project" }) as HTMLSelectElement).value).toBe("p1");
  expect(destination().textContent).toContain("most recent");
  expect(brief.value).toBe(longBrief);
  expect(screen.queryByTestId("brief-start-reason")).toBeNull();
  fireEvent.keyDown(brief, { key: "Enter", ctrlKey: true });
  await waitFor(() => expect(opened).toHaveLength(1));
  expect(opened[0]).toMatchObject({ projectId: "p1", startBreakdown: true });
  expect(opened[0]).not.toHaveProperty("newProject");
  expect(api.posts).toEqual([]);
  stop();
});

it("picks no project after a load failure, and Retry or R reloads in place without losing the brief", async () => {
  const api = serveProjects();
  api.answer = "fail";
  const { opened, stop } = recordOpens();
  renderDashboard();
  const brief = await openBrief();
  fireEvent.change(brief, { target: { value: longBrief } });
  await waitFor(() => expect(destination().dataset.state).toBe("failed"));
  expect(within(destination()).getByRole("alert").textContent).toContain("Couldn't load projects");
  expect(screen.queryByRole("combobox", { name: "Project" })).toBeNull();
  expect(screen.queryByTestId("input-new-project-name")).toBeNull();
  expect(startButton().textContent).toContain("Review brief · free");
  expect(startButton().disabled).toBe(true);
  expect(screen.getByTestId("brief-start-reason").textContent).toBe("The review needs a project. Retry, then choose one. Your text is kept.");
  fireEvent.click(startButton());
  fireEvent.keyDown(brief, { key: "Enter", metaKey: true });
  expect(opened).toHaveLength(0);

  // R retries; still failing, still no project.
  const before = api.gets;
  key("r");
  await waitFor(() => expect(api.gets).toBe(before + 1));
  await waitFor(() => expect(destination().dataset.state).toBe("failed"));
  // The Retry button reloads in place.
  api.answer = [{ id: "p9", title: "Skyline terrace lounge" }];
  fireEvent.click(within(destination()).getByRole("button", { name: "Retry" }));
  await waitFor(() => expect(destination().dataset.state).toBe("chosen"));
  expect(brief.value).toBe(longBrief);
  fireEvent.click(startButton());
  await waitFor(() => expect(opened).toHaveLength(1));
  expect(opened[0]).toMatchObject({ projectId: "p9" });
  expect(api.posts).toEqual([]);
  stop();
});

it("names a new project only after the list is confirmed empty, and needs a name to start", async () => {
  const api = serveProjects();
  const { opened, stop } = recordOpens();
  renderDashboard();
  const brief = await openBrief();
  const name = (await screen.findByTestId("input-new-project-name")) as HTMLInputElement;
  expect(destination().textContent).toContain("No projects yet · confirmed");
  fireEvent.change(brief, { target: { value: "Harbour light exhibition, three rooms" } });
  expect(name.value).toBe("Harbour light exhibition, three rooms");
  expect(startButton().textContent).toContain("Review brief · free");
  fireEvent.change(name, { target: { value: "  " } });
  expect(startButton().disabled).toBe(true);
  expect(screen.getByTestId("brief-start-reason").textContent).toContain("Name the new project first.");
  fireEvent.change(name, { target: { value: "Harbour light" } });
  fireEvent.change(brief, { target: { value: "Harbour light exhibition, three rooms, one way, with a low bench in each room" } });
  expect(name.value).toBe("Harbour light"); // an edited name no longer follows the brief
  fireEvent.keyDown(brief, { key: "Enter", ctrlKey: true });
  await waitFor(() => expect(opened).toHaveLength(1));
  expect(opened[0]).toMatchObject({ newProject: { title: "Harbour light", category: "stage-design" } });
  expect(opened[0]).not.toHaveProperty("projectId");
  // Naming is not creating: the New scene flow creates it when it first sends.
  expect(api.posts).toEqual([]);
  stop();
});

it("keeps an explicit project when the list reloads, and asks again when it was removed", async () => {
  const api = serveProjects();
  api.answer = [{ id: "p1", title: "Orbital Opera" }, { id: "p2", title: "Mirror pavilion" }];
  const { opened, stop } = recordOpens();
  const client = new QueryClient({ defaultOptions: { queries: { queryFn: getQueryFn({ on401: "throw" }), retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <Dashboard />
    </QueryClientProvider>,
  );
  await openBrief();
  const select = (await screen.findByRole("combobox", { name: "Project" })) as HTMLSelectElement;
  fireEvent.change(select, { target: { value: "p2" } });
  expect(destination().textContent).toContain("chosen");
  // A reload that puts another project first keeps the explicit pick.
  api.answer = [{ id: "p3", title: "Derelict freighter" }, { id: "p1", title: "Orbital Opera" }, { id: "p2", title: "Mirror pavilion" }];
  await act(() => client.invalidateQueries({ queryKey: ["/api/projects"] }));
  await waitFor(() => expect(within(screen.getByRole("combobox", { name: "Project" })).getAllByRole("option")).toHaveLength(3));
  expect((screen.getByRole("combobox", { name: "Project" }) as HTMLSelectElement).value).toBe("p2");
  // The chosen project goes away: no silent swap, Start waits for a new pick.
  api.answer = [{ id: "p3", title: "Derelict freighter" }, { id: "p1", title: "Orbital Opera" }];
  await act(() => client.invalidateQueries({ queryKey: ["/api/projects"] }));
  await waitFor(() => expect(destination().dataset.state).toBe("reselect"));
  expect((screen.getByRole("combobox", { name: "Project" }) as HTMLSelectElement).value).toBe("");
  const brief = screen.getByTestId("input-brief");
  fireEvent.change(brief, { target: { value: longBrief } });
  expect(startButton().disabled).toBe(true);
  expect(screen.getByTestId("brief-start-reason").textContent).toContain("The project you chose is no longer available. Choose again.");
  fireEvent.keyDown(brief, { key: "Enter", ctrlKey: true });
  expect(opened).toHaveLength(0);
  fireEvent.change(screen.getByRole("combobox", { name: "Project" }), { target: { value: "p1" } });
  fireEvent.click(startButton());
  await waitFor(() => expect(opened).toHaveLength(1));
  expect(opened[0]).toMatchObject({ projectId: "p1" });
  stop();
});

it("opens one flow on a rapid double submit, by click or by ⌘↵, and P reaches the project line", async () => {
  const api = serveProjects();
  api.answer = [{ id: "p1", title: "Orbital Opera" }];
  const { opened, stop } = recordOpens();
  renderDashboard();
  const brief = await openBrief();
  await waitFor(() => expect(destination().dataset.state).toBe("chosen"));
  fireEvent.change(brief, { target: { value: longBrief } });
  fireEvent.click(startButton());
  fireEvent.click(startButton());
  fireEvent.keyDown(brief, { key: "Enter", ctrlKey: true });
  expect(opened).toHaveLength(1);
  await new Promise((r) => setTimeout(r, 350));
  fireEvent.keyDown(brief, { key: "Enter", ctrlKey: true });
  fireEvent.keyDown(brief, { key: "Enter", ctrlKey: true });
  expect(opened).toHaveLength(2);
  key("p");
  expect(document.activeElement).toBe(screen.getByRole("combobox", { name: "Project" }));
  stop();
});
