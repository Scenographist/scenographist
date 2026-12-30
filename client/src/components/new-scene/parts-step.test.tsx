import { renderRecording as render } from "./assistance-recording-fixture";
import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, expect, it, vi } from "vitest";
import { confirmBreakdownSchema, normalizeBreakdownRows, patchBreakdownSchema } from "@shared/breakdown";
import { proposalIssues, type Proposal } from "@shared/breakdown-proposal";
import { drawnRooms, withDrawnRooms } from "@shared/drawing/rooms";
import { getQueryFn } from "@/lib/queryClient";
import { Toaster } from "@/components/ui/toaster";
import { NewSceneSheet, openNewScene } from "./new-scene-sheet";
import { sizeCount, sizeSources, type PartRow } from "./size-source";

afterEach(() => { cleanup(); sessionStorage.clear(); vi.unstubAllGlobals(); });

const brief = "A gallery hall with an oak bench 1.8 m wide, one plinth and a tall lamp by the door.";
const row = (element: string, over: Partial<PartRow> = {}): PartRow => ({
  element, type: "prop", quantity: 1, size: { width: 1, depth: 1, height: 1 }, material: "", sourcePhrase: null, source: null, assumed: true, ...over,
});
const inWords = (phrase: string, text = brief) => ({ sourcePhrase: phrase, source: { start: text.indexOf(phrase), end: text.indexOf(phrase) + phrase.length }, assumed: false });

/**
 * A stored draft behind the real sheet. By default its Worker is this version's: the real
 * schemas refuse a field they do not know. `records` answers as one that keeps `assumedSize`.
 */
function server(rows: PartRow[], { records = false, header = {} as object, confirm = [] as Response[], rename = 200, proposal = null as Proposal | null } = {}) {
  let tick = 0;
  let stored = {
    id: "parts", projectId: "p", sceneId: null, brief, discipline: "stage", fixedDimensions: null, referenceKeys: [],
    header: { period: "", mood: "", palette: [], performerCount: 0, ...header }, rows, status: "draft", modelId: "recorded/fixture",
    durationMs: null, error: null, quotedCredits: 0, createdAt: "", updatedAt: "t0", proposal,
  };
  const calls: { call: string; body: any }[] = [];
  const hold: { save?: Promise<void> } = {};
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input), method = init?.method ?? "GET", body = typeof init?.body === "string" ? JSON.parse(init.body) : undefined;
    if (method !== "GET") calls.push({ call: `${method} ${url}`, body });
    if (url.includes("/price")) return Response.json({ error: "No quote" }, { status: 503 });
    if (url === "/api/projects") return Response.json([{ id: "p", title: "Gallery study" }]);
    if (url === "/api/breakdowns/parts" && method === "PATCH") {
      if (hold.save) await hold.save;
      const marks = body.rows.map((one: PartRow) => one.assumedSize);
      const plain = records ? { ...body, rows: body.rows.map(({ assumedSize, ...one }: PartRow) => one) } : body;
      const read = patchBreakdownSchema.safeParse(plain);
      if (!read.success) return Response.json({ error: "Invalid request" }, { status: 400 });
      if (body.expectedUpdatedAt !== stored.updatedAt) return Response.json({ error: "This draft changed after you reviewed it." }, { status: 409 });
      // As in worker/routes/breakdown.ts: a proposal that is sent must fit the rows.
      if (body.proposal && proposalIssues(body.proposal, brief, body.rows.length).length) return Response.json({ error: "The proposal refers to rooms or rows that do not exist" }, { status: 422 });
      stored = { ...stored, header: body.header, updatedAt: `t${++tick}`, proposal: body.proposal ?? stored.proposal,
        rows: normalizeBreakdownRows(read.data.rows, brief).map((one, i) => marks[i] ? { ...one, assumedSize: marks[i] } : one) };
      return Response.json(stored);
    }
    if (url === "/api/breakdowns/parts") return Response.json(stored);
    if (url === "/api/breakdowns/parts/confirm") {
      if (!confirmBreakdownSchema.safeParse(body).success) return Response.json({ error: "Invalid request" }, { status: 400 });
      return confirm.shift() ?? Response.json({ id: "made", projectId: "p", title: brief.slice(0, 80) }, { status: 201 });
    }
    if (url === "/api/assets") return Response.json({ key: "users/fixture/assets/plan.png" });
    if (url === "/api/scenes/made") return Response.json({ error: "Not now" }, { status: rename });
    return Response.json([]);
  }));
  return { calls, hold, stored: () => stored, count: (call: string) => calls.filter((one) => one.call === call).length };
}
const CONFIRM = "POST /api/breakdowns/parts/confirm", SAVE = "PATCH /api/breakdowns/parts";
/** The project's unfinished list, as the sheet opens it again. */
async function openList() {
  sessionStorage.setItem("breakdown-draft:p", "parts");
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, queryFn: getQueryFn({ on401: "throw" }) } } });
  render(<QueryClientProvider client={client}><NewSceneSheet /><Toaster /></QueryClientProvider>);
  act(() => openNewScene({ projectId: "p" }));
  await screen.findByLabelText("Element 1");
}
const field = (label: string) => screen.getByLabelText(label) as HTMLInputElement;
const openButton = () => screen.getByRole("button", { name: "Open the scene · free" });
const from = (n: number) => within(screen.getAllByTestId("part")[n - 1]).getByTestId("size-source");
const lines = (n: number) => Array.from(from(n).querySelectorAll("p")).map((p) => p.textContent);
/** Typed, and the field not left. */
const type = (label: string, text: string) => { act(() => field(label).focus()); fireEvent.change(field(label), { target: { value: text } }); };
const press = (at: Element, over: object = {}) => fireEvent.keyDown(at, { key: "Enter", ctrlKey: true, ...over });
const opened = () => waitFor(() => expect(location.pathname).toBe("/studio/made"));

