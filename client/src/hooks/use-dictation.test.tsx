// @vitest-environment jsdom
import { act, renderHook } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { DICTATION_PROBLEMS, useDictation } from "./use-dictation";

/** Like a browser's recognizer: it cannot be started again until it has said `end`. */
class Fake {
  static last: Fake;
  static refuseStart = false;
  onresult: ((e: unknown) => void) | null = null; onerror: ((e: { error: string }) => void) | null = null; onend: (() => void) | null = null;
  continuous = false; interimResults = false; started = 0; stopped = 0; active = false;
  constructor() { Fake.last = this; }
  start() { if (this.active || Fake.refuseStart) throw new Error("recognition has already started"); this.active = true; this.started++; }
  stop() { this.stopped++; }
  end() { this.active = false; this.onend?.(); }
  say(parts: [string, boolean][]) { this.onresult?.({ resultIndex: 0, results: parts.map(([transcript, isFinal]) => Object.assign([{ transcript }], { isFinal })) }); }
}
const install = (recognizer: unknown = Fake) => { (window as { SpeechRecognition?: unknown }).SpeechRecognition = recognizer; };
afterEach(() => {
  delete (window as { SpeechRecognition?: unknown }).SpeechRecognition;
  delete (document as { featurePolicy?: unknown }).featurePolicy;
  Fake.refuseStart = false;
});

it("writes what is said, final parts kept and the part still being said replaced", () => {
  install();
  const said = vi.fn();
  const { result } = renderHook(() => useDictation(said));
  act(() => result.current.toggle());
  expect(result.current.recording).toBe(true);
  act(() => Fake.last.say([["a raked stage", true], ["with a st", false]]));
  expect(said).toHaveBeenLastCalledWith("a raked stage with a st");
  act(() => result.current.toggle());
  expect(result.current.recording).toBe(false);
  expect(result.current.stopped).toBe(true);
  // A late event after Stop changes nothing.
  const calls = said.mock.calls.length;
  act(() => Fake.last.say([["and more", true]]));
  act(() => Fake.last.end());
  expect(said).toHaveBeenCalledTimes(calls);
});

it("says why speech is refused and hands back to typing", () => {
  const back = vi.fn();
  const none = renderHook(() => useDictation(() => {}, back));
  act(() => none.result.current.toggle());
  expect(none.result.current.problem).toBe(DICTATION_PROBLEMS.unsupported);
  expect(back).toHaveBeenCalledTimes(1);
  install();
  const { result } = renderHook(() => useDictation(() => {}, back));
  act(() => result.current.toggle());
  act(() => Fake.last.onerror?.({ error: "not-allowed" }));
  expect(result.current.problem).toBe(DICTATION_PROBLEMS.refused);
  expect(result.current.recording).toBe(false);
  expect(back).toHaveBeenCalledTimes(2);
});

it.each([
  ["audio-capture", DICTATION_PROBLEMS.none],
  ["network", DICTATION_PROBLEMS.stopped],
  ["service-not-allowed", DICTATION_PROBLEMS.refused],
])("names the fault %s, and nothing that arrives after it writes or moves the focus again", (error, message) => {
  install();
  const said = vi.fn(), back = vi.fn();
  const { result } = renderHook(() => useDictation(said, back));
  act(() => result.current.toggle());
  act(() => Fake.last.say([["first words", true]]));
  act(() => Fake.last.onerror?.({ error }));
  expect([result.current.problem, result.current.recording]).toEqual([message, false]);
  const calls = said.mock.calls.length;
  // The recognizer still ends, and may report more: the text typed since stays as it is.
  act(() => { Fake.last.say([["late", true]]); Fake.last.onerror?.({ error: "network" }); Fake.last.end(); });
  expect(said).toHaveBeenCalledTimes(calls);
  expect(back).toHaveBeenCalledTimes(1);
  expect(result.current.problem).toBe(message);
});

