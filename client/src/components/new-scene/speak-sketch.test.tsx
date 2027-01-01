// Speak and Sketch in New scene (#155), over the whole app with synthetic answers. The canvas is a stand-in: jsdom has none.
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { openNewScene } from "./new-scene-sheet";
import { placeAfterSentence } from "./brief-field";
import { readKeptBrief } from "@/lib/kept-brief";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { queryClient } from "@/lib/queryClient";
import App from "@/App";
import DrawPage from "@/pages/draw";
import { TooltipProvider } from "@/components/ui/tooltip";
import { QueryClientProvider } from "@tanstack/react-query";
import { SceneHistoryControls } from "@/components/studio/scene-history-controls";
import { answerPaged } from "@/test/paged-answer";

globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} } as unknown as typeof ResizeObserver;
Element.prototype.scrollIntoView ??= () => {};
const large = vi.hoisted(() => ({ on: false }));
vi.mock("@/hooks/use-large-text", () => ({ useLargeText: () => large.on, watchTextSize: () => {} }));

let finishUpload: (ok: boolean) => void;
beforeEach(() => {
  vi.stubGlobal("matchMedia", (query: string) => ({ matches: false, media: query, onchange: null, addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {}, dispatchEvent: () => false }));
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(new Proxy({}, { get: () => () => {}, set: () => true }) as never);
  vi.spyOn(HTMLCanvasElement.prototype, "toBlob").mockImplementation((done) => done(new Blob(["png"], { type: "image/png" })));
  vi.spyOn(HTMLCanvasElement.prototype, "getBoundingClientRect").mockReturnValue({ left: 0, top: 0, width: 800, height: 600, x: 0, y: 0, right: 800, bottom: 600, toJSON() {} });
  Object.assign(HTMLElement.prototype, { setPointerCapture() {}, releasePointerCapture() {}, hasPointerCapture: () => false });
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const { pathname } = new URL(String(input), "http://shell.test");
    if (pathname === "/api/auth/user") return Response.json({ id: "user-sketch", email: "sketch@example.test", subscriptionTier: "concept" });
    if (pathname === "/api/stripe/products") return Response.json({ data: [] });
    if (pathname === "/api/usage/scenes") return Response.json({ scenes: [] });
    if (pathname === "/api/assets" && init?.method === "POST")
      return await new Promise<boolean>((done) => { finishUpload = done; }) ? Response.json({ key: "users/fixture/assets/sketch.png" }) : Response.json({ error: "Storage is busy" }, { status: 503 });
    return answerPaged(String(input), () => Response.json([]));
  }));
});
afterEach(() => {
  cleanup();
  queryClient.clear();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  localStorage.clear();
  sessionStorage.clear();
  large.on = false;
  history.replaceState(null, "", "/");
});

const use = () => screen.getByTestId<HTMLButtonElement>("button-use-sketch");
const ask = () => screen.queryByRole("alertdialog", { name: "Discard this sketch?" });
const answer = (name: string) => fireEvent.click(within(ask()!).getByRole("button", { name }));
async function draw(beside?: React.ReactNode) {
  history.replaceState(null, "", "/draw");
  render(<>{beside}<App /></>);
  await stroke();
}
async function stroke() {
  const canvas = await screen.findByTestId("canvas-drawing", {}, { timeout: 15_000 });
  // The board listens for a stroke once it knows its size.
  await waitFor(() => {
    const pointer = { pointerId: 1, isPrimary: true, button: 0, pointerType: "mouse" };
    fireEvent.pointerDown(canvas, { ...pointer, clientX: 100, clientY: 100 });
    fireEvent.pointerMove(canvas, { ...pointer, clientX: 150, clientY: 150 });
    fireEvent.pointerUp(canvas, { ...pointer, clientX: 160, clientY: 160 });
    expect(use().disabled).toBe(false);
  });
}

