import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, expect, it, vi } from "vitest";
const auth = vi.hoisted(() => ({ user: { id: "creator" } as { id: string } | undefined }));
const navigate = vi.hoisted(() => vi.fn());
vi.mock("@/hooks/use-auth", () => ({ useAuth: () => auth }));
vi.mock("wouter", async (original) => ({ ...(await original<typeof import("wouter")>()), useLocation: () => ["/", navigate] }));
import { NewSceneSheet, openNewScene } from "./new-scene-sheet";
import { getQueryFn } from "@/lib/queryClient";
import { keepBrief, readKeptBrief } from "@/lib/kept-brief";
import { useShortcuts } from "@/lib/shortcuts";
import { sampleContent } from "@shared/scene-creation";

// #353: one New scene form. Start blank and the free sample go to one known
// destination and send one POST /api/scenes/create each.

afterEach(async () => {
  const restored = screen.queryAllByRole("dialog").map((dialog) => new Promise<void>((resolve) => {
    dialog.addEventListener("focusScope.autoFocusOnUnmount", () => resolve(), { once: true });
  }));
  cleanup();
  await Promise.all(restored);
  sessionStorage.clear();
  localStorage.clear();
  navigate.mockReset();
  vi.unstubAllGlobals();
});

type Body = { requestId: string; project: { kind: string; id?: string; title?: string; category?: string }; title: string; sample?: string; discipline: string; brief?: string; bounds: object; assumedBounds?: string[] };
function setup(projects: unknown | (() => Promise<Response>), create: (body: Body, n: number) => Promise<Response> | Response, scenes: () => Promise<Response> | Response = () => Response.json([]), reads: Record<string, unknown> = {}) {
  const writes: string[] = [];
  const bodies: Body[] = [];
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
    if (init?.method && init.method !== "GET") writes.push(`${init.method} ${url}`);
    if (url === "/api/scenes/create") {
      const body = JSON.parse(init!.body as string) as Body;
      bodies.push(body);
      return create(body, bodies.length);
    }
    if (url === "/api/projects") return typeof projects === "function" ? (projects as () => Promise<Response>)() : Response.json(projects);
    if (url === "/api/dashboard/scenes") return scenes();
    if (reads[url]) return Response.json(reads[url]);
    if (url.includes("/price")) return Response.json({ state: "known", credits: 1, usd: 0.02, unit: "credits", minutes: 1, model: "unused", readsImages: false, imagesNote: null });
    return Response.json([]);
  }));
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, queryFn: getQueryFn({ on401: "throw" }) } } });
  render(<QueryClientProvider client={client}><NewSceneSheet /></QueryClientProvider>);
  return { writes, bodies };
}
const created = () => Response.json({ id: "scene-1", projectId: "project-1" }, { status: 201 });
const projects = [
  { id: "recent", title: "Mirror pavilion" },
  { id: "older", title: "Harbour light exhibition" },
];
const button = (name: RegExp | string) => within(screen.getByTestId("creation-panel")).getByRole<HTMLButtonElement>("button", { name });
const blank = () => button(/^Start blank/), sample = () => button("Open the free sample");
const picker = () => within(screen.getByTestId("creation-panel")).getByRole<HTMLSelectElement>("combobox", { name: "Project" });
const destination = () => picker().selectedOptions[0].textContent;
const brief = () => screen.getByLabelText<HTMLTextAreaElement>("Brief");
/** Opened, with its project known. */
async function opened(input?: Parameters<typeof openNewScene>[0], title = "Mirror pavilion") {
  act(() => openNewScene(input));
  const panel = await screen.findByTestId("creation-panel");
  await waitFor(() => expect(destination()).toBe(title));
  await waitFor(() => expect(blank().disabled).toBe(false));
  return panel;
}

it("a suggested name that arrives while the field is in use is selected, so typing replaces it", async () => {
  let answer = (_: Response) => {};
  const names = new Promise<Response>((resolve) => { answer = resolve; });
  setup(projects, created, () => names);
  act(() => openNewScene({ projectId: "recent" }));
  const field = await screen.findByLabelText<HTMLInputElement>("Scene name");
  expect(field.value).toBe("");
  field.focus();
  await act(async () => answer(Response.json([{ id: "s1", projectId: "recent", title: "Scene 1" }])));
  await waitFor(() => expect(field.value).toBe("Scene 2"));
  expect([field.selectionStart, field.selectionEnd]).toEqual([0, "Scene 2".length]);
  // A name of the person's own is left as it is.
  fireEvent.change(field, { target: { value: "Entry court" } });
  expect(field.selectionStart).toBe(field.selectionEnd);
});

it("zero projects: a new project is named and made with the scene, in one free request", async () => {
  const { writes, bodies } = setup([], created);
  const panel = await opened(undefined, "New project…");
  expect(brief().value).toBe("");
  fireEvent.change(within(panel).getByLabelText("Name of the new project"), { target: { value: " " } });
  expect(blank().disabled).toBe(true);
  expect(sample().disabled).toBe(true);
  fireEvent.change(within(panel).getByLabelText("Name of the new project"), { target: { value: "Synthetic first project" } });
  fireEvent.click(blank());
  await waitFor(() => expect(navigate).toHaveBeenCalledWith("/studio/scene-1"));
  expect(writes).toEqual(["POST /api/scenes/create"]);
  expect(bodies[0]).toMatchObject({ project: { kind: "new", title: "Synthetic first project", category: "stage-design" }, title: "Scene 1", bounds: { width: 24, depth: 18, height: 12 } });
  expect(bodies[0].sample).toBeUndefined();
  expect(bodies[0].brief).toBeUndefined();
});

it("several projects: the most recent is selected, another can be chosen, and the free sample sends the sample", async () => {
  const { bodies } = setup(projects, created);
  const panel = await opened();
  fireEvent.change(picker(), { target: { value: "older" } });
  expect(destination()).toBe("Harbour light exhibition");
  fireEvent.change(within(panel).getByRole("combobox", { name: "Kind of scene" }), { target: { value: "game" } });
  fireEvent.click(sample());
  await waitFor(() => expect(navigate).toHaveBeenCalled());
  expect(bodies).toHaveLength(1);
  expect(bodies[0]).toMatchObject({ project: { kind: "existing", id: "older" }, sample: "harbour-light", discipline: "game", title: "Harbour light exhibition" });
});

it("an entry with a project (Studio) keeps that destination", async () => {
  setup(projects, created);
  await opened({ projectId: "older" }, "Harbour light exhibition");
});