it("says so when it cannot start, or when the browser will not make a recognizer", () => {
  install();
  Fake.refuseStart = true;
  const back = vi.fn();
  const { result } = renderHook(() => useDictation(() => {}, back));
  act(() => result.current.toggle());
  expect([result.current.problem, result.current.recording]).toEqual([DICTATION_PROBLEMS.start, false]);
  expect(back).toHaveBeenCalledTimes(1);
  install(class { constructor() { throw new Error("not here"); } });
  const none = renderHook(() => useDictation(() => {}));
  act(() => none.result.current.toggle());
  expect(none.result.current.problem).toBe(DICTATION_PROBLEMS.unsupported);
});

it("does not start, and says the site turns speech off, where a site rule refuses the microphone", () => {
  install();
  (document as { featurePolicy?: unknown }).featurePolicy = { allowsFeature: (name: string) => name !== "microphone" };
  const { result } = renderHook(() => useDictation(() => {}));
  act(() => result.current.toggle());
  expect(result.current.problem).toBe(DICTATION_PROBLEMS.off);
  expect([Fake.last.started, result.current.recording]).toEqual([0, false]);
});

it("keeps one recording: a second press stops it, and leaving stops it", () => {
  install();
  const { result, unmount } = renderHook(() => useDictation(() => {}));
  act(() => { result.current.toggle(); });
  act(() => { result.current.toggle(); });
  expect([Fake.last.started, Fake.last.stopped, result.current.recording]).toEqual([1, 1, false]);
  act(() => Fake.last.end());
  act(() => result.current.toggle());
  expect(Fake.last.started).toBe(2);
  unmount();
  expect(Fake.last.stopped).toBe(2);
});

it("silence leaves Stop showing until the recognizer ends, then keeps what was heard", () => {
  install();
  const said = vi.fn();
  const { result } = renderHook(() => useDictation(said));
  act(() => result.current.toggle());
  act(() => Fake.last.say([["two chairs", true]]));
  act(() => Fake.last.onerror?.({ error: "no-speech" }));
  expect([result.current.recording, result.current.problem]).toEqual([true, null]);
  act(() => Fake.last.end());
  expect([result.current.recording, result.current.stopped]).toEqual([false, true]);
  expect(said).toHaveBeenLastCalledWith("two chairs");
});

it("Speak pressed again before the last recording has ended starts when it has, with no fault shown", () => {
  install();
  const said = vi.fn(), back = vi.fn();
  const { result } = renderHook(() => useDictation(said, back));
  act(() => result.current.toggle());
  act(() => Fake.last.say([["one", true]]));
  act(() => result.current.toggle());
  // The recognizer has not said `end` yet, so it refuses a start.
  act(() => result.current.toggle());
  expect([result.current.recording, result.current.problem, Fake.last.started]).toEqual([true, null, 1]);
  act(() => Fake.last.end());
  expect([result.current.recording, Fake.last.started]).toEqual([true, 2]);
  act(() => Fake.last.say([["two", true]]));
  expect(said).toHaveBeenLastCalledWith("two ");
  expect(back).not.toHaveBeenCalled();
  // Stop, Speak and Stop again while it waits for that `end` simply leaves it stopped.
  act(() => result.current.toggle());
  act(() => result.current.toggle());
  act(() => result.current.toggle());
  expect([result.current.recording, result.current.stopped]).toEqual([false, true]);
  act(() => Fake.last.end());
  expect([result.current.recording, Fake.last.started]).toEqual([false, 2]);
});

it("keeps the words that were still being settled when the browser ends by itself", () => {
  install();
  const said = vi.fn();
  const { result } = renderHook(() => useDictation(said));
  act(() => result.current.toggle());
  act(() => Fake.last.say([["two chairs", true], ["and a lamp", false]]));
  act(() => Fake.last.end());
  expect(said).toHaveBeenLastCalledWith("two chairs and a lamp");
});