it.each([true, false])("keeps a sketch out of the brief that was discarded while it was being added (upload done: %s)", async (done) => {
  await draw();
  fireEvent.click(use());
  await waitFor(() => expect(use().textContent).toBe("Adding…"));
  fireEvent.click(screen.getByTestId("button-cancel-sketch"));
  answer("Discard sketch");
  await waitFor(() => expect(screen.queryByTestId("brief-sketch")).toBeNull());
  await act(async () => finishUpload(done));
  await waitFor(() => expect(screen.getByTestId<HTMLButtonElement>("button-brief-sketch").disabled).toBe(false));
  expect(document.body.textContent).toContain("Reference images · 0/6");
  expect(document.body.textContent).not.toContain("Storage is busy");
}, 30_000);

it("closes the question with the board once the sketch is in the brief, so the next board opens without it", async () => {
  await draw();
  fireEvent.click(use());
  await waitFor(() => expect(use().textContent).toBe("Adding…"));
  fireEvent.click(screen.getByTestId("button-cancel-sketch"));
  expect(ask()).toBeTruthy();
  await act(async () => finishUpload(true));
  await waitFor(() => expect(screen.queryByTestId("brief-sketch")).toBeNull());
  expect(document.body.textContent).toContain("Reference images · 1/6");
  fireEvent.click(screen.getByTestId("button-brief-sketch"));
  await screen.findByTestId("canvas-drawing");
  expect(use().disabled).toBe(true);
  expect(ask()).toBeNull();
}, 30_000);

it("keeps the drawing when New scene is asked for again, and does not undo a scene edit behind the question for Ctrl+Z", async () => {
  const undo = vi.fn(async () => {});
  await draw(<SceneHistoryControls history={{ canUndo: true, canRedo: true, undo, redo: undo }} />);
  const pen = screen.getByTestId("button-tool-pen");
  for (const key of ["g", "f"]) fireEvent.keyDown(pen, { key });
  act(() => openNewScene({ start: "blank" }));
  expect(await screen.findByText("Your sketch is still open")).toBeTruthy();
  expect(screen.getByTestId("button-tool-pen")).toBe(pen);
  expect(use().disabled).toBe(false);
  fireEvent.click(screen.getByTestId("button-cancel-sketch"));
  fireEvent.keyDown(within(ask()!).getByRole("button", { name: "Keep drawing" }), { key: "z", ctrlKey: true });
  answer("Discard sketch");
  // The sheet under the board covers the scene too.
  const sheet = await screen.findByRole("dialog", { name: "New scene" });
  fireEvent.keyDown(within(sheet).getByRole("button", { name: "Use sample text" }), { key: "z", ctrlKey: true });
  expect(undo).not.toHaveBeenCalled();
}, 30_000);

it("a sketch that finishes uploading after its sheet is gone does not let the next drawing go without asking", async () => {
  await draw();
  fireEvent.click(use());
  await waitFor(() => expect(use().textContent).toBe("Adding…"));
  // Another account signs in: its sheet is a new one.
  act(() => { queryClient.setQueryData(["/api/auth/user"], { id: "user-next", email: "next@example.test", subscriptionTier: "concept" }); });
  await waitFor(() => expect(screen.queryByTestId("brief-sketch")).toBeNull());
  act(() => openNewScene({ brief: "", sketch: true }));
  await stroke();
  await act(async () => finishUpload(true));
  fireEvent.click(screen.getByTestId("button-cancel-sketch"));
  expect(ask()).toBeTruthy();
}, 30_000);

it("a board that goes away without being closed by hand no longer counts as an open drawing", async () => {
  const onDrawn = vi.fn();
  const board = render(<QueryClientProvider client={queryClient}><TooltipProvider><DrawPage sketch={{ onDrawn, onCancel: () => {}, onUse: async () => {} }} /></TooltipProvider></QueryClientProvider>);
  await stroke();
  expect(onDrawn).toHaveBeenLastCalledWith(true);
  board.unmount();
  expect(onDrawn).toHaveBeenLastCalledWith(false);
}, 30_000);

