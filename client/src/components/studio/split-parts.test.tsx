import { afterEach, describe, expect, it, vi } from "vitest";
import {
  cleanup,
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { SceneObject } from "@shared/scene";
import { SplitParts, type SplitEstimate, type SplitJob } from "./split-parts";

const object = {
  id: "chair",
  name: "Chair",
  kind: "platform",
  asset: "users/u/models/a.glb",
} as SceneObject;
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
    const calls = mount(estimate(), [
      [],
      [{ id: "j1", status: "running", progress: 10, error: null }],
    ]);
    expect(await screen.findByText("Estimate · 3 credits")).toBeTruthy();
    fireEvent.change(screen.getByLabelText("Split detail"), {
      target: { value: "detailed" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Split into parts" }));
    await waitFor(() =>
      expect(screen.getByTestId("split-running").textContent).toContain("10%"),
    );
    expect(calls[0]).toEqual({
      url: "/api/scenes/s1/objects/chair/split",
      body: { granularity: "detailed", prices: [{ credits: 3, provider: "tripo" }], operationId: expect.stringMatching(/^[A-Za-z0-9_-]{16,100}$/) },
    });
    fireEvent.click(screen.getByRole("button", { name: "Cancel split" }));
    await waitFor(() =>
      expect(calls[1]).toEqual({ url: "/api/scenes/s1/objects/chair/split/j1/cancel", body: {} }),
    );
  });

  it("disables the run and says why when no price or no model exists", async () => {
    mount(
      estimate({
        price: null,
        unavailable:
          "Split into parts has no price recorded yet, so it cannot run",
      }),
      [[]],
    );
    expect(await screen.findByText(/no price recorded/)).toBeTruthy();
    expect(
      screen.getByText("Estimate unavailable · no price configured"),
    ).toBeTruthy();
    expect(
      (
        screen.getByRole("button", {
          name: "Split into parts",
        }) as HTMLButtonElement
      ).disabled,
    ).toBe(true);
    cleanup();
    mount(estimate({ hasModel: false }), [[]]);
    expect(await screen.findByText(/Dress this object/)).toBeTruthy();
  });

  it("offers Retry after a provider failure but not after a cancel", async () => {
    const calls = mount(estimate(), [
      [{ id: "j1", status: "failed", progress: 0, error: "Tripo task failed" }],
    ]);
    expect((await screen.findByTestId("split-failed")).textContent).toContain(
      "Tripo task failed",
    );
    fireEvent.click(screen.getByRole("button", { name: "Retry split" }));
    await waitFor(() => expect(calls[0]).toEqual({ url: "/api/jobs/j1/retry", body: { prices: [{ credits: 3, provider: "tripo" }], operationId: expect.any(String) } }));
    cleanup();
    mount(estimate(), [
      [{ id: "j2", status: "failed", progress: 0, error: "Cancelled" }],
    ]);
    await screen.findByTestId("split-failed");
    expect(screen.queryByRole("button", { name: "Retry split" })).toBeNull();
  });
});