it("the free sample takes none of the words: they stay as this device's draft", async () => {
  const { bodies } = setup(projects, created);
  await opened();
  fireEvent.change(brief(), { target: { value: "A private hall." } });
  fireEvent.click(sample());
  await waitFor(() => expect(navigate).toHaveBeenCalled());
  expect(JSON.stringify(bodies)).not.toContain("private hall");
  expect(bodies[0].title).toBe("Harbour light exhibition");
  expect(readKeptBrief("creator")).toMatchObject({ brief: "A private hall.", projectId: "recent" });
});

it("the draft the form was opened with stays through the free sample, with its edit; another one is not replaced", async () => {
  const { writes } = setup(projects, () => new Promise<Response>(() => {}));
  const kept = { brief: "Kept words.", discipline: "stage" as const, references: [], projectId: "", newName: null, open: true, savedAt: "2026-12-27T10:00:00Z" };
  keepBrief("creator", kept);
  await opened({ projectId: "recent", brief: "Kept words." });
  fireEvent.change(brief(), { target: { value: "Kept words, edited." } });
  fireEvent.click(sample());
  expect(readKeptBrief("creator")?.brief).toBe("Kept words, edited.");
  await waitFor(() => expect(writes).toHaveLength(1));

  cleanup();
  sessionStorage.clear();
  const second = setup(projects, created);
  // A message from a project is not the draft.
  await opened({ projectId: "recent", brief: "A message." });
  expect(screen.getByTestId("form-kept").textContent).toBe("Another draft is kept on this device · this one is not");
  fireEvent.change(brief(), { target: { value: "Other words." } });
  fireEvent.click(sample());
  expect((await screen.findByRole("alert")).textContent).toContain("Another draft is kept on this device");
  expect(second.writes).toEqual([]);
  expect(brief().value).toBe("Other words.");
  expect(readKeptBrief("creator")?.brief).toBe("Kept words, edited.");
});

it("Start blank keeps the brief with the scene and names it by the brief; a typed name wins", async () => {
  const { bodies } = setup(projects, (_body, n) => n === 1 ? Response.json({ error: "Refused" }, { status: 422 }) : created());
  await opened();
  fireEvent.change(brief(), { target: { value: "A bare hall.\nTwo doors." } });
  const name = screen.getByLabelText<HTMLInputElement>("Scene name");
  expect(name.value).toBe("A bare hall. Two doors.");
  fireEvent.click(blank());
  await screen.findByRole("alert");
  fireEvent.change(name, { target: { value: "Entry court" } });
  fireEvent.click(blank());
  await waitFor(() => expect(navigate).toHaveBeenCalled());
  expect(bodies.map(({ title, brief }) => [title, brief])).toEqual([["A bare hall. Two doors.", "A bare hall.\nTwo doors."], ["Entry court", "A bare hall.\nTwo doors."]]);
});

it("each empty size is said before the press: the project's venue, else the usual size", async () => {
  const { bodies } = setup([{ ...projects[0], spatialConstraints: { width: 9, depth: 7 } }], created);
  await opened();
  const note = screen.getByTestId("size-note");
  expect(note.textContent).toContain("width 9.0 m from the project's venue, depth 7.0 m from the project's venue, height 12.0 m assumed");
  fireEvent.change(screen.getByRole("textbox", { name: "Scene depth" }), { target: { value: "5" } });
  expect(note.textContent).toContain("Empty sizes in a blank scene: width 9.0 m from the project's venue, height 12.0 m assumed.");
  fireEvent.click(blank());
  await waitFor(() => expect(navigate).toHaveBeenCalled());
  expect(bodies[0].bounds).toEqual({ width: 9, depth: 5, height: 12 });
  // Only the usual size is nobody's: not the venue's, and not the typed one.
  expect(bodies[0].assumedBounds).toEqual(["height"]);
});

it("a typed size is never named as assumed, also after a refusal, and a retry names the same ones", async () => {
  const { bodies } = setup(projects, (_body, n) => n === 1 ? Response.json({ error: "Refused" }, { status: 422 })
    : n === 2 ? Promise.reject(new TypeError("Failed to fetch")) : created());
  await opened();
  // The usual width, but this time a person gave it.
  fireEvent.change(screen.getByRole("textbox", { name: "Scene width" }), { target: { value: "24" } });
  fireEvent.click(blank());
  await screen.findByRole("alert");
  // The page behind the closed sheet fills the form again from the request alone.
  fireEvent.click(screen.getByRole("button", { name: "Close" }));
  await waitFor(() => expect(screen.queryByTestId("creation-panel")).toBeNull());
  await opened({ refusedRequestId: bodies[0].requestId });
  expect(["width", "depth", "height"].map((axis) => screen.getByRole<HTMLInputElement>("textbox", { name: `Scene ${axis}` }).value)).toEqual(["24", "", ""]);
  fireEvent.click(blank());
  fireEvent.click(within(await screen.findByTestId("creation-interrupted")).getByRole("button", { name: "Retry once" }));
  await waitFor(() => expect(bodies).toHaveLength(3));
  for (const body of bodies) expect(body).toMatchObject({ bounds: { width: 24, depth: 18, height: 12 }, assumedBounds: ["depth", "height"] });
  expect(bodies[2]).toEqual(bodies[1]);
});

it("a template fills size and kind only; typing a size ends it, and a new project follows the kind", async () => {
  const { bodies } = setup(projects, created);
  await opened({ newProject: { title: "New hall", category: "film-scenography" } }, "New project…");
  fireEvent.change(brief(), { target: { value: "My words." } });
  fireEvent.click(button(/^Gallery room/));
  expect(button(/^Gallery room/).getAttribute("aria-pressed")).toBe("true");
  expect(screen.getByTestId("size-note").textContent).toContain("From the Gallery room template.");
  expect(brief().value).toBe("My words.");
  expect(screen.getByRole("combobox", { name: "Kind of scene" })).toHaveProperty("value", "interior");
  fireEvent.change(screen.getByRole("textbox", { name: "Scene height" }), { target: { value: "3" } });
  expect(button(/^Gallery room/).getAttribute("aria-pressed")).toBe("false");
  fireEvent.click(blank());
  await waitFor(() => expect(navigate).toHaveBeenCalled());
  expect(bodies[0]).toMatchObject({ project: { kind: "new", title: "New hall", category: "interior-design" }, discipline: "interior", bounds: { width: 12, depth: 8, height: 3 }, assumedBounds: [] });
});

it("Enter in a field creates nothing, and Ctrl+Enter in the brief only goes on", async () => {
  const { writes } = setup(projects, created);
  const panel = await opened();
  // There is no <form>, so Enter in a field presses nothing.
  expect(panel.querySelector("form") ?? panel.closest("form")).toBeNull();
  fireEvent.keyDown(brief(), { key: "Enter", ctrlKey: true });
  await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("heading", { name: "Check your brief" })));
  expect(writes).toEqual([]);
  expect(navigate).not.toHaveBeenCalled();
});

