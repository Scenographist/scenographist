import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, expect, it, vi } from "vitest";
import type { ReactNode } from "react";
import type { Scene, SceneObject } from "@shared/scene";
import type { GenerationJob } from "@shared/dress";
import { getQueryFn } from "@/lib/queryClient";
import { DressAllSheet, DressControls, objectDressState } from "./dress";

const object = (id: string, extra: Partial<SceneObject> = {}): SceneObject => ({
  id, parentId: null, name: id, group: "set", role: "", kind: "box", params: {},
  position: { x: 0, y: 0.5, z: 0 }, size: { width: 2, height: 1, depth: 1 },
  rotation: { x: 0, y: 0, z: 0 }, status: "blockout", provenance: "exact",
  asset: null, material: null, notes: null, visible: true, locked: false, ...extra,
});
const scene: Scene = {
  id: "scene", projectId: "p", title: "Bar", discipline: "stage", revision: 2,
  bounds: { width: 10, depth: 10, height: 5 }, settings: {},
  objects: [object("Bar counter", { role: "bar counter" }), object("Stool")],
};
const job = (id: string, objectId: string, extra: Partial<GenerationJob> = {}): GenerationJob => ({
  id, kind: "object", mode: null, status: "succeeded", projectId: "p", sceneId: "scene", objectId,
  quality: "draft", provider: "meshy", costCredits: null, supersededBy: null, candidateIndex: 0,
  batchId: null, progress: 100, prompt: null, thumbnailUrl: null, url: null, outputKeys: [],
  assetKey: null, triangleCount: null, bbox: null, error: null, createdAt: "", ...extra,
} as GenerationJob);
const wrap = (ui: ReactNode) =>
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false, queryFn: getQueryFn({ on401: "throw" }) } } })}
    >
      {ui}
    </QueryClientProvider>,
  );
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

type Route = (url: string, init?: RequestInit) => Response | Promise<Response> | undefined;
function serve(route: Route) {
  const calls: { url: string; method: string; body: unknown }[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string, init?: RequestInit) => {
      const url = String(input);
      calls.push({ url, method: init?.method ?? "GET", body: init?.body ? JSON.parse(String(init.body)) : null });
      const answer = (await route(url, init)) ?? estimate(url, init);
      if (answer) return answer;
      if (url === "/api/dress/options")
        return Response.json({ qualityProvider: { draft: "meshy", final: "meshy" }, unit: "credits", usdPerCredit: 0.01, providers: [] });
      if (url.endsWith("/dress/jobs")) return Response.json({ jobs: [], creditsSpent: 0 });
      return Response.json([]);
    }),
  );
  return calls;
}
const estimate = (url: string, init?: RequestInit) => {
  if (!url.endsWith("/estimate")) return undefined;
  const { objects } = JSON.parse(String(init!.body)) as { objects: { objectId: string; quality: string }[] };
  return Response.json({
    unit: "credits",
    objects: objects.map((o, i) => ({ ...o, provider: "meshy", credits: 5 + i, minutes: 2 })),
    totalCredits: objects.reduce((s, _o, i) => s + 5 + i, 0),
    totalMinutes: objects.length * 2,
  });
};

it("derives each object's Dress state from real jobs, newest first", () => {
  const o = object("Stool");
  expect(objectDressState(o, [])).toEqual({ kind: "blockout" });
  expect(objectDressState(o, [job("a", "Stool", { status: "running", progress: 30 })])).toEqual({ kind: "generating", progress: 30 });
  expect(objectDressState(o, [job("b", "Stool", { status: "failed", error: "Timed out" }), job("a", "Stool")])).toMatchObject({ kind: "failed", error: "Timed out" });
  expect(objectDressState(o, [job("b", "Stool", { status: "failed", supersededBy: "c" })])).toEqual({ kind: "blockout" });
  expect(objectDressState(o, [job("a", "Stool", { assetKey: "users/u/a.glb" })])).toEqual({ kind: "candidates" });
  expect(objectDressState({ ...o, status: "draft", asset: "users/u/a.glb" }, [job("a", "Stool", { assetKey: "users/u/a.glb" })])).toEqual({ kind: "draft" });
});