it("shows failed configuration and retries without hiding the workflow", async () => {
  let failed = true;
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input) =>
    String(input).endsWith("/estimate")
      ? failed
        ? Response.json({ error: "Quote service unavailable" }, { status: 503 })
        : Response.json(estimate())
      : Response.json({ jobs: [] }),
  );
  render(
    <QueryClientProvider client={new QueryClient()}>
      <SplitParts sceneId="s1" object={object} disabled={false} />
    </QueryClientProvider>,
  );
  expect(await screen.findByRole("alert")).toHaveProperty(
    "textContent",
    "Quote service unavailable",
  );
  failed = false;
  fireEvent.click(
    screen.getByRole("button", { name: "Retry split configuration" }),
  );
  expect(await screen.findByText("Estimate · 3 credits")).toBeTruthy();
});
it("retains detail and recovers from a rejected network request", async () => {
  let fail = true;
  const bodies: unknown[] = [];
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    if (init?.method === "POST") {
      bodies.push(JSON.parse(String(init.body)));
      if (fail) throw new Error("Connection interrupted");
      return Response.json({}, { status: 202 });
    }
    return Response.json(
      String(input).endsWith("/estimate") ? estimate() : { jobs: [] },
    );
  });
  render(
    <QueryClientProvider client={new QueryClient()}>
      <SplitParts sceneId="s1" object={object} disabled={false} />
    </QueryClientProvider>,
  );
  await screen.findByText("Estimate · 3 credits");
  fireEvent.change(screen.getByLabelText("Split detail"), {
    target: { value: "detailed" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Split into parts" }));
  expect((await screen.findByRole("alert")).textContent).toBe(
    "Connection interrupted",
  );
  expect(
    (screen.getByLabelText("Split detail") as HTMLSelectElement).value,
  ).toBe("detailed");
  fail = false;
  fireEvent.click(screen.getByRole("button", { name: "Split into parts" }));
  await waitFor(() => expect(bodies).toHaveLength(2));
  const sent = { granularity: "detailed", prices: [{ credits: 3, provider: "tripo" }], operationId: expect.any(String) };
  expect(bodies).toEqual([
    sent,
    sent,
  ]);
  // Nobody knows whether the first one arrived, so it is the same press.
  const [first, second] = bodies as { operationId: string }[];
  expect(second.operationId).toBe(first.operationId);
});
it("ignores an old object estimate after selection changes", async () => {
  let resolve!: (response: Response) => void;
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
    const url = String(input);
    if (url.includes("/chair/split/estimate"))
      return new Promise<Response>((r) => {
        resolve = r;
      });
    return Response.json(url.endsWith("/estimate") ? estimate() : { jobs: [] });
  });
  const client = new QueryClient(),
    ui = (target: SceneObject) => (
      <QueryClientProvider client={client}>
        <SplitParts sceneId="s1" object={target} disabled={false} />
      </QueryClientProvider>
    );
  const mounted = render(ui(object));
  await waitFor(() => expect(resolve).toBeTypeOf("function"));
  mounted.rerender(ui({ ...object, id: "table" }));
  await screen.findByText("Estimate · 3 credits");
  resolve(
    Response.json(estimate({ price: { credits: 99, usd: 1.98, minutes: 2 } })),
  );
  await waitFor(() =>
    expect(screen.queryByText("Estimate · 99 credits")).toBeNull(),
  );
});

it("ignores a superseded poll failure after newer progress arrives", async () => {
  let poll!: () => void;
  const replies: ((response: Response) => void)[] = [];
  let initial = true;
  vi.spyOn(globalThis, "setInterval").mockImplementation((callback: any) => {
    poll = callback;
    return 0 as any;
  });
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
    if (String(input).endsWith("/estimate")) return Response.json(estimate());
    if (initial) {
      initial = false;
      return Response.json({ jobs: [{ id: "j1", status: "running", progress: 10, error: null }] });
    }
    return new Promise<Response>((resolve) => replies.push(resolve));
  });
  render(<QueryClientProvider client={new QueryClient()}><SplitParts sceneId="s1" object={object} disabled={false} /></QueryClientProvider>);
  await screen.findByTestId("split-running");
  act(() => { poll(); poll(); });
  expect(replies).toHaveLength(2);
  await act(async () => replies[1](Response.json({ jobs: [{ id: "j1", status: "running", progress: 80, error: null }] })));
  expect(screen.getByTestId("split-running").textContent).toContain("80%");
  await act(async () => replies[0](Response.json({ error: "Old connection failed" }, { status: 503 })));
  expect(screen.queryByRole("alert")).toBeNull();
});

it("clears a recovered polling error without hiding an independent mutation failure", async () => {
  let poll!: () => void, failed = false;
  vi.spyOn(globalThis, "setInterval").mockImplementation((callback: any) => {
    poll = callback;
    return 0 as any;
  });
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    if (init?.method === "POST") return Response.json({ error: "Cancel was rejected" }, { status: 503 });
    if (String(input).endsWith("/estimate")) return Response.json(estimate());
    return failed ? Response.json({ error: "Connection interrupted" }, { status: 503 })
      : Response.json({ jobs: [{ id: "j1", status: "running", progress: 10, error: null }] });
  });
  render(<QueryClientProvider client={new QueryClient()}><SplitParts sceneId="s1" object={object} disabled={false} /></QueryClientProvider>);
  await screen.findByTestId("split-running");
  failed = true;
  await act(async () => poll());
  expect(screen.getByRole("alert").textContent).toBe("Connection interrupted");
  failed = false;
  await act(async () => poll());
  expect(screen.queryByRole("alert")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Cancel split" }));
  expect((await screen.findByRole("alert")).textContent).toBe("Cancel was rejected");
  await act(async () => poll());
  expect(screen.getByRole("alert").textContent).toBe("Cancel was rejected");
});

