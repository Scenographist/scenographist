import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, expect, it, vi } from "vitest";
import type { Scene } from "@shared/scene";
import { AskShown } from "./ask-voice";
import { CommandRail } from "./command-rail";

const toasts = vi.hoisted(() => [] as { title?: unknown }[]);
vi.mock("@/hooks/use-toast", () => ({ toast: (t: { title?: unknown }) => void toasts.push(t), useToast: () => ({ toasts: [] }) }));

const scene: Scene = { id: "scene", projectId: "project", title: "Quay", discipline: "stage", revision: 3, settings: {}, bounds: { width: 24, depth: 18, height: 12 }, objects: [] };
/** A browser's recognizer, driven by hand. */
class Fake {
  static last: Fake;
  static starts = 0;
  onresult?: (e: unknown) => void; onerror?: (e: { error: string }) => void; onend?: () => void;
  constructor() { Fake.last = this; }
  start() { Fake.starts++; }
  stop() { queueMicrotask(() => this.onend?.()); }
}
const say = (...parts: [string, boolean][]) => act(() => Fake.last.onresult!({ resultIndex: 0, results: parts.map(([transcript, isFinal]) => Object.assign([{ transcript }], { isFinal })) }));
let account = 0;
function setup(speech = true) {
  if (speech) vi.stubGlobal("SpeechRecognition", Fake);
  Fake.starts = 0;
  const sent: string[] = [], client = new QueryClient();
  // Another account each time: the note is shown once for each.
  client.setQueryData(["/api/auth/user"], { id: `user-${++account}` });
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
    if (init?.method === "POST") sent.push(JSON.parse(String(init.body)).instruction);
    return Response.json(init?.method === "POST" ? { revision: 3, rows: [], discarded: 0, message: "Which one?" } : null);
  }));
  const at = (shown: boolean) => <QueryClientProvider client={client}><AskShown.Provider value={shown}><CommandRail scene={scene} variant="bar" onGhosts={() => {}} onApplied={() => {}} /></AskShown.Provider></QueryClientProvider>;
  const view = render(at(true));
  const field = screen.getByLabelText("Command") as HTMLInputElement, status = () => screen.getByTestId("ask-status").textContent;
  const press = (name: string) => act(async () => { fireEvent.click(screen.getByRole("button", { name })); });
  const start = async () => { await press("Voice"); await press("Start listening"); await waitFor(() => expect(Fake.starts).toBeGreaterThan(0)); };
  return { ...view, sent, field, status, press, start, show: (shown: boolean) => view.rerender(at(shown)) };
}
afterEach(() => { cleanup(); vi.unstubAllGlobals(); toasts.length = 0; });

it("says where speech goes before the first listening, once, and puts what is heard in the field without sending it", async () => {
  const { sent, field, status, press } = setup();
  fireEvent.change(field, { target: { value: "Move the bench" } });
  await press("Voice");
  const note = screen.getByRole("alertdialog", { name: "Where your speech goes" });
  expect(note.textContent).toContain("Your browser turns speech into text and may send what you say to the company that makes the browser. Scenographist keeps only the words.");
  expect(Fake.starts).toBe(0);
  await act(async () => { fireEvent.click(within(note).getByRole("button", { name: "Start listening" })); });
  await waitFor(() => expect(Fake.starts).toBe(1));
  expect(status()).toBe("Listening… your words go into the field. Typing or Stop ends it.");
  say(["one metre", true], ["to the l", false]);
  expect(field.value).toBe("Move the bench one metre to the l");
  await press("Stop listening");
  expect(status()).toBe("Stopped. Read your words in the field, then press Ask.");
  expect(sent).toEqual([]);
  // The second time there is no note.
  await press("Voice");
  expect([Fake.starts, screen.queryByRole("alertdialog")]).toEqual([2, null]);
  say(["and turn it", true]);
  expect(field.value.trim()).toBe("Move the bench one metre to the l and turn it");
  // Sent by the person, and nothing heard after that goes into the next request.
  await press("Ask");
  expect(sent).toEqual(["Move the bench one metre to the l and turn it"]);
  say(["too late", true]);
  expect(field.value.trim()).toBe("Move the bench one metre to the l and turn it");
});

it("keeps the words that were not settled when the browser ends by itself, and says when there were none", async () => {
  const { field, status, press, start } = setup();
  await start();
  say(["lower the truss", false]);
  act(() => Fake.last.onend!());
  expect([field.value, status()]).toEqual(["lower the truss", "Stopped. Read your words in the field, then press Ask."]);
  await press("Voice");
  await press("Stop listening");
  expect(status()).toBe("Stopped. Nothing was heard.");
});

it("never writes over what is typed meanwhile", async () => {
  const { field, status, start } = setup();
  await start();
  say(["lower the truss", false]);
  fireEvent.change(field, { target: { value: "raise the truss" } });
  say(["lower the truss by two", true]);
  expect([field.value, status()]).toEqual(["raise the truss", "Voice stopped, because the text was changed."]);
  fireEvent.change(field, { target: { value: "raise the truss 1 m" } });
  expect(status()).toBe("");
});

it.each([["not-allowed", /^Microphone access was refused\. Type your request instead/], ["network", /^Speech input stopped\. Type your request, or try/]])("stops with a sentence and goes back to typing on %s", async (error, words) => {
  const { field, status, start } = setup();
  await start();
  act(() => Fake.last.onerror!({ error }));
  expect(status()).toMatch(words);
  expect(document.activeElement).toBe(field);
  expect(screen.getByRole("button", { name: "Voice" })).toBeTruthy();
});

it("says at once that a browser has no speech, without the note", async () => {
  const { status, press } = setup(false);
  await press("Voice");
  expect([status(), screen.queryByRole("alertdialog")]).toEqual(["Speech input isn't available in this browser. Type your request instead.", null]);
});

it("stops when Ask is closed, when it goes away, with Escape and without a connection", async () => {
  const { field, status, start, show, press, unmount } = setup();
  await start();
  say(["two benches", true]);
  show(false);
  expect(toasts).toHaveLength(1);
  show(true);
  expect([field.value.trim(), status()]).toEqual(["two benches", "Voice stopped when Ask was closed. Read your words in the field, then press Ask."]);
  await press("Voice");
  fireEvent.keyDown(field, { key: "Escape" });
  expect(status()).toBe("Stopped.");
  await press("Voice");
  say(["and a lamp", true]);
  act(() => { vi.spyOn(navigator, "onLine", "get").mockReturnValue(false); window.dispatchEvent(new Event("offline")); });
  expect(status()).toContain("Voice stopped: there is no connection. Read your words");
  await press("Voice");
  expect(status()).toContain("Voice needs a connection. Type your request instead.");
  act(() => { vi.restoreAllMocks(); window.dispatchEvent(new Event("online")); });
  await press("Voice");
  // Another tab, or a locked phone.
  act(() => { vi.spyOn(document, "hidden", "get").mockReturnValue(true); document.dispatchEvent(new Event("visibilitychange")); });
  expect(status()).toBe("Voice stopped, because this page was out of sight.");
  vi.restoreAllMocks();
  await press("Voice");
  expect(screen.getByRole("button", { name: "Stop listening" })).toBeTruthy();
  unmount();
  expect(toasts).toHaveLength(2);
});
