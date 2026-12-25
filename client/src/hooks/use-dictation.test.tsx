// @vitest-environment jsdom
import { act, renderHook } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { DICTATION_PROBLEMS, useDictation } from "./use-dictation";

class Fake {
  static last: Fake;
  onresult: ((e: unknown) => void) | null = null; onerror: ((e: { error: string }) => void) | null = null; onend: (() => void) | null = null;
  continuous = false; interimResults = false; started = 0; stopped = 0;
  constructor() { Fake.last = this; }
  start() { this.started++; }
  stop() { this.stopped++; }
  say(parts: [string, boolean][]) { this.onresult?.({ resultIndex: 0, results: parts.map(([transcript, isFinal]) => Object.assign([{ transcript }], { isFinal })) }); }
}
afterEach(() => { delete (window as { SpeechRecognition?: unknown }).SpeechRecognition; });

it("writes what is said, final parts kept and the part still being said replaced", () => {
  (window as { SpeechRecognition?: unknown }).SpeechRecognition = Fake;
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
  expect(said).toHaveBeenCalledTimes(calls);
});

it("says why speech is refused and hands back to typing", () => {
  const back = vi.fn();
  const none = renderHook(() => useDictation(() => {}, back));
  act(() => none.result.current.toggle());
  expect(none.result.current.problem).toBe(DICTATION_PROBLEMS.unsupported);
  expect(back).toHaveBeenCalledTimes(1);
  (window as { SpeechRecognition?: unknown }).SpeechRecognition = Fake;
  const { result } = renderHook(() => useDictation(() => {}, back));
  act(() => result.current.toggle());
  act(() => Fake.last.onerror?.({ error: "not-allowed" }));
  expect(result.current.problem).toBe(DICTATION_PROBLEMS.refused);
  expect(result.current.recording).toBe(false);
  act(() => result.current.toggle());
  act(() => Fake.last.onerror?.({ error: "no-speech" }));
  expect(result.current.problem).toBeNull();
});
