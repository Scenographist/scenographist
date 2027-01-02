import { QueryClient } from "@tanstack/react-query";
import { afterEach, expect, it, vi } from "vitest";
import { setProjectStatus } from "./item-dialogs";

vi.mock("@/lib/queryClient", async (original) => ({ ...(await original<object>()), apiRequest: async () => new Response("{}") }));

afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

it("stops looking for the lost focus when the page has closed", async () => {
  vi.useFakeTimers();
  await setProjectStatus(new QueryClient(), { kind: "project", id: "p1", title: "Gallery" }, "completed");
  expect(vi.getTimerCount()).toBeGreaterThan(0);
  vi.stubGlobal("document", undefined);
  expect(() => vi.advanceTimersByTime(2000)).not.toThrow();
});
