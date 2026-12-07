import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { SceneObject } from "@shared/scene";
import { SplitParts, type SplitEstimate, type SplitJob } from "./split-parts";

const object = { id: "chair", name: "Chair", kind: "platform", asset: "users/u/models/a.glb" } as SceneObject;
const estimate = (over: Partial<SplitEstimate> = {}): SplitEstimate => ({
  provider: "tripo",
  unavailable: null,
  price: { credits: 3, usd: 0.06, minutes: 2 },
  unit: "credits",
  hasModel: true,
  granularities: ["simple", "balanced", "detailed"],
  notice: "Parts are found by a segmentation model.",
  ...over,
});

function mount(est: SplitEstimate, jobs: SplitJob[][]) {
  const calls: { url: string; body: unknown }[] = [];
  let round = 0;
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const url = String(input);
    if (init?.method === "POST") {
      calls.push({ url, body: JSON.parse(String(init.body)) });
      round++;
      return Response.json({}, { status: 202 });
    }
    if (url.endsWith("/estimate")) return Response.json(est);
    return Response.json({ jobs: jobs[Math.min(round, jobs.length - 1)] });
  });
  render(
    <QueryClientProvider client={new QueryClient()}>
      <SplitParts sceneId="s1" object={object} disabled={false} />
    </QueryClientProvider>,
  );
  return calls;
}
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("Split into parts", () => {
  it("shows the cost before the run and sends the chosen detail", async () => {
    const calls = mount(estimate(), [[], [{ id: "j1", status: "running", progress: 10, error: null }]]);
    expect(await screen.findByText("Estimate · 3 credits")).toBeTruthy();
    fireEvent.change(screen.getByLabelText("Split detail"), { target: { value: "detailed" } });
    fireEvent.click(screen.getByRole("button", { name: "Split into parts" }));
    await waitFor(() => expect(screen.getByTestId("split-running").textContent).toContain("10%"));
    expect(calls[0]).toEqual({ url: "/api/scenes/s1/objects/chair/split", body: { granularity: "detailed" } });
    fireEvent.click(screen.getByRole("button", { name: "Cancel split" }));
    await waitFor(() => expect(calls[1].url).toBe("/api/scenes/s1/objects/chair/split/j1/cancel"));
  });

  it("disables the run and says why when no price or no model exists", async () => {
    mount(estimate({ price: null, unavailable: "Split into parts has no price recorded yet, so it cannot run" }), [[]]);
    expect(await screen.findByText(/no price recorded/)).toBeTruthy();
    expect(screen.getByText("Estimate unavailable · no price configured")).toBeTruthy();
    expect((screen.getByRole("button", { name: "Split into parts" }) as HTMLButtonElement).disabled).toBe(true);
    cleanup();
    mount(estimate({ hasModel: false }), [[]]);
    expect(await screen.findByText(/Dress this object/)).toBeTruthy();
  });

  it("offers Retry after a provider failure but not after a cancel", async () => {
    const calls = mount(estimate(), [[{ id: "j1", status: "failed", progress: 0, error: "Tripo task failed" }]]);
    expect((await screen.findByTestId("split-failed")).textContent).toContain("Tripo task failed");
    fireEvent.click(screen.getByRole("button", { name: "Retry split" }));
    await waitFor(() => expect(calls[0].url).toBe("/api/jobs/j1/retry"));
    cleanup();
    mount(estimate(), [[{ id: "j2", status: "failed", progress: 0, error: "Cancelled" }]]);
    await screen.findByTestId("split-failed");
    expect(screen.queryByRole("button", { name: "Retry split" })).toBeNull();
  });
});