it("says a size is assumed, given or not recorded only as far as the draft says", () => {
  const size = { width: 1.8, depth: 0.45, height: 1 };
  const all = (source: string) => ({ width: source, depth: source, height: source });
  // Nothing recorded: not even a size that stands in the words is claimed.
  expect(sizeSources(row("Bench", { size, ...inWords("oak bench") }), brief)).toEqual(all("Not recorded"));
  expect(sizeSources(row("Bench", { size, ...inWords("oak bench"), assumedSize: { height: 1 } }), brief))
    .toEqual({ width: "From your words", depth: "Set by you", height: "Assumed" });
  // Also where the phrase itself holds the size.
  expect(sizeSources(row("Bench", { size, ...inWords("oak bench 1.8 m wide"), assumedSize: { height: 1 } }), brief))
    .toEqual({ width: "From your words", depth: "Set by you", height: "Assumed" });
  // A mark is only for the size it was made for.
  expect(sizeSources(row("Bench", { size, assumedSize: { height: 2 } }), brief)).toEqual(all("Set by you"));
  const listed = "Plinth | prop | 1 | 3ft x 1ft x 2m | birch";
  expect(sizeSources(row("Plinth", { size: { width: 0.9144, depth: 0.3048, height: 2.5 }, ...inWords(listed, listed), assumedSize: {} }), listed))
    .toEqual({ width: "From your words", depth: "From your words", height: "Set by you" });
});

it("counts parts, whatever is or is not recorded", () => {
  const given = row("A", { assumedSize: {} }), assumed = row("B", { quantity: 12, assumedSize: { width: 1, depth: 1 } }), unknown = row("C");
  expect(sizeCount([given])).toBe("1 part · no assumed sizes");
  expect(sizeCount([given, assumed, unknown])).toBe("3 parts · 1 with assumed sizes · 1 not recorded");
  expect(sizeCount([unknown, unknown])).toBe("2 parts · where the sizes come from is not recorded");
});

it("without recorded marks it says Not recorded, also after an edit, and sends this version's server nothing it refuses", async () => {
  const api = server([row("Bench"), row("Lamp")]);
  await openList();
  expect(lines(1)).toEqual(["Not recorded"]);
  expect(screen.queryByRole("button", { name: /^Keep/ })).toBeNull();
  type("width 1", "2.5"); fireEvent.blur(field("width 1"));
  fireEvent.click(screen.getByRole("button", { name: "+ Add element" }));
  await waitFor(() => expect(api.stored().rows).toHaveLength(3));
  expect(JSON.stringify(api.calls)).not.toContain("assumedSize");
  expect(lines(1)).toEqual(["Not recorded"]);
  expect(lines(3)).toEqual(["Not recorded"]);
  expect(screen.queryByRole("alert")).toBeNull();
});