it("the form opens on the brief, or on the button of the start it was opened for; its commands move focus and make nothing", async () => {
  const { writes } = setup(projects, created);
  for (const [input, at] of [[{}, brief], [{ start: "blank" }, blank], [{ start: "harbour-light" }, sample]] as const) {
    await opened(input);
    await waitFor(() => expect(document.activeElement).toBe(at()));
    // Enter still held from the press that opened it repeats here.
    if (at !== brief) expect(fireEvent.keyDown(at(), { key: "Enter", repeat: true })).toBe(false);
  }
  let commands: ReturnType<typeof useShortcuts> = [];
  function Probe() { commands = useShortcuts(); return null; }
  render(<Probe />);
  for (const [id, at] of [["start-blank", blank], ["try-sample", sample], ["change-destination", picker], ["write-brief", brief]] as const) {
    act(() => commands.find((c) => c.id === `new-scene-${id}`)!.run());
    expect(document.activeElement).toBe(at());
  }
  expect(writes).toEqual([]);
});

it("a project with an old parts list keeps the typed words and offers the list; opening it leaves them in the brief", async () => {
  const run = { id: "run-1", projectId: "older", sceneId: null, brief: "Old words.", discipline: "film", fixedDimensions: null, referenceKeys: [], header: { period: "", mood: "", palette: [], performerCount: 0 },
    rows: [{ element: "Old bench", type: "set", quantity: 1, size: { width: 1, depth: 1, height: 1 }, material: "", sourcePhrase: null, source: null, assumed: true }],
    status: "draft", modelId: "manual", durationMs: null, error: null, quotedCredits: 0, createdAt: "", updatedAt: "" };
  sessionStorage.setItem("breakdown-draft:older", "run-1");
  sessionStorage.setItem("breakdown-draft:recent", "run-0");
  const { writes } = setup(projects, created, undefined, { "/api/breakdowns/run-1": run });
  await opened();
  // The project the sheet chose by itself opens nothing; its list is offered.
  expect(button("Open the unfinished parts list")).toBeTruthy();
  fireEvent.change(brief(), { target: { value: "New words." } });
  fireEvent.change(picker(), { target: { value: "older" } });
  await act(async () => { await new Promise((done) => setTimeout(done, 20)); });
  expect(brief().value).toBe("New words.");
  fireEvent.click(button("Open the unfinished parts list"));
  expect(await screen.findByLabelText("Element 1")).toHaveProperty("value", "Old bench");
  expect(screen.getByRole("region", { name: "Brief source" }).textContent).toBe("Old words.");
  fireEvent.click(screen.getByRole("button", { name: "Back to the brief" }));
  await waitFor(() => expect(brief().value).toBe("New words."));
  expect(document.activeElement).toBe(brief());
  expect(writes).toEqual([]);
  // The form goes on with those words and their project. With nothing typed, the person's choice opens the list at once.
  act(() => openNewScene());
  await waitFor(() => expect(destination()).toBe("Harbour light exhibition"));
  expect(brief().value).toBe("New words.");
  fireEvent.click(button("Clear draft"));
  fireEvent.change(picker(), { target: { value: "recent" } });
  fireEvent.change(picker(), { target: { value: "older" } });
  expect(await screen.findByLabelText("Element 1")).toHaveProperty("value", "Old bench");
});

it("a refused request's empty sizes come back empty, and its brief never replaces a typed one", async () => {
  const refused = { requestId: "0b0f5a0e-5b0c-4b7e-9a53-6f6d1f2f3a4b", project: { kind: "new", title: "Kept project", category: "film-scenography" }, title: "Refused hall",
    discipline: "stage", bounds: { width: 24, depth: 9, height: 12 }, brief: "Refused words." };
  const store = () => sessionStorage.setItem("refused-scene-creations:creator", JSON.stringify([{ request: refused, reason: "Refused. Nothing was created." }]));
  store();
  const { bodies } = setup(projects, created);
  await opened({ refusedRequestId: refused.requestId }, "New project…");
  expect(["width", "depth", "height"].map((axis) => screen.getByRole<HTMLInputElement>("textbox", { name: `Scene ${axis}` }).value)).toEqual(["", "9", ""]);
  expect(brief().value).toBe("Refused words.");
  await waitFor(() => expect(document.activeElement).toBe(blank()));
  fireEvent.click(blank());
  await waitFor(() => expect(bodies).toHaveLength(1));
  // Sent again with the same sizes. It now also says which of them nobody gave.
  expect({ ...bodies[0], requestId: refused.requestId }).toEqual({ ...refused, assumedBounds: ["width", "height"] });

  cleanup();
  store();
  const second = setup(projects, created);
  await opened({ refusedRequestId: refused.requestId, brief: "Typed words." }, "New project…");
  expect(brief().value).toBe("Typed words.");
  expect(screen.getByRole("alert").textContent).toContain("The refused scene's own brief stays with its notice in Studio.");
  fireEvent.click(blank());
  await waitFor(() => expect(second.bodies).toHaveLength(1));
  expect(second.bodies[0].brief).toBe("Typed words.");
  expect(sessionStorage.getItem("refused-scene-creations:creator")).toContain("Refused words.");
});

it("waits for a known destination: loading disables Create, a failed list offers Retry", async () => {
  let fail = true;
  setup(() => fail ? Promise.resolve(new Response("down", { status: 503 })) : Promise.resolve(Response.json(projects)), created);
  act(() => openNewScene());
  const panel = await screen.findByTestId("creation-panel");
  for (const start of [blank(), sample()]) expect(start.disabled).toBe(true);
  expect(destination()).toBe("Loading projects…");
  const alert = await within(panel).findByRole("alert");
  expect(alert.textContent).toContain("Couldn't load projects");
  fail = false;
  fireEvent.click(within(alert).getByRole("button", { name: "Retry" }));
  await waitFor(() => expect(destination()).toBe("Mirror pavilion"));
  await waitFor(() => expect(blank().disabled).toBe(false));
});

it("a double press sends one request, and closing before creating writes nothing", async () => {
  let release!: (r: Response) => void;
  const { writes } = setup(projects, () => new Promise<Response>((r) => { release = r; }));
  await opened();
  fireEvent.click(screen.getByRole("button", { name: "Close" }));
  await waitFor(() => expect(screen.queryByTestId("creation-panel")).toBeNull());
  expect(writes).toEqual([]);
  await opened();
  const press = blank();
  fireEvent.click(press);
  fireEvent.click(press);
  await waitFor(() => expect(writes).toEqual(["POST /api/scenes/create"]));
  // #543: a request on its way is busy, not unconfirmed.
  expect(screen.queryByTestId("creation-interrupted")).toBeNull();
  expect(screen.getByRole("button", { name: /^Creating/ })).toHaveProperty("disabled", true);
  await act(async () => { release(created()); });
  await waitFor(() => expect(navigate).toHaveBeenCalledTimes(1));
  expect(writes).toEqual(["POST /api/scenes/create"]);
});

