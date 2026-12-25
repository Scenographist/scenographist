import { act, cleanup, render, renderHook, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider, useQuery } from "@tanstack/react-query";
import { afterEach, expect, it, vi } from "vitest";
import type { Scene } from "@shared/scene";
import { defaultTakeCamera } from "@shared/takes";
import { getQueryFn } from "@/lib/queryClient";
import { GuidedSaveState } from "./guided-studio";
import { savedClock, savedKey, useSavedAt, useSourceTake, useToday } from "./saved-time";

afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.useRealTimers(); });
const setup = () => {
  const client = new QueryClient({ defaultOptions: { queries: { queryFn: getQueryFn({ on401: "throw" }), retry: false } } });
  return { client, wrapper: ({ children }: { children: React.ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider> };
};
const scene = (revision: number, currentTakeId: string | null = null) => ({ id: "s", revision, bounds: { width: 10, depth: 10, height: 5 },
  settings: { takes: { currentTakeId, approvedTakeId: null, camera: defaultTakeCamera({ width: 10, depth: 10, height: 5 }) } } }) as unknown as Scene;

it("reads the last save once on opening, and takes a live edit's own time without asking", async () => {
  const { client, wrapper } = setup();
  const asked = vi.fn((url: string) => Promise.resolve(Response.json([{ revision: 7, time: "2026-12-24T14:02:00.000Z" }].filter(() => url.endsWith("since=6")))));
  vi.stubGlobal("fetch", asked);
  const { result, rerender } = renderHook(({ revision, settled }) => useSavedAt(scene(revision), settled), { wrapper, initialProps: { revision: 7, settled: true } });
  await waitFor(() => expect(result.current).toBe("2026-12-24T14:02:00.000Z"));
  expect(asked).toHaveBeenCalledTimes(1);
  // While it saves, and until the time of the new revision is known, no time is shown: not the old one.
  rerender({ revision: 8, settled: false });
  expect(result.current).toBeUndefined();
  act(() => { client.setQueryData(savedKey("s"), { revision: 8, time: "2026-12-24T14:05:00.000Z" }); });
  rerender({ revision: 8, settled: true });
  expect(result.current).toBe("2026-12-24T14:05:00.000Z");
  expect(asked).toHaveBeenCalledTimes(1);
});

it("asks nothing for a scene that was never edited, and survives a refused read", async () => {
  const { wrapper } = setup(), asked = vi.fn(() => Promise.resolve(new Response("no", { status: 500 })));
  vi.stubGlobal("fetch", asked);
  const first = renderHook(() => useSavedAt(scene(0), true), { wrapper });
  await new Promise((done) => setTimeout(done, 20));
  expect(asked).not.toHaveBeenCalled();
  first.unmount();
  const second = renderHook(() => useSavedAt(scene(3), true), { wrapper });
  await waitFor(() => expect(asked).toHaveBeenCalledTimes(1));
  expect(second.result.current).toBeUndefined();
});

it("asks nothing of its own while a panel on the page reads the same list", async () => {
  const { client, wrapper } = setup();
  const own = vi.fn(() => Promise.resolve(Response.json([])));
  vi.stubGlobal("fetch", own);
  const history = vi.fn(async () => { await new Promise((done) => setTimeout(done, 20)); return [{ revision: 4, time: "2026-12-24T10:00:00.000Z" }]; });
  const takes = vi.fn(async () => ({ takes: [{ id: "t3", number: 3 }] }));
  const { result } = renderHook(() => {
    useQuery({ queryKey: ["/api/scenes/s/ops?since=0"], queryFn: history });
    useQuery({ queryKey: ["/api/scenes/s/takes"], queryFn: takes });
    return [useSavedAt(scene(4), true), useSourceTake(scene(4, "t3"))];
  }, { wrapper });
  await waitFor(() => expect(result.current).toEqual(["2026-12-24T10:00:00.000Z", 3]));
  expect(own).not.toHaveBeenCalled();
  expect(history).toHaveBeenCalledTimes(1);expect(takes).toHaveBeenCalledTimes(1);
  expect(client.isFetching()).toBe(0);
});

it("names the take the scene came from, reads the list once for each take, and not on a job event", async () => {
  const { client, wrapper } = setup();
  const asked = vi.fn(() => Promise.resolve(Response.json({ takes: [{ id: "t3", number: 3 }, { id: "t4", number: 4 }] })));
  vi.stubGlobal("fetch", asked);
  const { result, rerender } = renderHook(({ id }) => useSourceTake(scene(1, id)), { wrapper, initialProps: { id: null as string | null } });
  expect(asked).not.toHaveBeenCalled();
  rerender({ id: "t3" });
  await waitFor(() => expect(result.current).toBe(3));
  // As use-scene does when a generation job reports.
  await act(() => client.invalidateQueries({ predicate: (q) => typeof q.queryKey[0] === "string" && q.queryKey[0].startsWith("/api/scenes/s/") }));
  expect(asked).toHaveBeenCalledTimes(1);
  rerender({ id: "t4" });
  // Not the old number while the new one is read.
  expect(result.current).toBeUndefined();
  await waitFor(() => expect(result.current).toBe(4));
  rerender({ id: "gone" });
  await waitFor(() => expect(asked).toHaveBeenCalledTimes(3));
  expect(result.current).toBeUndefined();
});

it("draws the day again after midnight, also in a tab that slept", () => {
  vi.useFakeTimers({ now: new Date(2026, 11, 24, 23, 59, 0) });
  const { result } = renderHook(() => useToday());
  expect(result.current).toBe(new Date(2026, 11, 24).toDateString());
  act(() => { vi.advanceTimersByTime(62_000); });
  expect(result.current).toBe(new Date(2026, 11, 25).toDateString());
  vi.setSystemTime(new Date(2026, 11, 28, 9));
  act(() => { document.dispatchEvent(new Event("visibilitychange")); });
  expect(result.current).toBe(new Date(2026, 11, 28).toDateString());
});

it("asks for no take where it is only said when known, and says it once the page has the list", async () => {
  const { client, wrapper } = setup();
  const asked = vi.fn(() => Promise.resolve(Response.json({ takes: [] })));
  vi.stubGlobal("fetch", asked);
  const { result } = renderHook(() => useSourceTake(scene(1, "t3"), false), { wrapper });
  expect(result.current).toBeUndefined();
  act(() => { client.setQueryData(["/api/scenes/s/takes"], { takes: [{ id: "t3", number: 3 }] }); });
  await waitFor(() => expect(result.current).toBe(3));
  expect(asked).not.toHaveBeenCalled();
});

it("writes the clock, with the day when it was not today", () => {
  const now = new Date(2026, 11, 25, 9, 0), at = new Date(2026, 11, 25, 8, 5);
  const clock = at.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" });
  expect(savedClock(at.toISOString(), now)).toBe(clock);
  expect(savedClock(new Date(2026, 11, 24, 8, 5).toISOString(), now)).toBe(`${new Date(2026, 11, 24).toLocaleDateString(undefined, { day: "numeric", month: "short" })}, ${clock}`);
  expect(savedClock(new Date(2025, 11, 24, 8, 5).toISOString(), now)).toContain(new Date(2025, 11, 24).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" }));
  expect(savedClock("nonsense", now)).toBe("");
});

it("says the time only when everything is saved", () => {
  const time = new Date().toISOString(), clock = savedClock(time), props = { connection: "live", savedAt: time, take: 3 };
  const state = () => screen.getByTestId("guided-save-state").textContent;
  const { rerender } = render(<GuidedSaveState {...props} pending={false} />);
  expect(state()).toBe(`✓All changes saved ${clock} · from take 3`);
  rerender(<GuidedSaveState {...props} pending={false} compact />);
  expect(state()).toBe(`✓Saved ${clock}`);
  expect(screen.getByTitle(`All changes saved ${clock} · from take 3`)).toBeTruthy();
  const old = new Date(Date.now() - 3 * 86_400_000).toISOString();
  rerender(<GuidedSaveState {...props} savedAt={old} pending={false} compact />);
  expect(state()).toBe(`✓Saved ${savedClock(old).split(", ").slice(0, -1).join(", ")}`);
  // Only what changed here is announced: not somebody else's time, nor the take.
  rerender(<GuidedSaveState {...props} pending={false} />);
  expect(screen.getByRole("status").textContent).toBe("All changes saved");
  rerender(<GuidedSaveState {...props} pending={false} inline />);
  expect(screen.getByRole("status").textContent).toBe("Saved All changes saved");
  for (const wrong of [{ pending: true }, { pending: false, refused: "No" }, { pending: false, unsaved: "offline" }, { pending: false, connection: "reconnecting" }]) {
    rerender(<GuidedSaveState {...props} {...wrong} />);
    expect(state()).not.toContain(clock);
  }
});
