import { act, cleanup, fireEvent, render, renderHook, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useState } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { getQueryFn } from "@/lib/queryClient";
import type { Scene } from "@shared/scene";
import { SceneBrief } from "./scene-brief";
import { useBlankOpensInPlan } from "./blank-view";
import type { GuidedView } from "./guided-studio";

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });
const scene = (id: string, objects = 0) => ({ id, settings: {}, objects: Array.from({ length: objects }, () => ({})) }) as unknown as Scene;
const opening = (first?: Scene) => renderHook(({ current }) => {
  const [view, setView] = useState<GuidedView>("perspective");
  useBlankOpensInPlan(current, view, setView);
  return { view, setView };
}, { initialProps: { current: first } as { current?: Scene } });

it("opens a blank scene in Plan once, and keeps that when objects arrive", () => {
  const { result, rerender } = opening();
  expect(result.current.view).toBe("perspective");
  rerender({ current: scene("a") });
  expect(result.current.view).toBe("plan");
  rerender({ current: scene("a", 1) });
  expect(result.current.view).toBe("plan");
  // The next scene has something in it: Plan was not the person's choice.
  rerender({ current: scene("b", 2) });
  expect(result.current.view).toBe("perspective");
});

it("never undoes the person's own view", () => {
  const { result, rerender } = opening(scene("a"));
  expect(result.current.view).toBe("plan");
  act(() => result.current.setView("perspective"));
  rerender({ current: scene("a") });
  expect(result.current.view).toBe("perspective");
  act(() => result.current.setView("plan"));
  rerender({ current: scene("a") });
  rerender({ current: scene("b", 2) });
  expect(result.current.view).toBe("plan");
});

const show = (answer: () => Response) => {
  vi.stubGlobal("fetch", vi.fn(async () => answer()));
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, queryFn: getQueryFn({ on401: "throw" }) } } });
  render(<QueryClientProvider client={client}><SceneBrief sceneId="s1" /></QueryClientProvider>);
};

it("shows nothing for a scene without a brief, or a server that has none to give", async () => {
  for (const answer of [() => Response.json({ brief: null }), () => Response.json({ error: "Not found" }, { status: 404 })]) {
    show(answer);
    await waitFor(() => expect(fetch).toHaveBeenCalled());
    await new Promise((r) => setTimeout(r, 20));
    expect(screen.queryByTestId("button-scene-brief")).toBeNull();
    cleanup();
  }
});

it("says when the brief could not be read, and Retry shows it", async () => {
  let up = false;
  show(() => up ? Response.json({ brief: "A synthetic hall.\nTwo towers." }) : Response.json({ error: "down" }, { status: 503 }));
  fireEvent.click(await screen.findByRole("button", { name: "Brief" }));
  const sheet = await screen.findByRole("dialog", { name: "Scene brief" });
  expect(within(sheet).getByRole("alert").textContent).toContain("could not be read");
  up = true;
  fireEvent.click(within(sheet).getByRole("button", { name: "Retry" }));
  expect((await within(sheet).findByTestId("scene-brief-text")).textContent).toBe("A synthetic hall.\nTwo towers.");
});