it("an interrupted creation keeps its choices and retries the same request once, then waits to create again", async () => {
  const { bodies } = setup(projects, (_body, n) => n < 3 ? Promise.reject(new TypeError("Failed to fetch")) : created());
  await opened();
  fireEvent.click(sample());
  const interrupted = await screen.findByTestId("creation-interrupted");
  expect(within(interrupted).getByRole("status").textContent).toMatch(/▲\s*Not confirmed · connection lost \d/);
  expect(interrupted.textContent).toContain("Try a sample · Harbour light exhibition · Free");
  expect(interrupted.textContent).toContain("Mirror pavilion");
  expect(within(interrupted).getByRole("alert").textContent).toContain("Creation was not acknowledged");
  fireEvent.click(within(interrupted).getByRole("button", { name: "Retry once" }));
  await waitFor(() => expect(bodies).toHaveLength(2));
  // The retry is the same request: same id, same choices.
  expect(bodies[1]).toEqual(bodies[0]);
  // A second failure keeps the choices; no third retry control appears.
  const again = await within(interrupted).findByRole("button", { name: "Create scene" });
  expect(within(interrupted).queryByRole("button", { name: "Retry once" })).toBeNull();
  expect(interrupted.textContent).toContain("These choices stay here");
  fireEvent.click(again);
  await waitFor(() => expect(navigate).toHaveBeenCalledWith("/studio/scene-1"));
  expect(new Set(bodies.map((b) => b.requestId)).size).toBe(1);
});

it("a refused sample (does not fit) keeps the form and stores no retry", async () => {
  setup(projects, () => Response.json({ error: "The sample does not fit these scene dimensions; enlarge the scene or start blank" }, { status: 422 }));
  await opened();
  sample().focus();
  fireEvent.click(sample());
  const kept = await waitFor(() => { const p = screen.getByTestId("creation-panel"); within(p).getByRole("alert"); return p; });
  expect(within(kept).getByRole("alert").textContent).toContain("does not fit");
  // The start that was refused is the one offered again.
  await waitFor(() => expect(document.activeElement).toBe(sample()));
  expect(screen.queryByTestId("creation-interrupted")).toBeNull();
  expect(sessionStorage.getItem("free-scene-creation:creator")).toBeNull();
});

it("each refusal brings its alert into view and gives focus back to Create; a field being typed in keeps it (#543)", async () => {
  const shown = vi.fn();
  Element.prototype.scrollIntoView = function () { shown(this); };
  try {
    setup(projects, () => Response.json({ error: "The scene was refused" }, { status: 422 }));
    await opened();
    const create = () => blank();
    for (const n of [1, 2]) {
      create().focus();
      fireEvent.click(create());
      await waitFor(() => expect(shown).toHaveBeenCalledTimes(n));
      expect(shown).toHaveBeenLastCalledWith(screen.getByRole("alert"));
      expect(document.activeElement).toBe(create());
    }
    // Focus the person has moved is left where it is.
    screen.getByLabelText("Scene name").focus();
    fireEvent.change(screen.getByLabelText("Scene name"), { target: { value: "Scene 2" } });
    expect(document.activeElement).toBe(screen.getByLabelText("Scene name"));
    expect(shown).toHaveBeenCalledTimes(2);
  } finally { delete (Element.prototype as Partial<Element>).scrollIntoView; }
});

it("a 5xx reply may follow a commit, so it reads as not confirmed and keeps Retry once", async () => {
  const { bodies } = setup(projects, (_body, n) => n === 1 ? new Response("Bad gateway", { status: 502 }) : created());
  await opened();
  fireEvent.click(blank());
  const interrupted = await screen.findByTestId("creation-interrupted");
  expect(within(interrupted).getByRole("status").textContent).toMatch(/▲\s*Not confirmed · connection lost \d/);
  expect(within(interrupted).getByRole("status").textContent).not.toContain("Not created");
  expect(within(interrupted).getByRole("alert").textContent).toContain("Creation was not acknowledged");
  fireEvent.click(within(interrupted).getByRole("button", { name: "Retry once" }));
  await waitFor(() => expect(navigate).toHaveBeenCalledWith("/studio/scene-1"));
  expect(bodies[1]).toEqual(bodies[0]);
});

it("a refusal resets the attempts, so a later lost reply still offers Retry once", async () => {
  const { bodies } = setup(projects, (_body, n) => n === 1
    ? Response.json({ error: "The sample does not fit these scene dimensions; enlarge the scene or start blank" }, { status: 422 })
    : Promise.reject(new TypeError("Failed to fetch")));
  await opened();
  fireEvent.click(sample());
  await waitFor(() => expect(within(screen.getByTestId("creation-panel")).getByRole("alert").textContent).toContain("does not fit"));
  fireEvent.click(blank());
  const interrupted = await screen.findByTestId("creation-interrupted");
  expect(bodies).toHaveLength(2);
  expect(within(interrupted).getByRole("button", { name: "Retry once" })).toHaveProperty("disabled", false);
  expect(interrupted.textContent).not.toContain("These choices stay here");
});

it("two presses in the same tick, before the busy state renders, still send one request", async () => {
  let release!: (r: Response) => void;
  const { writes } = setup(projects, () => new Promise<Response>((r) => { release = r; }));
  await opened();
  const press = blank();
  act(() => { press.click(); press.click(); });
  await waitFor(() => expect(writes).toEqual(["POST /api/scenes/create"]));
  await act(async () => { release(created()); });
  await waitFor(() => expect(navigate).toHaveBeenCalledTimes(1));
  expect(writes).toEqual(["POST /api/scenes/create"]);
});

it("More options starts closed and holds the scene name, the parameters and words to start from", async () => {
  setup(projects, created);
  const panel = await opened();
  const more = Array.from(panel.querySelectorAll("details")).find((d) => d.textContent!.includes("More options"))!;
  expect(more.open).toBe(false);
  expect(within(more).getByLabelText("Scene name")).toBeTruthy();
  expect(within(more).getByText("Advanced · whole-scene parameters")).toBeTruthy();
  const recipe = within(more).getByRole("button", { name: "Use three-room recipe" });
  fireEvent.change(brief(), { target: { value: "Mine." } });
  expect(recipe).toHaveProperty("disabled", true);
  fireEvent.click(within(panel).getByRole("button", { name: "Clear" }));
  fireEvent.click(recipe);
  expect(brief().value).toContain("room: Entrance | set | 1");
});