it("offers Speak and Sketch in Commands opened from More, the way in at large text", async () => {
  large.on = true;
  history.replaceState(null, "", "/files");
  render(<App />);
  fireEvent.click(await screen.findByRole("button", { name: /^More: / }));
  fireEvent.click(await screen.findByTestId("menu-commands"));
  const commands = await screen.findByRole("dialog", { name: "Commands" });
  for (const label of ["Voice: speak a brief (New scene)", "Draw: sketch a reference (New scene)"])
    expect(within(commands).getByText(label).closest("[cmdk-item]")?.getAttribute("aria-disabled")).toBe("false");
}, 30_000);

it("says where speech goes before the first recording, once for each account", async () => {
  const start = vi.fn();
  vi.stubGlobal("SpeechRecognition", class { start = start; stop() {} });
  history.replaceState(null, "", "/voice");
  render(<App />);
  const voice = () => screen.findByTestId("button-brief-speak", {}, { timeout: 15_000 });
  const note = () => screen.queryByRole("alertdialog", { name: "Where your speech goes" });
  const press = (name: string) => fireEvent.click(within(note()!).getByRole("button", { name }));
  fireEvent.click(await voice());
  expect(note()!.textContent).toContain("may send what you say to the company that makes the browser. Scenographist keeps only the words.");
  await waitFor(() => expect(document.activeElement?.textContent).toBe("Start listening"));
  press("Cancel");
  await waitFor(() => expect(note()).toBeNull());
  expect(start).not.toHaveBeenCalled();
  // Cancelled, it is shown again.
  fireEvent.click(await voice());
  press("Start listening");
  await waitFor(() => expect(start).toHaveBeenCalledTimes(1));
  expect((await voice()).textContent).toBe("Stop");
  fireEvent.click(await voice());
  // Another account on the same page is told too.
  act(() => { queryClient.setQueryData(["/api/auth/user"], { id: "user-next", email: "next@example.test", subscriptionTier: "concept" }); });
  await waitFor(() => expect(screen.queryByTestId("button-brief-speak")).toBeNull());
  act(() => openNewScene({ brief: "", speak: true }));
  fireEvent.click(await voice());
  expect(note()).toBeTruthy();
  expect(start).toHaveBeenCalledTimes(1);
}, 30_000);

it("does not start listening when the sheet goes away as the note closes", async () => {
  const start = vi.fn();
  vi.stubGlobal("SpeechRecognition", class { start = start; stop() {} });
  queryClient.setQueryData(["/api/auth/user"], { id: "user-leaves", email: "leaves@example.test", subscriptionTier: "concept" });
  vi.mocked(fetch).mockImplementation(async (input) => Response.json(String(input).includes("/api/auth/user") ? { id: "user-leaves", email: "leaves@example.test", subscriptionTier: "concept" } : []));
  history.replaceState(null, "", "/voice");
  render(<App />);
  fireEvent.click(await screen.findByTestId("button-brief-speak", {}, { timeout: 15_000 }));
  const agree = screen.getByRole("button", { name: "Start listening" });
  act(() => { fireEvent.click(agree); openNewScene({ brief: "" }); });
  await act(async () => { await new Promise((done) => setTimeout(done, 50)); });
  expect(start).not.toHaveBeenCalled();
}, 30_000);

it.each([
  ["at the end", "A bare stage.", 13, "A bare stage. two chairs"],
  ["inside a sentence", "A bare stage. A wall.", 3, "A bare stage. two chairs A wall."],
  ["between two sentences", "A bare stage. A wall.", 13, "A bare stage. two chairs A wall."],
  ["at the start", "A bare stage.", 0, "two chairs A bare stage."],
  ["in a number", "A 2.4 m wall. A door.", 4, "A 2.4 m wall. two chairs A door."],
  ["on a line of its own", "Wall\nDoor", 2, "Wall two chairs\nDoor"],
  ["after a line that was ended", "Wall\n", 5, "Wall\ntwo chairs"],
])("puts what was heard after the sentence with the cursor: %s", (_, written, caret, text) => {
  const next = placeAfterSentence(written, " two chairs ", caret);
  expect(next.text).toBe(text);
  expect(next.text.slice(0, next.caret).endsWith("two chairs")).toBe(true);
});

