import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, expect, it, vi } from "vitest";
import { getQueryFn } from "@/lib/queryClient";
import { NewSceneSheet, errorText, failedBreakdownId, openNewScene } from "./new-scene-sheet";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});
const price = {
  state: "known",
  credits: 1,
  usd: 0.02,
  unit: "credits",
  minutes: 1,
  model: "@cf/meta/llama-3.1-8b-instruct",
  readsImages: false,
  imagesNote: null,
};
const failed = {
  id: "breakdown-1",
  projectId: "p1",
  sceneId: null,
  brief: "INT. OPERA HOUSE. A circular stage under a ring truss.",
  discipline: "stage",
  fixedDimensions: null,
  referenceKeys: [],
  header: { period: "", mood: "", palette: [], performerCount: 0 },
  rows: [],
  status: "failed",
  modelId: "@cf/meta/llama-3.1-8b-instruct",
  durationMs: 10,
  error: "Breakdown model is unavailable; retry the brief",
  quotedCredits: 1,
  createdAt: "",
  updatedAt: "",
};

it("reads the failed breakdown id and the message from an API error", () => {
  const message = `503: ${JSON.stringify({ error: "Model down", details: { breakdownId: "breakdown-9" } })}`;
  expect(failedBreakdownId(message)).toBe("breakdown-9");
  expect(errorText(message)).toBe("Model down");
  expect(failedBreakdownId("500: oops")).toBeNull();
  expect(errorText("plain")).toBe("plain");
});

it("shows the price before the call, then a failed state that retries the stored brief", async () => {
  const calls: string[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      calls.push(`${init?.method ?? "GET"} ${url}`);
      if (url.startsWith("/api/breakdowns/price")) return Response.json(price);
      if (url === "/api/projects") return Response.json([{ id: "p1", title: "Opera" }]);
      if (url === "/api/breakdowns" && init?.method === "POST")
        return new Response(JSON.stringify({ error: failed.error, details: { breakdownId: failed.id } }), { status: 503 });
      if (url === `/api/breakdowns/${failed.id}/retry`)
        return Response.json({ ...failed, status: "working", error: null });
      if (url === `/api/breakdowns/${failed.id}`) return Response.json(failed);
      return new Response("not found", { status: 404 });
    }),
  );
  const client = new QueryClient({
    defaultOptions: { queries: { queryFn: getQueryFn({ on401: "throw" }), retry: false } },
  });
  render(
    <QueryClientProvider client={client}>
      <NewSceneSheet />
    </QueryClientProvider>,
  );
  act(() => openNewScene({ projectId: "p1", brief: failed.brief }));
  const line = await screen.findByTestId("breakdown-price");
  expect(line.textContent).toContain("1 credits");
  expect(line.textContent).toContain("$0.02");
  expect(calls.some((c) => c.startsWith("POST /api/breakdowns"))).toBe(false);
  fireEvent.click(screen.getByRole("button", { name: "Start breakdown" }));
  expect(await screen.findByTestId("breakdown-failed")).toBeTruthy();
  expect(screen.getByRole("alert").textContent).toBe(failed.error);
  fireEvent.click(screen.getByTestId("button-retry-breakdown"));
  await waitFor(() => expect(calls).toContain(`POST /api/breakdowns/${failed.id}/retry`));
  expect(await screen.findByText(/extracting scene elements/)).toBeTruthy();
});