const manualRun = (n: number, element: string) => ({ id: `run-${n}`, projectId: "recent", sceneId: null, brief: "A private hall.", discipline: "stage", fixedDimensions: null, referenceKeys: [], header: { period: "", mood: "", palette: [], performerCount: 0 },
  rows: [{ element, type: "set", quantity: 1, size: { width: 1, depth: 1, height: 1 }, material: "", sourcePhrase: null, source: null, assumed: true }],
  status: "draft", modelId: "manual", durationMs: null, error: null, quotedCredits: 0, createdAt: "", updatedAt: "", proposal: null });
const inSheet = (name: string) => within(screen.getByRole("dialog")).queryByRole<HTMLButtonElement>("button", { name });

it("a list already started is offered in the review, and another replaces it only when asked for", async () => {
  const { writes } = setup(projects, created, undefined, { "/api/breakdowns/manual": manualRun(1, "Forty careful parts"), "/api/breakdowns/run-1": manualRun(1, "Forty careful parts") });
  await opened();
  fireEvent.change(brief(), { target: { value: "A private hall." } });
  fireEvent.click(button("Review brief · free"));
  fireEvent.click(inSheet("List the parts yourself · free")!);
  await screen.findByLabelText("Element 1");
  fireEvent.click(inSheet("Back to the brief")!);
  fireEvent.click(await waitFor(() => button("Review brief · free")));
  for (const start of ["List the parts yourself · free", "Read the listed sizes · free"]) expect(inSheet(start)).toBeNull();
  fireEvent.click(inSheet("Open the parts list you started · free")!);
  expect(await screen.findByLabelText("Element 1")).toHaveProperty("value", "Forty careful parts");
  expect(writes).toEqual(["POST /api/breakdowns/manual"]);

  // Opened again, with the list only stored by this tab and never on screen.
  act(() => openNewScene({ projectId: "recent", brief: "Other words." }));
  await waitFor(() => expect(brief().value).toBe("Other words."));
  fireEvent.click(button("Review brief · free"));
  expect(inSheet("Open the unfinished parts list")).not.toBeNull();
  expect(screen.getByTestId("review-started").textContent).toContain("this one cannot be opened again");
  // Its words are read first: they are others, so going on with these is offered too.
  fireEvent.click(await waitFor(() => { const other = inSheet("Start another list"); expect(other).not.toBeNull(); return other!; }));
  expect(inSheet("Open the parts list you started · free")).toBeNull();
  expect(document.activeElement).toBe(screen.getByRole("heading", { name: "Check your brief" }));
  expect(inSheet("List the parts yourself · free")?.disabled).toBe(false);
  expect(writes).toHaveLength(1);
  expect(sessionStorage.getItem("breakdown-draft:recent")).toBe("run-1");
});

it("the free sample fits after every template, and in a small venue", async () => {
  for (const [template, bounds] of [["Gallery room", { width: 18, depth: 8, height: 4 }], ["Stage", { width: 18, depth: 8, height: 6 }],
    ["Fair stand", { width: 18, depth: 8, height: 3 }], ["Black box", { width: 18, depth: 10, height: 5 }], [null, { width: 18, depth: 8, height: 12 }]] as const) {
    const { bodies } = setup([{ ...projects[0], spatialConstraints: { width: 9, depth: 7 } }], created);
    const panel = await opened();
    if (template) fireEvent.click(button(new RegExp(`^${template} ?\\d`)));
    const said = panel.textContent;
    fireEvent.click(sample());
    await waitFor(() => expect(bodies).toHaveLength(1));
    expect(bodies[0].bounds).toEqual(bounds);
    expect(bodies[0]).not.toHaveProperty("assumedBounds");
    expect(() => sampleContent("harbour-light", bounds)).not.toThrow();
    expect(said).toContain("in a room of at least 18.0 m × 8.0 m × 3.0 m");
    cleanup();
    sessionStorage.clear();
  }
});

it("a template takes the place of a size that is not valid, also when its own is the same as before", async () => {
  const { bodies } = setup(projects, created);
  await opened();
  fireEvent.click(button(/^Gallery room/));
  const width = () => screen.getByRole<HTMLInputElement>("textbox", { name: "Scene width" });
  fireEvent.change(width(), { target: { value: "0" } });
  fireEvent.blur(width());
  expect(width().getAttribute("aria-invalid")).toBe("true");
  expect(blank().disabled).toBe(true);
  fireEvent.click(button(/^Stage ?12/));
  expect(width().value).toBe("12");
  expect(width().getAttribute("aria-invalid")).toBe("false");
  fireEvent.click(blank());
  await waitFor(() => expect(bodies).toHaveLength(1));
  expect(bodies[0].bounds).toEqual({ width: 12, depth: 8, height: 6 });
});

it("the review says what the project still needs", async () => {
  const step = () => screen.getByTestId("review-step").textContent;
  setup([], created);
  const panel = await opened(undefined, "New project…");
  fireEvent.change(within(panel).getByLabelText("Name of the new project"), { target: { value: "" } });
  fireEvent.click(button("Review brief · free"));
  expect(inSheet("List the parts yourself · free")?.disabled).toBe(true);
  expect(step()).toContain("Go back to the brief and name the new project first.");
  cleanup();

  setup(() => Promise.resolve(new Response("down", { status: 503 })), created);
  act(() => openNewScene());
  await within(await screen.findByTestId("creation-panel")).findByRole("alert");
  fireEvent.click(button("Review brief · free"));
  expect(inSheet("List the parts yourself · free")?.disabled).toBe(true);
  expect(step()).toContain("The projects could not be loaded. Go back to the brief and press Retry there.");
});

it("the review says what was given, what happens to it and what is missing, and sends nothing", async () => {
  const { writes } = setup([{ ...projects[0], spatialConstraints: { height: 5 } }], created);
  await opened({ projectId: "recent", brief: "Bench | prop | 2 | 1.8 x 0.4 x 0.4 | oak", referenceKeys: ["users/a/one.png", "users/a/two.png"], fixedDimensions: { width: 12, depth: 8 } as never });
  fireEvent.click(button("Review brief · free"));
  const row = (name: string) => screen.getByRole("rowheader", { name }).closest("tr")!.textContent;
  expect(row("Project")).toBe("ProjectMirror pavilion, stageThe scene is made here.");
  expect(row("Room")).toContain("12.0 m × 8.0 m × height not known");
  expect(row("Room")).toContain("Start blank uses height 5.0 m from the project's venue. A parts list needs all three sizes.");
  expect(row("Your words")).toContain("Nothing reads them.");
  for (const picture of ["Picture 1", "Picture 2"]) expect(row(picture)).toContain("Not read, and not added to the scene.");
  // The server's own sentence for a line that cannot be read, with its number.
  expect(screen.getByTestId("review-line").textContent).toMatch(/^Line 1: .*Missing dimensions stay unresolved/);
  expect(inSheet("Read the listed sizes · free")).toBeNull();
  expect(inSheet("List the parts yourself · free")?.disabled).toBe(true);
  expect(inSheet("Start blank · free")?.disabled).toBe(false);
  fireEvent.click(inSheet("Use 5.0 m for the height, from the project's venue")!);
  expect(inSheet("List the parts yourself · free")?.disabled).toBe(false);

  // Back with the words, the lines corrected: now they can be read.
  fireEvent.click(inSheet("Back to the brief")!);
  expect(screen.getByRole<HTMLInputElement>("textbox", { name: "Scene height" }).value).toBe("5");
  fireEvent.change(brief(), { target: { value: "Bench | prop | 2 | 1.8m x 0.4m x 0.4m | oak" } });
  fireEvent.click(button("Review brief · free"));
  expect(inSheet("Read the listed sizes · free")?.disabled).toBe(false);
  expect(screen.queryByTestId("review-line")).toBeNull();
  expect(screen.getByTestId("review-missing").textContent).toContain("Nothing that can be checked here.");
  // A price was read, and no model is available: that is no offer to pay.
  expect(within(screen.getByRole("dialog")).queryByRole("button", { name: /credits/ })).toBeNull();
  expect(writes).toEqual([]);
});