const heard = () => screen.queryByLabelText<HTMLTextAreaElement>("What was heard. Change it before you add it");
const lost = () => screen.queryByRole("alertdialog", { name: "This would be lost" });
const brief = () => screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Brief" });
/** New scene after `words` were said and Stop was pressed. */
async function speak(words: string) {
  let recognizer: { onresult?: (e: unknown) => void } = {};
  vi.stubGlobal("SpeechRecognition", class { constructor() { recognizer = this as never; } start() {} stop() {} });
  history.replaceState(null, "", "/voice");
  render(<App />);
  const voice = await screen.findByTestId("button-brief-speak", {}, { timeout: 15_000 });
  fireEvent.click(voice);
  const agree = screen.queryByRole("button", { name: "Start listening" });
  if (agree) fireEvent.click(agree);
  await waitFor(() => expect(voice.textContent).toBe("Stop"));
  act(() => recognizer.onresult?.({ resultIndex: 0, results: [Object.assign([{ transcript: words }], { isFinal: true })] }));
  // Escape stops as the button does, and closes nothing.
  fireEvent.keyDown(voice, { key: "Escape" });
  expect(voice.textContent).toBe("Voice");
}

it("keeps what was heard out of the brief until Add, and asks before every way out drops it", async () => {
  await speak("two chairs");
  expect(heard()!.value).toBe("two chairs");
  expect(brief().value).toBe("");
  const sheet = screen.getByRole("dialog", { name: "New scene" });
  const stay = async () => { fireEvent.click(within(lost()!).getByRole("button", { name: "Stay here" })); await waitFor(() => expect(lost()).toBeNull()); };
  for (const [way, yes] of [["Start blank · free", "Start blank anyway"], ["Open the free sample", "Open the sample anyway"], ["Close", "Close anyway"]]) {
    await waitFor(() => expect(within(sheet).getByRole<HTMLButtonElement>("button", { name: way }).disabled).toBe(false));
    fireEvent.click(within(sheet).getByRole("button", { name: way }));
    expect(lost()!.textContent).toContain("two chairs");
    expect(within(lost()!).getByRole("button", { name: yes })).toBeTruthy();
    await stay();
  }
  act(() => openNewScene({ start: "blank" }));
  await stay();
  const reload = new Event("beforeunload", { cancelable: true });
  window.dispatchEvent(reload);
  expect(reload.defaultPrevented).toBe(true);
  expect(vi.mocked(fetch).mock.calls.some(([url]) => String(url).includes("/api/scenes/create"))).toBe(false);
  expect(heard()!.value).toBe("two chairs");
  fireEvent.click(screen.getByRole("button", { name: "Add to the brief" }));
  expect([brief().value, heard()]).toEqual(["two chairs", null]);
}, 30_000);

it("closing keeps a typed brief as this device's draft, and asks when another draft has that place", async () => {
  history.replaceState(null, "", "/voice");
  render(<App />);
  await screen.findByTestId("button-brief-speak", {}, { timeout: 15_000 });
  fireEvent.change(brief(), { target: { value: "A raked stage." } });
  fireEvent.click(within(screen.getByRole("dialog", { name: "New scene" })).getByRole("button", { name: "Close" }));
  await waitFor(() => expect(screen.queryByRole("dialog", { name: "New scene" })).toBeNull());
  expect(readKeptBrief("user-sketch")?.brief).toBe("A raked stage.");
  // Opened again it goes on with that draft; with other words, such as a project's message, it leaves the draft alone.
  act(() => openNewScene());
  await waitFor(() => expect(brief().value).toBe("A raked stage."));
  fireEvent.click(within(screen.getByRole("dialog", { name: "New scene" })).getByRole("button", { name: "Close" }));
  await waitFor(() => expect(screen.queryByRole("dialog", { name: "New scene" })).toBeNull());
  act(() => openNewScene({ brief: "A message." }));
  await screen.findByRole("dialog", { name: "New scene" });
  fireEvent.change(brief(), { target: { value: "Another stage." } });
  fireEvent.click(within(screen.getByRole("dialog", { name: "New scene" })).getByRole("button", { name: "Close" }));
  expect(lost()!.textContent).toContain("Another draft is kept on this device");
  expect(readKeptBrief("user-sketch")?.brief).toBe("A raked stage.");
}, 30_000);