it("Dress all ready shows per-object and total credits and minutes before Start", async () => {
  serve(estimate);
  wrap(<DressAllSheet scene={scene} open onOpenChange={vi.fn()} />);
  expect(await screen.findByText("11 credits")).toBeTruthy();
  expect(screen.getByLabelText("Total minutes").textContent).toBe("~4 min");
  const start = screen.getByRole("button", { name: "Start · 11 credits" }) as HTMLButtonElement;
  expect(start.disabled).toBe(false);
  fireEvent.click(screen.getByLabelText("Dress Stool"));
  expect(await screen.findByRole("button", { name: "Start · 5 credits" })).toBeTruthy();
});

it("Dress all keeps Start disabled with 'price unavailable' when the estimate fails", async () => {
  serve((url) => (url.endsWith("/estimate") ? new Response(JSON.stringify({ error: "No verified quote" }), { status: 503 }) : undefined));
  wrap(<DressAllSheet scene={scene} open onOpenChange={vi.fn()} />);
  const start = (await screen.findByRole("button", { name: "Start · price unavailable" })) as HTMLButtonElement;
  expect(start.disabled).toBe(true);
  expect(screen.getAllByText("Price unavailable").length).toBeGreaterThanOrEqual(3);
  expect(screen.getByText(/the estimate could not be loaded, so nothing can start/)).toBeTruthy();
  expect(screen.queryByText(/\d+ credits/)).toBeNull();
});

it("Dress all says 'price unavailable' when a checked object has no estimate row", async () => {
  serve((url) =>
    url.endsWith("/estimate")
      ? Response.json({ unit: "credits", objects: [{ objectId: "Stool", quality: "draft", provider: "meshy", credits: 5, minutes: 2 }], totalCredits: 5, totalMinutes: 2 })
      : undefined,
  );
  wrap(<DressAllSheet scene={scene} open onOpenChange={vi.fn()} />);
  const start = (await screen.findByRole("button", { name: "Start · price unavailable" })) as HTMLButtonElement;
  expect(start.disabled).toBe(true);
  expect(screen.getByText(/no verified price for every checked object/)).toBeTruthy();
});

it("Dress all working shows running, done and failed rows, and Retry posts the job retry", async () => {
  let started = false;
  const calls = serve((url, init) => {
    const priced = estimate(url, init);
    if (priced) return priced;
    if (url.endsWith("/dress-all")) {
      started = true;
      return Response.json({ jobs: [job("j1", "Bar counter", { status: "running" }), job("j2", "Stool", { status: "running" })] });
    }
    if (url.endsWith("/dress/jobs"))
      return Response.json({
        jobs: started
          ? [
              job("j1", "Bar counter", { status: "running", progress: 45 }),
              job("j2", "Stool", { status: "failed", error: "Provider timed out after 600 s" }),
              job("j0", "Stool", { status: "succeeded" }),
            ]
          : [],
        creditsSpent: 0,
      });
    if (url.endsWith("/retry")) return Response.json(job("j3", "Stool", { status: "queued", progress: 0 }));
    return undefined;
  });
  wrap(<DressAllSheet scene={scene} open onOpenChange={vi.fn()} />);
  fireEvent.click(await screen.findByRole("button", { name: "Start · 11 credits" }));
  expect(await screen.findByText("running 45%")).toBeTruthy();
  expect(screen.getByText("Provider timed out after 600 s")).toBeTruthy();
  const post = calls.find((c) => c.url.endsWith("/dress-all"))!;
  expect(post.body).toEqual({ objects: [{ objectId: "Bar counter", quality: "draft" }, { objectId: "Stool", quality: "draft" }], confirm: { credits: 11, operationId: expect.stringMatching(/^[A-Za-z0-9_-]{16,100}$/) } });
  fireEvent.click(await screen.findByRole("button", { name: "Retry · 5 credits" }));
  await waitFor(() => expect(calls.find((c) => c.method === "POST" && c.url === "/api/jobs/j2/retry")?.body).toEqual({ confirm: { credits: 5, operationId: expect.any(String) } }));
});

