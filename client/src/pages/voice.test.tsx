import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClientProvider } from "@tanstack/react-query";
import { afterEach, expect, it, vi } from "vitest";
import { queryClient } from "@/lib/queryClient";
import VoicePage from "./voice";

// #155: refusing the microphone must leave a usable typed path.
class RefusedRecognition {
  continuous = false;
  interimResults = false;
  onerror: ((e: { error: string }) => void) | null = null;
  onend: (() => void) | null = null;
  onresult: unknown = null;
  start() {
    queueMicrotask(() => {
      this.onerror?.({ error: "not-allowed" });
      this.onend?.();
    });
  }
  stop() {}
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  delete (window as unknown as Record<string, unknown>).webkitSpeechRecognition;
});

const renderVoice = () => render(<QueryClientProvider client={queryClient}><VoicePage /></QueryClientProvider>);

it("explains a refused microphone, focuses the brief, and sends what is typed with Enter", async () => {
  (window as unknown as Record<string, unknown>).webkitSpeechRecognition = RefusedRecognition;
  const fetch = vi.fn(async () => Response.json({ id: "p1", title: "A raked stage" }, { status: 201 }));
  vi.stubGlobal("fetch", fetch);
  renderVoice();
  const mic = screen.getByRole("button", { name: "Start voice input" });
  await act(async () => fireEvent.click(mic));
  expect((await screen.findByTestId("voice-mic-problem")).textContent).toMatch(/Microphone access was refused\. Type your brief/);
  const brief = screen.getByRole("textbox", { name: "Scene brief" });
  expect(document.activeElement).toBe(brief);
  // Not left recording: the control's name is its next action (#358), no toggle state.
  expect(mic.getAttribute("aria-label")).toBe("Start voice input");
  expect(mic.hasAttribute("aria-pressed")).toBe(false);
  fireEvent.change(brief, { target: { value: "A raked stage with a central stair" } });
  // Shift+Enter is a new line, not a send.
  fireEvent.keyDown(brief, { key: "Enter", shiftKey: true });
  expect(fetch).not.toHaveBeenCalled();
  fireEvent.keyDown(brief, { key: "Enter" });
  await waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
  const [url, init] = fetch.mock.calls[0] as unknown as [string, RequestInit];
  expect([url, init.method, JSON.parse(String(init.body)).title]).toEqual(["/api/projects", "POST", "A raked stage with a central stair"]);
});

it("offers typing, not an alert, when the browser has no speech input", async () => {
  const alert = vi.fn();
  vi.stubGlobal("alert", alert);
  renderVoice();
  fireEvent.click(screen.getByRole("button", { name: "Start voice input" }));
  expect(screen.getByTestId("voice-mic-problem").textContent).toMatch(/isn't available in this browser\. Type your brief/);
  expect(alert).not.toHaveBeenCalled();
  expect(document.activeElement).toBe(screen.getByRole("textbox", { name: "Scene brief" }));
  expect(screen.getByRole("button", { name: "Send" }).hasAttribute("disabled")).toBe(true);
});

it("ignores late speech callbacks after offering the typed fallback", async () => {
  let recognition: RefusedRecognition;
  class DeferredRecognition extends RefusedRecognition {
    constructor() { super(); recognition = this; }
    start() { this.onerror?.({ error: "not-allowed" }); }
  }
  (window as unknown as Record<string, unknown>).webkitSpeechRecognition = DeferredRecognition;
  renderVoice();
  fireEvent.click(screen.getByRole("button", { name: "Start voice input" }));
  const brief = screen.getByRole("textbox", { name: "Scene brief" }) as HTMLTextAreaElement;
  fireEvent.change(brief, { target: { value: "A typed scene after refusal" } });
  act(() => recognition!.onend?.());
  expect(brief.value).toBe("A typed scene after refusal");
  act(() => (recognition!.onresult as (e: unknown) => void)({
    resultIndex: 0, results: [Object.assign([{ transcript: "Stale speech" }], { isFinal: true })],
  }));
  expect(brief.value).toBe("A typed scene after refusal");
});

it("sends a person to the plans, where one can be bought, instead of a dead Upgrade", () => {
  renderVoice();
  fireEvent.click(screen.getByTestId("button-tier-selector"));
  expect(screen.getByRole("link", { name: "See plans" }).getAttribute("href")).toBe("/settings");
});