it("fills the column by itself once the answers carry marks, and keeps them true", async () => {
  const one = { width: 1, depth: 1, height: 1 };
  const api = server([row("Bench", { size: { width: 1.8, depth: 1, height: 1 }, ...inWords("oak bench"), assumedSize: { depth: 1, height: 1 } }), row("Plinth", { assumedSize: one })], { records: true });
  await openList();
  expect(lines(1)).toEqual(["Width: From your words", "Depth, height: Assumed"]);
  expect(lines(2)).toEqual(["Assumed"]);
  expect(screen.getByTestId("size-count").textContent).toBe("2 parts · 2 with assumed sizes");
  // A typed size ends its mark. Keep ends the others.
  type("depth 1", "0.45"); fireEvent.blur(field("depth 1"));
  expect(lines(1)).toEqual(["Width: From your words", "Depth: Set by you", "Height: Assumed"]);
  fireEvent.click(within(from(1)).getByRole("button", { name: "Keep 1 m, element 1" }));
  expect(lines(1)).toEqual(["Width: From your words", "Depth, height: Set by you"]);
  expect(document.activeElement).toBe(from(1));
  // A box added by hand is assumed, where that can be kept.
  fireEvent.click(screen.getByRole("button", { name: "+ Add element" }));
  expect(lines(3)).toEqual(["Assumed"]);
  expect(screen.getByTestId("size-count").textContent).toBe("3 parts · 2 with assumed sizes");
  await waitFor(() => expect(api.stored().rows.map((r) => r.assumedSize)).toEqual([{}, one, one]));
  // Assumed sizes hold nothing up.
  fireEvent.click(openButton());
  await opened();
  expect(api.count(CONFIRM)).toBe(1);
});

it.each(["ctrlKey", "metaKey"])("%s+Enter in a size field saves that size, then opens one scene", async (key) => {
  const api = server([row("Bench")]);
  await openList();
  type("width 1", "2.4");
  press(field("width 1"), { ctrlKey: false, [key]: true });
  press(document.body); // again, before the first is answered
  await opened();
  expect(api.calls.map((one) => one.call)).toEqual([SAVE, CONFIRM]);
  expect(api.calls[0].body.rows[0].size).toEqual({ width: 2.4, depth: 1, height: 1 });
  expect(api.calls[1].body).toEqual({ expectedUpdatedAt: "t1" });
});

it("a size that cannot be read stops the key, the button and the other ways on, and gets the focus", async () => {
  const api = server([row("Bench"), row("Lamp")]);
  await openList();
  const bad = field("height 2");
  type("height 2", "tall");
  press(bad);
  expect(document.activeElement).toBe(bad);
  expect(bad.getAttribute("aria-invalid")).toBe("true");
  for (const button of [openButton(), screen.getByRole("button", { name: "Start blank · free" }), screen.getByRole("button", { name: "Back to the brief" })]) {
    act(() => button.focus());
    fireEvent.click(button);
    expect(document.activeElement).toBe(bad);
  }
  press(field("Material 1"));
  expect(document.activeElement).toBe(bad);
  await new Promise((r) => setTimeout(r, 600));
  expect(api.calls).toEqual([]);
  expect(bad.value).toBe("tall");
  // Put right, the same key goes on.
  fireEvent.change(bad, { target: { value: "2" } });
  press(bad);
  await opened();
  expect(api.stored().rows[1].size.height).toBe(2);
});

it("a press while an edit is being saved waits for it, and two presses make one scene", async () => {
  const api = server([row("Bench")]);
  let release!: () => void;
  api.hold.save = new Promise((r) => { release = r; });
  await openList();
  fireEvent.change(field("Element 1"), { target: { value: "Long bench" } });
  await waitFor(() => expect(api.count(SAVE)).toBe(1));
  const button = openButton();
  expect(button).toHaveProperty("disabled", false);
  fireEvent.click(button); fireEvent.click(button); press(document.body);
  // Nothing can be typed over a list that is on its way.
  expect(field("Element 1").matches(":disabled")).toBe(true);
  expect(screen.queryByText(/extracting scene elements/)).toBeNull();
  release();
  await opened();
  expect(api.count(CONFIRM)).toBe(1);
  expect(api.stored().rows[0].element).toBe("Long bench");
});

it("Start blank and Open the scene, pressed one after the other during a save, make one scene", async () => {
  const api = server([row("Bench")]);
  let release!: () => void;
  api.hold.save = new Promise((r) => { release = r; });
  await openList();
  type("width 1", "2");
  fireEvent.click(screen.getByRole("button", { name: "Start blank · free" }));
  press(document.body);
  release();
  await waitFor(() => expect(api.calls.map((one) => one.call)).toEqual([SAVE, "POST /api/scenes/create"]));
  expect(api.stored().rows[0].size.width).toBe(2);
});

it("a refused save makes no scene and keeps the edit; the button gets the focus the field lost", async () => {
  const api = server([row("Bench")]);
  await openList();
  api.stored().updatedAt = "another tab";
  type("width 1", "3");
  press(field("width 1"));
  expect((await screen.findByRole("alert")).textContent).toContain("changed after you reviewed it");
  expect(document.activeElement).toBe(openButton());
  expect(api.count(CONFIRM)).toBe(0);
  expect(field("width 1").value).toBe("3");
});