it("Dress all shows 'done' for a finished batch job", async () => {
  let started = false;
  serve((url, init) => {
    const priced = estimate(url, init);
    if (priced) return priced;
    if (url.endsWith("/dress-all")) {
      started = true;
      return Response.json({ jobs: [job("j1", "Bar counter", { status: "running" })] });
    }
    if (url.endsWith("/dress/jobs"))
      return Response.json({ jobs: started ? [job("j1", "Bar counter")] : [], creditsSpent: 5 });
    return undefined;
  });
  wrap(<DressAllSheet scene={scene} open onOpenChange={vi.fn()} />);
  fireEvent.click(await screen.findByRole("button", { name: "Start · 11 credits" }));
  expect(await screen.findByText("done")).toBeTruthy();
});

it("shows a failed generation above the prompt with Retry and Edit prompt", async () => {
  let release!: () => void;
  const calls = serve((url) => {
    if (url.endsWith("/candidates"))
      return Response.json([
        job("f1", "Bar counter", { status: "failed", error: "Provider refused the prompt: the description names a trademarked design and was rejected by the safety filter" }),
        job("ok", "Bar counter", { assetKey: "users/u/a.glb" }),
      ]);
    if (url.endsWith("/retry"))
      return new Promise<Response>((done) => {
        release = () => done(Response.json(job("f2", "Bar counter", { status: "queued" })));
      });
    return undefined;
  });
  wrap(<DressControls scene={scene} object={scene.objects[0]} />);
  const alert = await screen.findByRole("alert");
  expect(within(alert).getByText("Generation failed")).toBeTruthy();
  expect(alert.textContent).toContain("rejected by the safety filter");
  expect(alert.textContent).toContain("The grey primitive is unchanged and still exact.");
  fireEvent.click(within(alert).getByRole("button", { name: "Edit prompt" }));
  expect(document.activeElement).toBe(screen.getByLabelText("Object prompt"));
  fireEvent.click(await within(alert).findByRole("button", { name: "Retry · 5 credits" }));
  expect(await within(alert).findByRole("button", { name: "Retrying…" })).toHaveProperty("disabled", true);
  expect(calls.some((c) => c.method === "POST" && c.url === "/api/jobs/f1/retry")).toBe(true);
  release();
  // The failed tile in the candidates strip stays.
  expect(within(screen.getByRole("region", { name: "Candidates" })).getByText("failed")).toBeTruthy();
});

it("shows no failure notice when the newest candidate succeeded", async () => {
  serve((url) =>
    url.endsWith("/candidates")
      ? Response.json([job("ok", "Bar counter", { assetKey: "users/u/a.glb" }), job("f1", "Bar counter", { status: "failed", error: "old" })])
      : undefined,
  );
  wrap(<DressControls scene={scene} object={scene.objects[0]} />);
  await screen.findByText("Choose");
  expect(screen.queryByText("Generation failed")).toBeNull();
});