it("edits a sketch in place, also with six pictures, and a failed upload keeps the old one and the changes", async () => {
  let made = 0;
  await draw();
  fireEvent.change(screen.getByLabelText("What it shows, in words"), { target: { value: "The way in" } });
  fireEvent.click(use());
  await waitFor(() => expect(use().textContent).toBe("Adding…"));
  await act(async () => finishUpload(true));
  await waitFor(() => expect(screen.queryByTestId("brief-sketch")).toBeNull());
  const first = screen.getByRole<HTMLImageElement>("img", { name: "The way in" }).src;
  // Five more, from files. They have no strokes here, so they can only be removed.
  const plain = vi.mocked(fetch).getMockImplementation()!;
  let key = () => `users/fixture/assets/file-${++made}.png`;
  vi.mocked(fetch).mockImplementation(async (input, init) => String(input) === "/api/assets" ? Response.json({ key: key() }) : plain(input, init));
  const files = Array.from({ length: 5 }, (_, i) => new File(["x"], `${i}.png`, { type: "image/png" }));
  await act(async () => { fireEvent.change(document.querySelector('[data-new-scene] input[type="file"]')!, { target: { files } }); });
  await waitFor(() => expect(document.body.textContent).toContain("Reference images · 6/6"));
  expect(screen.getAllByRole("button", { name: "Edit" })).toHaveLength(1);
  expect(screen.getAllByRole("button", { name: "Remove" })).toHaveLength(6);

  fireEvent.click(screen.getByRole("button", { name: "Edit" }));
  await screen.findByTestId("canvas-drawing");
  expect(use().disabled).toBe(true);
  // Opened and not changed, there is nothing to ask about.
  fireEvent.click(screen.getByTestId("button-cancel-sketch"));
  expect(screen.queryByRole("alertdialog")).toBeNull();
  await waitFor(() => expect(screen.queryByTestId("brief-sketch")).toBeNull());

  screen.getByRole("button", { name: "Edit" }).focus();
  fireEvent.click(screen.getByRole("button", { name: "Edit" }));
  await stroke();
  vi.mocked(fetch).mockImplementation(async (input, init) => String(input) === "/api/assets" ? Response.json({ error: "Storage is busy" }, { status: 503 }) : plain(input, init));
  fireEvent.click(use());
  await waitFor(() => expect(screen.getByTestId("brief-sketch").textContent).toContain("Storage is busy"));
  expect([use().textContent, use().disabled]).toEqual(["Save changes", false]);
  expect(document.querySelector<HTMLImageElement>('img[alt="The way in"]')!.src).toBe(first);
  fireEvent.click(screen.getByTestId("button-cancel-sketch"));
  expect(screen.getByRole("alertdialog", { name: "Discard these changes?" })).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Keep drawing" }));

  key = () => "users/fixture/assets/changed.png";
  vi.mocked(fetch).mockImplementation(async (input, init) => String(input) === "/api/assets" ? Response.json({ key: key() }) : plain(input, init));
  use().focus();
  fireEvent.click(use());
  await waitFor(() => expect(screen.queryByTestId("brief-sketch")).toBeNull());
  expect(document.body.textContent).toContain("Reference images · 6/6");
  expect(screen.getByRole<HTMLImageElement>("img", { name: "The way in" }).src).toContain("changed.png");
  await waitFor(() => expect(document.activeElement?.textContent).toBe("Edit"));
}, 30_000);

