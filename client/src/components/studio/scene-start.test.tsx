import { act, cleanup, fireEvent, render, renderHook, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useState } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { getQueryFn } from "@/lib/queryClient";
import type { Scene } from "@shared/scene";
import { useScene } from "@/hooks/use-scene";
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

/** Studio's own read of the scene, and the brief beside it. */
const Opened = () => { useScene("s1"); return <SceneBrief sceneId="s1" />; };
const show = async (briefed: boolean, answer: () => Response = () => Response.json({ error: "Not found" }, { status: 404 })) => {
  vi.stubGlobal("WebSocket", class { close() {} });
  const asked: string[] = [];
  vi.stubGlobal("fetch", vi.fn(async (url: string) => {
    asked.push(url);
    if (url.endsWith("/brief")) return answer();
    return Response.json({ ...scene("s1"), revision: 1 }, briefed ? { headers: { "X-Scene-Has-Brief": "1" } } : {});
  }));
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity, queryFn: getQueryFn({ on401: "throw" }) } } });
  render(<QueryClientProvider client={client}><Opened /></QueryClientProvider>);
  await waitFor(() => expect(client.getQueryData(["/api/scenes", "s1"])).toBeTruthy());
  // As the command rail and job news do: refresh everything this scene has read.
  await act(() => client.invalidateQueries());
  return { client, briefs: () => asked.filter((url) => url.endsWith("/brief")).length, others: () => asked.filter((url) => url !== "/api/scenes/s1" && !url.endsWith("/brief")) };
};

it("shows nothing for a scene without a brief, and never asks for one", async () => {
  const { briefs, others } = await show(false);
  expect(screen.queryByTestId("button-scene-brief")).toBeNull();
  expect([briefs(), others()]).toEqual([0, []]);
});

it("offers the brief the scene's own answer names, and reads it once, when opened", async () => {
  const { client, briefs, others } = await show(true, () => Response.json({ brief: "A synthetic hall." }));
  const button = await screen.findByRole("button", { name: "Brief" });
  expect([briefs(), others()]).toEqual([0, []]);
  // The scene in the cache is the document itself, with no word of the brief.
  expect(JSON.stringify(client.getQueryData(["/api/scenes", "s1"]))).not.toMatch(/brief/i);
  for (let opened = 0; opened < 2; opened++) {
    fireEvent.click(button);
    const text = within(await screen.findByRole("dialog", { name: "Scene brief" })).getByTestId("scene-brief-text");
    await waitFor(() => expect(text.textContent).toBe("A synthetic hall."));
    // The region was there while the text was read, so focus is on it to scroll it.
    if (!opened) expect(document.activeElement).toBe(text);
    fireEvent.keyDown(text, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  }
  expect(briefs()).toBe(1);
});

it("says when the brief could not be read, and Retry shows it", async () => {
  let up = false;
  await show(true, () => up ? Response.json({ brief: "A synthetic hall.\nTwo towers." }) : Response.json({ error: "down" }, { status: 503 }));
  fireEvent.click(await screen.findByRole("button", { name: "Brief" }));
  const sheet = await screen.findByRole("dialog", { name: "Scene brief" });
  expect((await within(sheet).findByRole("alert")).textContent).toContain("could not be read");
  up = true;
  fireEvent.click(within(sheet).getByRole("button", { name: "Retry" }));
  await waitFor(() => expect(within(sheet).getByTestId("scene-brief-text").textContent).toBe("A synthetic hall.\nTwo towers."));
});