it("a list that is gone, failed or a scene already is not offered in the review", async () => {
  for (const status of ["failed", "confirmed"]) {
    sessionStorage.setItem("breakdown-draft:recent", "run-1");
    const { writes } = setup(projects, created, undefined, { "/api/breakdowns/run-1": { ...manualRun(1, "Flats"), status } });
    await opened({ projectId: "recent", brief: "A private hall." });
    fireEvent.click(button("Review brief · free"));
    await waitFor(() => expect(inSheet("List the parts yourself · free")?.disabled).toBe(false));
    expect(screen.queryByTestId("review-started")).toBeNull();
    expect(writes).toEqual([]);
    cleanup();
  }
});

it("the review says that a list already started keeps its own room", async () => {
  sessionStorage.setItem("breakdown-draft:recent", "run-1");
  setup(projects, created, undefined, { "/api/breakdowns/run-1": { ...manualRun(1, "Flats"), brief: "A hall", fixedDimensions: { width: 30, depth: 30, height: 9 } } });
  await opened({ projectId: "recent", brief: "A hall", fixedDimensions: { width: 12, depth: 8, height: 4 } });
  fireEvent.click(button("Review brief · free"));
  await waitFor(() => expect(screen.getByTestId("review-started").textContent).toContain("You started a parts list from these same words."));
  const room = () => screen.getByRole("rowheader", { name: "Room" }).closest("tr")!.textContent;
  expect(room()).toContain("Start blank gets this size. The parts list already started keeps its own room size.");
  fireEvent.click(inSheet("Start another list")!);
  expect(room()).toContain("The scene gets this size.");
});

it("while the names in use are read, the review sends the person back for the field that is not there", async () => {
  let release = (_: Response) => {};
  setup(projects, created, () => new Promise((resolve) => { release = resolve; }));
  act(() => openNewScene({ projectId: "recent" }));
  await waitFor(() => expect(destination()).toBe("Mirror pavilion"));
  // The names are still being read: the way to type one is a step back.
  fireEvent.click(button("Review brief · free"));
  expect(screen.getByTestId("review-step").textContent).toContain("go back to the brief and type one under More options to go on.");
  fireEvent.click(inSheet("Back to the brief")!);
  expect(screen.getByTestId("creation-panel").textContent).toContain("Start blank waits for a name; type one under More options to go on.");
  await act(async () => release(Response.json([])));
});

it("a list started without a brief is not said to come from these same words", async () => {
  setup(projects, created, undefined, { "/api/breakdowns/manual": { ...manualRun(1, "Flats"), brief: "Manual scene elements" } });
  await opened({ projectId: "recent" });
  fireEvent.click(button("Review brief · free"));
  fireEvent.click(inSheet("List the parts yourself · free")!);
  await screen.findByLabelText("Element 1");
  fireEvent.click(inSheet("Back to the brief")!);
  fireEvent.click(await waitFor(() => button("Review brief · free")));
  expect(inSheet("Open the parts list you started · free")).not.toBeNull();
  expect(screen.getByTestId("review-started").textContent).toMatch(/^A parts list was started for this project\./);
});

it("a size out of bounds is never left on screen beside the one that is used, and is not dropped without a word", async () => {
  const { bodies } = setup(projects, created);
  await opened({ projectId: "recent", brief: "A hall", fixedDimensions: { width: 12, depth: 8 } as never });
  const height = () => screen.getByRole<HTMLInputElement>("textbox", { name: "Scene height" });
  const wrong = (text: string) => { fireEvent.change(height(), { target: { value: text } }); fireEvent.blur(height()); };
  fireEvent.click(button("Review brief · free"));
  wrong("12000");
  fireEvent.click(inSheet("Back to the brief")!);
  expect(height().value).toBe("");
  const notKept = () => screen.queryByText(/^Not kept from the review: height\. A size must be from 0\.1 m to 10000(\.0)? m\.$/);
  expect(notKept()).not.toBeNull();
  fireEvent.change(height(), { target: { value: "5" } });
  expect(notKept()).toBeNull();
  fireEvent.change(height(), { target: { value: "" } });
  fireEvent.click(button("Review brief · free"));

  fireEvent.click(inSheet("Use 12.0 m")!);
  wrong("99999");
  expect(height().getAttribute("aria-invalid")).toBe("true");
  // The same size again: the field shows it, not what was typed over it.
  fireEvent.click(inSheet("Use 12.0 m")!);
  expect(height().value).toBe("12");
  expect(height().getAttribute("aria-invalid")).toBe("false");
  expect(document.activeElement).toBe(height());
  fireEvent.click(inSheet("Start blank · free")!);
  await waitFor(() => expect(bodies[0]?.bounds).toEqual({ width: 12, depth: 8, height: 12 }));
});