describe("Split recovery", () => {
  it("lists what still works after a failed split, with Open materials and Go to Dress mode", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) =>
      String(input).endsWith("/estimate")
        ? Response.json(estimate())
        : Response.json({ jobs: [{ id: "j1", status: "failed", progress: 30, error: "Segmentation failed" }] }),
    );
    const onOpenMaterials = vi.fn(), onDressMode = vi.fn();
    render(
      <QueryClientProvider client={new QueryClient()}>
        <SplitParts sceneId="s1" object={object} disabled={false} onOpenMaterials={onOpenMaterials} onDressMode={onDressMode} />
      </QueryClientProvider>,
    );
    const list = await screen.findByTestId("split-still-works");
    expect(list.textContent).toContain("A whole-object material from the palette");
    expect(list.textContent).toContain("Hide, scale and lock the object in the scene");
    expect(list.textContent).toContain("New whole-object candidates in Dress mode");
    fireEvent.click(screen.getByRole("button", { name: "Open materials" }));
    fireEvent.click(screen.getByRole("button", { name: "Go to Dress mode" }));
    expect(onOpenMaterials).toHaveBeenCalled();
    expect(onDressMode).toHaveBeenCalled();
  });

  it("shows the list when the split is blocked, and hides it while running or after success", async () => {
    let jobs: SplitJob[] = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) =>
      String(input).endsWith("/estimate")
        ? Response.json(estimate({ hasModel: false }))
        : Response.json({ jobs }),
    );
    const { unmount } = render(
      <QueryClientProvider client={new QueryClient()}>
        <SplitParts sceneId="s1" object={object} disabled={false} onDressMode={vi.fn()} />
      </QueryClientProvider>,
    );
    expect(await screen.findByTestId("split-still-works")).toBeTruthy();
    unmount();
    for (const status of ["running", "succeeded"] as const) {
      jobs = [{ id: "j1", status, progress: 50, error: null }];
      vi.spyOn(globalThis, "fetch").mockImplementation(async (input) =>
        String(input).endsWith("/estimate") ? Response.json(estimate()) : Response.json({ jobs }),
      );
      const view = render(
        <QueryClientProvider client={new QueryClient()}>
          <SplitParts sceneId="s1" object={object} disabled={false} onDressMode={vi.fn()} />
        </QueryClientProvider>,
      );
      await screen.findByTestId(status === "running" ? "split-running" : "split-done");
      expect(screen.queryByTestId("split-still-works")).toBeNull();
      view.unmount();
    }
  });
});

it("says why a finished split is not in the scene, never that the parts were updated", async () => {
  const reason = "This was made, but it could not be put in the scene.";
  mount(estimate(), [[{ id: "held", status: "succeeded", progress: 100, error: reason }]]);
  expect((await screen.findByRole("alert")).textContent).toBe(reason);
  expect(screen.queryByTestId("split-done")).toBeNull();
  expect(screen.getByTestId("split-still-works")).toBeTruthy();
  expect((screen.getByRole("button", { name: "Split into parts" }) as HTMLButtonElement).disabled).toBe(false);
});

it.each(["cancelled", "blocked", "interrupted"] as const)("#159: a %s split says so, with the reason, and can be started again", async (status) => {
  mount(estimate(), [[{ id: "stopped", status, progress: 0, error: null, reason: "Stopped by the owner" }]]);
  expect((await screen.findByTestId("split-stopped")).textContent).toBe(`Split ${status}: Stopped by the owner`);
  expect(screen.queryByRole("button", { name: "Retry split" })).toBeNull();
  expect(screen.getByRole("button", { name: "Split into parts" })).toBeTruthy();
});

it("shows the new price and why when the price changed, and sends nothing more by itself", async () => {
  let credits = 3, posts = 0;
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    if (init?.method === "POST") {
      posts++;
      credits = 8;
      return Response.json({ error: "The price changed. Check it and confirm again.", details: { reason: "price_changed", credits } }, { status: 409 });
    }
    return String(input).endsWith("/estimate")
      ? Response.json(estimate({ price: { credits, usd: 0.06, minutes: 2 } }))
      : Response.json({ jobs: [] });
  });
  render(
    <QueryClientProvider client={new QueryClient()}>
      <SplitParts sceneId="s1" object={object} disabled={false} />
    </QueryClientProvider>,
  );
  await screen.findByText("Estimate · 3 credits");
  fireEvent.click(screen.getByRole("button", { name: "Split into parts" }));
  expect((await screen.findByRole("alert")).textContent).toContain("The price changed");
  expect(screen.getByText("Estimate · 8 credits")).toBeTruthy();
  expect(posts).toBe(1);
});