it("keeps Retry of a failed generation disabled with 'price unavailable' without a quote", async () => {
  const calls = serve((url) =>
    url.endsWith("/candidates")
      ? Response.json([job("f1", "Bar counter", { status: "failed", error: "Provider timed out" })])
      : url.endsWith("/estimate")
        ? new Response(JSON.stringify({ error: "No verified quote" }), { status: 503 })
        : undefined,
  );
  wrap(<DressControls scene={scene} object={scene.objects[0]} />);
  const alert = await screen.findByRole("alert");
  const retry = (await within(alert).findByRole("button", { name: "Retry · price unavailable" })) as HTMLButtonElement;
  expect(retry.disabled).toBe(true);
  const tile = within(screen.getByRole("region", { name: "Candidates" })).getByRole("button", { name: "Retry · price unavailable" }) as HTMLButtonElement;
  expect(tile.disabled).toBe(true);
  fireEvent.click(retry);
  expect(calls.some((c) => c.url.endsWith("/retry"))).toBe(false);
});

it("still prices a Retry when another job in the list has no price", async () => {
  serve((url, init) => {
    if (url.endsWith("/candidates"))
      return Response.json([job("f1", "Bar counter", { status: "failed", error: "Timed out" }), job("f2", "Bar counter", { status: "failed", error: "Timed out", provider: "gone" })]);
    if (!url.endsWith("/estimate")) return undefined;
    const { objects } = JSON.parse(String(init?.body)) as { objects: { objectId: string; quality: string; provider?: string }[] };
    return objects.some((o) => o.provider === "gone") ? Response.json({ error: "No verified quote" }, { status: 400 })
      : Response.json({ objects: objects.map((o) => ({ ...o, credits: 7, minutes: 1 })), totalCredits: 7, totalMinutes: 1, unit: "credits", usdPerCredit: 0.02 });
  });
  wrap(<DressControls scene={scene} object={scene.objects[0]} />);
  const alert = await screen.findByRole("alert");
  expect((await within(alert).findByRole<HTMLButtonElement>("button", { name: "Retry · 7 credits" })).disabled).toBe(false);
  const tiles = within(screen.getByRole("region", { name: "Candidates" }));
  expect((await tiles.findByRole<HTMLButtonElement>("button", { name: "Retry · price unavailable" })).disabled).toBe(true);
});

it("prices Regenerate before it can run and disables it with 'price unavailable'", async () => {
  serve((url) =>
    url.endsWith("/candidates") ? Response.json([job("ok", "Bar counter", { assetKey: "users/u/a.glb" })]) : undefined,
  );
  wrap(<DressControls scene={scene} object={scene.objects[0]} />);
  expect(((await screen.findByRole("button", { name: "Regenerate · 5 credits" })) as HTMLButtonElement).disabled).toBe(false);
  cleanup();
  serve((url) =>
    url.endsWith("/candidates")
      ? Response.json([job("ok", "Bar counter", { assetKey: "users/u/a.glb" })])
      : url.endsWith("/estimate")
        ? new Response(JSON.stringify({ error: "No verified quote" }), { status: 503 })
        : undefined,
  );
  wrap(<DressControls scene={scene} object={scene.objects[0]} />);
  const regenerate = (await screen.findByRole("button", { name: "Regenerate · price unavailable" })) as HTMLButtonElement;
  expect(regenerate.disabled).toBe(true);
});

it("Choose sends the scene revision being compared, and shows a refusal without marking the result chosen (#547)", async () => {
  const done = job("a", "Bar counter", { assetKey: "users/u/a.glb" });
  const calls = serve((url) => {
    if (url.endsWith("/choose")) return Response.json({ error: "The scene changed since you compared these results." }, { status: 409 });
    if (url.endsWith("/candidates")) return Response.json([done]);
    return undefined;
  });
  wrap(<DressControls scene={scene} object={scene.objects[0]} />);
  const choose = await screen.findByRole("button", { name: "Choose" });
  fireEvent.click(choose);
  expect((await screen.findByRole("alert")).textContent).toContain("The scene changed since you compared these results.");
  expect(calls.find((c) => c.url.endsWith("/choose"))!.body).toEqual({ baseRevision: 2 });
  expect(choose.closest("figure")!.className).not.toContain("border-primary");
});

type Paid = { confirm: { credits: number; operationId: string } };