it("words with nothing drawn can go into the brief, and leaving with them asks", async () => {
  history.replaceState(null, "", "/draw");
  render(<App />);
  await screen.findByTestId("canvas-drawing", {}, { timeout: 15_000 });
  fireEvent.change(screen.getByLabelText("What it shows, in words"), { target: { value: "A door upstage." } });
  fireEvent.click(screen.getByTestId("button-cancel-sketch"));
  expect(ask()).toBeTruthy();
  answer("Keep drawing");
  expect(use().textContent).toBe("Add these words to the brief");
  fireEvent.click(use());
  await waitFor(() => expect(screen.queryByTestId("brief-sketch")).toBeNull());
  expect(brief().value).toBe("A door upstage.");
  expect(document.body.textContent).toContain("Reference images · 0/6");
}, 30_000);

it.each(["Start blank · free", "Open the free sample"])("takes nothing more once %s is sent, so its reply drops no words, stroke or picture", async (way) => {
  let recognizer: { onresult?: (e: unknown) => void } = {}, reply!: (r: Response) => void;
  const stop = vi.fn();
  vi.stubGlobal("SpeechRecognition", class { constructor() { recognizer = this as never; } start() {} stop = stop; });
  const plain = vi.mocked(fetch).getMockImplementation()!;
  vi.mocked(fetch).mockImplementation((input, init) => String(input).includes("/api/scenes/create") ? new Promise<Response>((done) => { reply = done; }) : plain(input, init));
  history.replaceState(null, "", "/voice");
  render(<App />);
  const voice = await screen.findByTestId<HTMLButtonElement>("button-brief-speak", {}, { timeout: 15_000 });
  fireEvent.click(voice);
  const agree = screen.queryByRole("button", { name: "Start listening" });
  if (agree) fireEvent.click(agree);
  await waitFor(() => expect(voice.textContent).toBe("Stop"));
  const start = screen.getByRole<HTMLButtonElement>("button", { name: way });
  await waitFor(() => expect(start.disabled).toBe(false));
  fireEvent.click(start);
  await waitFor(() => expect(reply).toBeTruthy());
  // The recording ended with the press, and what comes after it is not taken in and then dropped.
  expect(stop).toHaveBeenCalledTimes(1);
  act(() => recognizer.onresult?.({ resultIndex: 0, results: [Object.assign([{ transcript: "words that go" }], { isFinal: true })] }));
  expect([voice.textContent, heard()]).toEqual(["Voice", null]);
  for (const control of [brief(), voice, screen.getByTestId("button-brief-sketch"), screen.getByRole("button", { name: "Attach" })]) expect(control.matches(":disabled")).toBe(true);
  fireEvent.drop(screen.getByText(/^Reference images/).parentElement!, { dataTransfer: { files: [new File(["x"], "plan.png", { type: "image/png" })] } });
  await act(async () => {});
  expect(vi.mocked(fetch).mock.calls.some(([url]) => String(url) === "/api/assets")).toBe(false);
  // Refused, the form can be filled in again.
  await act(async () => reply(Response.json({ error: "Title is taken" }, { status: 422 })));
  await waitFor(() => expect(brief().matches(":disabled")).toBe(false));
}, 30_000);

it("closing keeps the kind of scene and the new project's name with the words, with Scenes behind the sheet", async () => {
  history.replaceState(null, "", "/voice");
  render(<App />);
  await screen.findByTestId("button-brief-speak", {}, { timeout: 15_000 });
  const composer = await screen.findByTestId<HTMLTextAreaElement>("input-brief");
  fireEvent.change(screen.getByLabelText("Kind of scene"), { target: { value: "film" } });
  fireEvent.change(await screen.findByLabelText("Name of the new project"), { target: { value: "Harbour gala" } });
  fireEvent.change(brief(), { target: { value: "A raked stage." } });
  fireEvent.click(within(screen.getByRole("dialog", { name: "New scene" })).getByRole("button", { name: "Close" }));
  await waitFor(() => expect(composer.value).toBe("A raked stage."));
  // Scenes writes the draft from here on, so this is what it holds after its own write.
  await waitFor(() => expect(readKeptBrief("user-sketch")?.open).toBe(false));
  expect(readKeptBrief("user-sketch")).toMatchObject({ brief: "A raked stage.", discipline: "film", projectId: "", newName: "Harbour gala" });
}, 30_000);