it("the second click of a double click that led here makes nothing", async () => {
  const api = server([row("Bench")]);
  await openList();
  fireEvent.click(openButton(), { detail: 2 });
  fireEvent.click(screen.getByRole("button", { name: "Start blank · free" }), { detail: 2 });
  await new Promise((r) => setTimeout(r, 50));
  expect(api.calls).toEqual([]);
});

it("an edit and a typed size survive Close, Back to the brief, and another opening of the sheet", async () => {
  const api = server([row("Bench")]);
  await openList();
  type("width 1", "2");
  fireEvent.click(screen.getByRole("button", { name: "Close" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(api.stored().rows[0].size.width).toBe(2);
  act(() => openNewScene({ projectId: "p" }));
  await screen.findByLabelText("Element 1");
  type("depth 1", "3");
  fireEvent.click(screen.getByRole("button", { name: "Back to the brief" }));
  await screen.findByLabelText("Brief");
  expect(api.stored().rows[0].size.depth).toBe(3);
  fireEvent.click(screen.getByRole("button", { name: "Open the unfinished parts list" }));
  fireEvent.change(await screen.findByLabelText("Material 1"), { target: { value: "oak" } });
  act(() => openNewScene({ projectId: "p" }));
  await waitFor(() => expect(api.stored().rows[0].material).toBe("oak"));
});

it("shows the name the scene gets, and gives it the one typed here", async () => {
  const api = server([row("Bench")], { header: { period: "1920s" } });
  await openList();
  expect(field("Scene name").value).toBe("1920s scene");
  fireEvent.change(field("Scene name"), { target: { value: "Bench study" } });
  fireEvent.click(openButton());
  await opened();
  expect(api.calls.map(({ call, body }) => [call, body])).toEqual([[CONFIRM, { expectedUpdatedAt: "t0" }], ["PATCH /api/scenes/made", { title: "Bench study" }]]);
});

it("opens the scene and says so when its typed name could not be saved", async () => {
  server([row("Bench")], { rename: 503 });
  await openList();
  fireEvent.change(field("Scene name"), { target: { value: "Bench study" } });
  fireEvent.click(openButton());
  await opened();
  expect(await screen.findByText("The scene kept its first name")).toBeTruthy();
});

it("deleting a part leaves an unreadable size with its own part, and the focus on the next one", async () => {
  const api = server([row("Bench"), row("Lamp"), row("Plinth")]);
  await openList();
  type("height 2", "tall"); fireEvent.blur(field("height 2"));
  fireEvent.click(screen.getByRole("button", { name: "Delete element 1" }));
  expect([field("Element 1").value, field("height 1").value, field("height 2").value]).toEqual(["Lamp", "tall", "1"]);
  expect(document.activeElement).toBe(screen.getByRole("button", { name: "Delete element 1" }));
  fireEvent.click(screen.getByRole("button", { name: "Delete element 2" }));
  fireEvent.click(openButton());
  expect(document.activeElement).toBe(field("height 1"));
  await waitFor(() => expect(api.stored().rows.map((r) => r.element)).toEqual(["Lamp"]));
  expect(api.count(CONFIRM)).toBe(0);
  expect(JSON.stringify(api.calls)).not.toContain('"key"');
});

it("after a refused save it does not say edits are saved, and every refused Close brings its reason", async () => {
  const api = server([row("Bench")]);
  await openList();
  const stamp = api.stored().updatedAt;
  api.stored().updatedAt = "another tab";
  fireEvent.change(field("Element 1"), { target: { value: "Long bench" } });
  await screen.findByText("The last edits are not saved. They are only on this page.");
  expect(screen.queryByText(/Edits are saved as you go/)).toBeNull();
  for (let i = 0; i < 2; i++) {
    const close = screen.getByRole("button", { name: "Close" });
    act(() => close.focus());
    fireEvent.click(close);
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("alert")));
    expect(within(screen.getByRole("alert")).getByRole("button", { name: "Discard unsaved edits and close" })).toBeTruthy();
  }
  // Saved after all, the line and the way out go.
  api.stored().updatedAt = stamp;
  fireEvent.change(field("Element 1"), { target: { value: "Longer bench" } });
  await screen.findByText(/Edits are saved as you go/);
  expect(screen.queryByRole("alert")).toBeNull();
});

it("asks before Open the scene leaves a picture behind that nothing else holds", async () => {
  const api = server([row("Bench")]);
  await openList();
  fireEvent.click(screen.getByRole("button", { name: "Back to the brief" }));
  await screen.findByLabelText("Brief");
  const files = [new File(["x"], "plan.png", { type: "image/png" })];
  fireEvent.change(document.querySelector('[data-new-scene] input[type="file"]')!, { target: { files } });
  await screen.findByRole("img", { name: "Reference 1" });
  fireEvent.click(screen.getByRole("button", { name: "Open the unfinished parts list" }));
  await screen.findByLabelText("Element 1");
  fireEvent.click(openButton());
  const ask = screen.getByRole("alertdialog", { name: "This would be lost" });
  expect(ask.textContent).toContain("The picture you added.");
  expect(api.count(CONFIRM)).toBe(0);
  fireEvent.click(within(ask).getByRole("button", { name: "Open the scene anyway" }));
  await opened();
  expect(api.count(CONFIRM)).toBe(1);
});

/** Two rooms from a plan, sized but with no height, beside a room from the words that holds part 2. */
const fromPlan = (): Proposal => {
  const open = { value: null, basis: "unresolved", source: null } as const;
  const hall: Proposal = { version: 1, rooms: [{ id: "room-hall", label: "Hall", width: open, depth: open, height: open, source: null }], objects: [{ row: 1, roomId: "room-hall" }], ambience: [], cues: [] };
  const wall = (x: number) => ({ type: "rectangle" as const, points: [{ x, y: 0 }], endPoint: { x: x + 200, y: 100 }, color: "#000000", strokeWidth: 3 });
  return withDrawnRooms(hall, drawnRooms({ over: null, actions: [wall(0), wall(300)] })!.rooms, { room: 0, side: "width", metres: 10 }).proposal;
};
const placed = (api: ReturnType<typeof server>) => api.stored().proposal!.objects.map((o) => [o.roomId, api.stored().rows[o.row].element]);
const saves = (api: ReturnType<typeof server>) => api.calls.filter((one) => one.call === SAVE);

it("keeps each room on its own part when another part is deleted, so that the scene still opens", async () => {
  const api = server([row("Bench"), row("Lamp"), row("Plinth")], { records: true, proposal: fromPlan() });
  await openList();
  type("Height of Drawn room 1", "3"); fireEvent.blur(field("Height of Drawn room 1"));
  // Text that is not a size yet stays with its part.
  type("width 3", "wide");
  fireEvent.click(screen.getByRole("button", { name: /^Delete element 1/ }));
  expect(field("width 2").value).toBe("wide");
  await waitFor(() => expect(placed(api)).toEqual([["room-hall", "Lamp"], ["room-drawn-1", "Drawn room 1"]]));
  expect(api.stored().rows.map((one) => one.element)).toEqual(["Lamp", "Plinth", "Drawn room 1"]);
});

it("sends the proposal only when it was changed here, and again after a refused save", async () => {
  // One stored earlier that points past the end must not hold up another edit.
  const bad = { ...fromPlan(), objects: [{ row: 9, roomId: "room-hall" }] };
  const api = server([row("Bench"), row("Lamp")], { records: true, proposal: bad });
  await openList();
  type("width 1", "2"); fireEvent.blur(field("width 1"));
  await waitFor(() => expect(saves(api)).toHaveLength(1));
  expect(saves(api)[0].body).not.toHaveProperty("proposal");
  expect(screen.queryByRole("alert")).toBeNull();
  let fail!: (e: Error) => void;
  api.hold.save = new Promise((_, no) => { fail = no; });
  fireEvent.click(screen.getByRole("button", { name: /^Delete element 2/ }));
  await waitFor(() => expect(saves(api)).toHaveLength(2));
  // Typed while that save is under way, which then fails.
  type("width 1", "4"); fireEvent.blur(field("width 1"));
  api.hold.save = undefined;
  await act(async () => fail(new TypeError("Failed to fetch")));
  await waitFor(() => expect(api.stored().rows.map((one) => one.size.width)).toEqual([4]));
  expect(saves(api).at(-1)!.body.proposal.objects).toEqual([]);
});

it("takes a height that was typed and not left into the scene, and stops at one it cannot read", async () => {
  const api = server([row("Bench"), row("Lamp")], { records: true, proposal: fromPlan() });
  await openList();
  type("Height of Drawn room 1", "tall");
  fireEvent.click(openButton());
  expect(document.activeElement).toBe(field("Height of Drawn room 1"));
  expect(api.count(CONFIRM)).toBe(0);
  type("Height of Drawn room 1", "3");
  fireEvent.click(openButton());
  await opened();
  expect(api.stored().rows.at(-1)).toMatchObject({ element: "Drawn room 1", size: { width: 10, depth: 5, height: 3 }, assumedSize: { depth: 5 } });
});
