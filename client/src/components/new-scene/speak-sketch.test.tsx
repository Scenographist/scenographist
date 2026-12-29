// Speak and Sketch in New scene (#155), over the whole app with synthetic answers. The canvas is a stand-in: jsdom has none.
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { openNewScene } from "./new-scene-sheet";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { queryClient } from "@/lib/queryClient";
import App from "@/App";
import DrawPage from "@/pages/draw";
import { TooltipProvider } from "@/components/ui/tooltip";
import { QueryClientProvider } from "@tanstack/react-query";
import { SceneHistoryControls } from "@/components/studio/scene-history-controls";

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
    return Response.json([]);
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