it("sends the price on the button, and repeats the id only while the outcome is unknown (#1196)", async () => {
  const answers = [
    () => { throw new TypeError("Failed to fetch"); },
    () => new Response("<html>Bad gateway</html>", { status: 502 }),
    () => Response.json({ error: "Still being started", details: { reason: "already_submitted", credits: 6 } }, { status: 409 }),
    () => Response.json(job("n1", "Bar counter", { status: "queued" })),
    () => Response.json({ error: "Not enough credits", details: { reason: "insufficient" } }, { status: 402 }),
    () => Response.json(job("n2", "Bar counter", { status: "queued" })),
  ];
  const calls = serve((url) => (url.endsWith("/dress") ? answers.shift()!() : undefined));
  const sent = () => calls.filter((c) => c.url.endsWith("/dress")).map((c) => (c.body as Paid).confirm);
  wrap(<DressControls scene={scene} object={scene.objects[0]} />);
  await screen.findByText(/^6 credits/);
  for (let press = 1; press <= 6; press++) {
    await waitFor(() => expect(screen.getByRole("button", { name: "final" })).toHaveProperty("disabled", false));
    fireEvent.click(screen.getByRole("button", { name: "final" }));
    await waitFor(() => expect(sent()).toHaveLength(press));
  }
  const ids = sent().map((c) => c.operationId);
  expect(sent().every((c) => c.credits === 6)).toBe(true);
  // No reply, a broken-off server and a press still being started keep the id; an answer ends it.
  expect(new Set(ids.slice(0, 4)).size).toBe(1);
  expect(new Set(ids.slice(3)).size).toBe(3);
});

it("prices a retry at the failed job's own provider, not the one selected for the next run", async () => {
  const calls = serve((url, init) => {
    if (url.endsWith("/candidates")) return Response.json([job("f1", "Bar counter", { status: "failed", provider: "tripo" })]);
    if (url.endsWith("/retry")) return Response.json(job("f2", "Bar counter", { status: "queued" }));
    if (!url.endsWith("/estimate")) return undefined;
    const { objects } = JSON.parse(String(init!.body)) as { objects: { provider?: string }[] };
    return Response.json({ unit: "credits", objects: objects.map((o) => ({ ...o, credits: o.provider === "tripo" ? 30 : 5, minutes: 2 })), totalCredits: 0, totalMinutes: 0 });
  });
  wrap(<DressControls scene={scene} object={scene.objects[0]} />);
  const alert = await screen.findByRole("alert");
  fireEvent.click(await within(alert).findByRole("button", { name: "Retry · 30 credits" }));
  await waitFor(() => expect((calls.find((c) => c.url === "/api/jobs/f1/retry")?.body as Paid | undefined)?.confirm.credits).toBe(30));
});

it("shows the new price after a refusal, and nothing is sent until it is pressed again", async () => {
  let credits = 5;
  const calls = serve((url, init) => {
    if (url.endsWith("/dress")) {
      credits = 9;
      return Response.json({ error: "The price changed. Check it and confirm again. Nothing was sent or charged.", details: { reason: "price_changed", credits } }, { status: 409 });
    }
    if (!url.endsWith("/estimate")) return undefined;
    const { objects } = JSON.parse(String(init!.body)) as { objects: object[] };
    return Response.json({ unit: "credits", objects: objects.map((o) => ({ ...o, provider: "meshy", credits, minutes: 2 })), totalCredits: 0, totalMinutes: 0 });
  });
  wrap(<DressControls scene={scene} object={scene.objects[1]} />);
  await screen.findAllByText(/^5 credits/);
  fireEvent.click(screen.getByRole("button", { name: "draft" }));
  expect((await screen.findByRole("alert")).textContent).toContain("The price changed");
  await screen.findAllByText(/^9 credits/);
  expect(calls.filter((c) => c.url.endsWith("/dress"))).toHaveLength(1);
});