it("goes on with the draft, and writes back all it does not show", async () => {
  setup(projects, created);
  const picture = { key: "users/creator/a.png", name: "Plan of the hall", ref: { kind: "asset" as const, key: "users/creator/a.png" } };
  const gone = { key: null, name: "Saved reference 2 · unavailable", ref: { kind: "file" as const, fileId: "a".repeat(64) }, projectId: "older" };
  const file = { key: "users/creator/projects/recent/b.png", name: "Door", ref: { kind: "file" as const, fileId: "b".repeat(64) }, projectId: "recent" };
  const kept = { brief: "Kept words.", discipline: "film" as const, references: [picture, gone, file], projectId: "older", newName: "Spare name", open: false, savedAt: "2026-01-01T10:00:00.000Z",
    dimensions: { projectId: "recent", dimensions: { width: 9, depth: 8, height: 4 } }, fields: { audience: "Families" }, base: { projectId: "older", version: 4, parts: ["as saved"] } };
  keepBrief("creator", kept);
  await opened({ brief: "", speak: true }, "Harbour light exhibition");
  expect([brief().value, screen.getByLabelText<HTMLSelectElement>("Kind of scene").value]).toEqual(["Kept words.", "film"]);
  expect(screen.getAllByRole("img").map((one) => one.getAttribute("alt"))).toEqual(["Plan of the hall"]);
  // Opening it writes nothing, and its time is the draft's.
  expect(readKeptBrief("creator")).toEqual(kept);
  expect(screen.getByTestId("form-kept").textContent).toContain("2026");
  fireEvent.change(brief(), { target: { value: "Kept words, and more." } });
  expect(readKeptBrief("creator")).toEqual({ ...kept, brief: "Kept words, and more.", savedAt: expect.any(String) });
  // A part of a size stays, as typed.
  const width = screen.getByLabelText<HTMLInputElement>("Scene width");
  fireEvent.change(width, { target: { value: "12" } });
  expect(readKeptBrief("creator")).toMatchObject({ size: { width: 12 }, dimensions: kept.dimensions });
  fireEvent.click(button("Remove"));
  expect(readKeptBrief("creator")?.references).toEqual([gone, file]);

  // Clear takes the words alone.
  fireEvent.click(button("Clear"));
  expect(readKeptBrief("creator")).toMatchObject({ brief: "", base: kept.base, fields: kept.fields, references: [gone, file], size: { width: 12 } });
  fireEvent.click(button("Undo clear"));
  fireEvent.click(button("Clear draft"));
  expect([brief().value, width.isConnected, readKeptBrief("creator")]).toEqual(["", false, null]);
  expect(document.activeElement).toBe(brief());
  fireEvent.click(button("Undo clear"));
  expect(readKeptBrief("creator")).toMatchObject({ brief: "Kept words, and more.", references: [gone, file], size: { width: 12 }, base: kept.base, fields: kept.fields });
  expect(screen.getByLabelText<HTMLInputElement>("Scene width").value).toMatch(/^12/);
});

it("a project the form was opened for is not written to the draft; one picked here is", async () => {
  setup(projects, created);
  const kept = { brief: "Kept words.", discipline: "stage" as const, references: [], projectId: "", newName: null, open: true, savedAt: "2026-01-01T10:00:00.000Z" };
  keepBrief("creator", kept);
  await opened({ projectId: "older" }, "Harbour light exhibition");
  fireEvent.change(brief(), { target: { value: "Kept words, edited." } });
  expect(readKeptBrief("creator")?.projectId).toBe("");
  fireEvent.change(picker(), { target: { value: "recent" } });
  expect(readKeptBrief("creator")?.projectId).toBe("recent");
  fireEvent.change(picker(), { target: { value: picker().options[picker().options.length - 1].value } });
  fireEvent.change(screen.getByLabelText("Name of the new project"), { target: { value: "Harbour gala" } });
  expect(readKeptBrief("creator")).toMatchObject({ projectId: "", newName: "Harbour gala" });
  cleanup();
  setup(projects, created);
  await opened(undefined, "New project…");
  expect(screen.getByLabelText("Name of the new project")).toHaveProperty("value", "Harbour gala");
});

it("a recipe opened over a draft leaves it alone, and Clear gives the words back", async () => {
  setup(projects, created);
  const kept = { brief: "Kept words.", discipline: "film" as const, references: [], projectId: "", newName: null, open: true, savedAt: "2026-01-01T10:00:00.000Z" };
  keepBrief("creator", kept);
  await opened({ newProject: { title: "Three-room exhibition", category: "stage-design" }, brief: "A recipe." }, "New project…");
  expect(screen.getByTestId("form-kept").textContent).toBe("Another draft is kept on this device · this one is not");
  fireEvent.click(button("Clear"));
  expect(brief().value).toBe("");
  fireEvent.click(button("Undo clear"));
  expect(brief().value).toBe("A recipe.");
  fireEvent.click(screen.getByRole("button", { name: "Close" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(readKeptBrief("creator")).toEqual(kept);
});

it("pictures the blank scene does not receive stay in the draft, without a question", async () => {
  setup(projects, created);
  const picture = { key: "users/creator/a.png", name: "Plan", ref: { kind: "asset" as const, key: "users/creator/a.png" } };
  keepBrief("creator", { brief: "Kept words.", discipline: "stage", references: [picture], projectId: "", newName: null, open: true, savedAt: "2026-01-01T10:00:00.000Z" });
  await opened();
  fireEvent.click(blank());
  await waitFor(() => expect(navigate).toHaveBeenCalledWith("/studio/scene-1"));
  expect(readKeptBrief("creator")).toMatchObject({ brief: "", references: [picture] });
});

it("opened again, the list made from the draft's own words comes back; one made from other words is offered", async () => {
  sessionStorage.setItem("breakdown-draft:recent", "run-1");
  const kept = { brief: "Forty careful parts", discipline: "stage" as const, references: [], projectId: "recent", newName: null, open: true, savedAt: "2026-01-01T10:00:00.000Z" };
  keepBrief("creator", kept);
  const run = manualRun(1, "Flats");
  setup(projects, created, undefined, { "/api/breakdowns/run-1": { ...run, brief: kept.brief } });
  act(() => openNewScene({ projectId: "recent" }));
  expect(await screen.findByLabelText("Element 1")).toBeTruthy();
  fireEvent.click(inSheet("Back to the brief")!);
  await waitFor(() => expect(brief().value).toBe(kept.brief));
  expect(readKeptBrief("creator")).toEqual(kept);
  cleanup();
  setup(projects, created, undefined, { "/api/breakdowns/run-1": { ...run, brief: "Other words" } });
  await opened({ projectId: "recent" });
  await act(async () => { await new Promise((done) => setTimeout(done, 20)); });
  expect(brief().value).toBe(kept.brief);
  expect(button("Open the unfinished parts list")).toBeTruthy();
});

const keptWords = { brief: "Kept words.", discipline: "film" as const, references: [], projectId: "", newName: null, open: true, savedAt: "2026-01-01T10:00:00.000Z" };
const newProject = (name: string) => {
  fireEvent.change(picker(), { target: { value: "new" } });
  fireEvent.change(screen.getByLabelText("Name of the new project"), { target: { value: name } });
};

it("Clear and Undo clear leave the project the form was opened for", async () => {
  const { bodies } = setup(projects, created);
  const picture = { key: "users/creator/a.png", name: "Plan", ref: { kind: "asset" as const, key: "users/creator/a.png" } };
  for (const over of [{ projectId: "older" }, { base: { projectId: "older", version: 2, parts: [] } }]) for (const name of ["Clear", "Clear draft"]) {
    keepBrief("creator", { ...keptWords, references: [picture], ...over });
    await opened({ projectId: "recent" });
    fireEvent.click(button(name));
    expect([brief().value, destination()]).toEqual(["", "Mirror pavilion"]);
    fireEvent.click(button("Undo clear"));
    expect([brief().value, destination()]).toEqual(["Kept words.", "Mirror pavilion"]);
    // The draft's own project is still its own.
    expect(readKeptBrief("creator")).toMatchObject({ brief: "Kept words.", projectId: "", references: [picture], ...over });
  }
  fireEvent.click(blank());
  await waitFor(() => expect(bodies[0]?.project).toEqual({ kind: "existing", id: "recent" }));
});

it("a new project the draft names is made once: the draft goes on in it, for a parts list and for a scene", async () => {
  let list = projects;
  const gala = { id: "gala", title: "Gala" };
  setup(async () => Response.json(list), () => { list = [gala, ...projects]; return Response.json({ id: "scene-1", projectId: "gala" }, { status: 201 }); });
  const answer = globalThis.fetch;
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
    if (url === "/api/projects" && init?.method === "POST") { list = [gala, ...projects]; return Response.json(gala, { status: 201 }); }
    if (url === "/api/breakdowns/manual") return Response.json({ ...manualRun(1, "Flats"), projectId: "gala", brief: "Kept words." }, { status: 201 });
    return answer(url, init);
  }));
  keepBrief("creator", { ...keptWords, newName: "Gala" });
  await opened(undefined, "New project…");
  fireEvent.click(button(/^Review brief/));
  fireEvent.click(await screen.findByRole("button", { name: /^List the parts yourself/ }));
  expect(await screen.findByLabelText("Element 1")).toBeTruthy();
  expect(readKeptBrief("creator")).toMatchObject({ brief: "Kept words.", projectId: "gala", newName: null });
  cleanup();
  sessionStorage.clear();

  // Picked and named here, and a picture stays behind. The list of projects is still the empty one from before.
  list = [];
  const picture = { key: "users/creator/a.png", name: "Plan", ref: { kind: "asset" as const, key: "users/creator/a.png" } };
  keepBrief("creator", { ...keptWords, references: [picture] });
  setup(async () => Response.json(list), () => Response.json({ id: "scene-1", projectId: "gala" }, { status: 201 }));
  await opened(undefined, "New project…");
  newProject("Gala");
  expect(readKeptBrief("creator")).toMatchObject({ projectId: "", newName: "Gala" });
  fireEvent.click(blank());
  await waitFor(() => expect(navigate).toHaveBeenCalled());
  expect(readKeptBrief("creator")).toMatchObject({ brief: "", references: [picture], projectId: "gala", newName: null });
});

it("a new project picked here comes before the project of the saved draft", async () => {
  setup(projects, created);
  const base = { projectId: "older", version: 2, parts: [] };
  keepBrief("creator", { ...keptWords, base });
  await opened(undefined, "Harbour light exhibition");
  newProject("Gala");
  expect(readKeptBrief("creator")).toMatchObject({ projectId: "", newName: "Gala", base });
  cleanup();
  setup(projects, created);
  await opened(undefined, "New project…");
  expect(screen.getByLabelText("Name of the new project")).toHaveProperty("value", "Gala");
});

it("the draft's size stays with it when another project is picked, and the first project keeps its own", async () => {
  setup(projects, created);
  const dimensions = { projectId: "older", dimensions: { width: 9, depth: 8, height: 4 } };
  keepBrief("creator", { ...keptWords, dimensions, base: { projectId: "older", version: 2, parts: [] } });
  await opened(undefined, "Harbour light exhibition");
  fireEvent.change(picker(), { target: { value: "recent" } });
  expect(readKeptBrief("creator")).toMatchObject({ projectId: "recent", size: { width: 9, depth: 8, height: 4 }, dimensions });
  cleanup();
  setup(projects, created);
  await opened();
  expect(screen.getByLabelText<HTMLInputElement>("Scene width").value).toMatch(/^9/);
  // Opened for a project that shows none, and moved to its own: nothing was said about the size, so it stays.
  cleanup();
  setup(projects, created);
  keepBrief("creator", { ...keptWords, dimensions });
  await opened({ projectId: "recent" });
  fireEvent.change(picker(), { target: { value: "older" } });
  expect(readKeptBrief("creator")).toMatchObject({ projectId: "older", dimensions });
});

it("a refused request's choices beside the draft's own words are shown and not written, until one is changed", async () => {
  // Sent before a reload, and its reply was lost.
  sessionStorage.setItem("free-scene-creation:creator", JSON.stringify({ requestId: "1c0f5a0e-5b0c-4b7e-9a53-6f6d1f2f3a4c", project: { kind: "new", title: "Refused project", category: "stage-design" },
    title: "Harbour light exhibition", sample: "harbour-light", discipline: "game", bounds: { width: 18, depth: 8, height: 3 } }));
  setup(projects, () => new Response("{}", { status: 403 }));
  const answer = globalThis.fetch;
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => url.startsWith("/api/scene-creations/")
    ? Response.json({ details: { account: "creator" } }, { status: 404 }) : answer(url, init)));
  const kept = { ...keptWords, size: { width: 5, depth: 5, height: 3 }, projectId: "older" };
  keepBrief("creator", kept);
  act(() => openNewScene());
  fireEvent.click(await screen.findByRole("button", { name: "Retry once" }));
  await screen.findByTestId("creation-panel");
  const kind = () => screen.getByLabelText<HTMLSelectElement>("Kind of scene"), width = () => screen.getByLabelText<HTMLInputElement>("Scene width");
  expect([brief().value, kind().value, destination()]).toEqual(["Kept words.", "game", "New project…"]);
  expect(width().value).toMatch(/^18/);
  fireEvent.change(brief(), { target: { value: "Kept words, and more." } });
  expect(readKeptBrief("creator")).toEqual({ ...kept, brief: "Kept words, and more.", savedAt: expect.any(String) });
  // The words alone are cleared: the choices on screen stay.
  fireEvent.click(button("Clear"));
  expect([brief().value, kind().value, destination()]).toEqual(["", "game", "New project…"]);
  expect(width().value).toMatch(/^18/);
  fireEvent.click(button("Undo clear"));
  expect(readKeptBrief("creator")).toMatchObject({ brief: "Kept words, and more.", projectId: "older", newName: null });
  fireEvent.change(kind(), { target: { value: "interior" } });
  fireEvent.change(width(), { target: { value: "20" } });
  expect(readKeptBrief("creator")).toMatchObject({ discipline: "interior", size: { width: 20 } });
});
