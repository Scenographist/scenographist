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
      calls.push({ url, method: init?.method ?? "GET", body: typeof init?.body === "string" ? JSON.parse(init.body) : null });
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
  expect(objectDressState(o, [job("b", "Stool", { status: "failed", error: "Timed out", reconciliationRequired: true })])).toEqual({ kind: "unknown" });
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

it("Dress all asks for no price while it is closed, however often the scene changes", async () => {
  const calls = serve(estimate), asked = () => calls.filter((c) => c.url.endsWith("/estimate")).length;
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, queryFn: getQueryFn({ on401: "throw" }) } } });
  const at = (revision: number, open: boolean) =>
    <QueryClientProvider client={client}><DressAllSheet scene={{ ...scene, revision }} open={open} onOpenChange={vi.fn()} /></QueryClientProvider>;
  const { rerender } = render(at(2, false));
  for (const revision of [3, 4, 5]) rerender(at(revision, false));
  await waitFor(() => expect(calls.some((c) => c.url.endsWith("/dress/jobs"))).toBe(true));
  expect(asked()).toBe(0);
  rerender(at(5, true));
  expect(await screen.findByRole("button", { name: "Start · 11 credits" })).toBeTruthy();
  expect(asked()).toBe(1);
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
  expect(post.body).toEqual({ objects: [{ objectId: "Bar counter", quality: "draft" }, { objectId: "Stool", quality: "draft" }], prices: [{ credits: 5, provider: "meshy" }, { credits: 6, provider: "meshy" }] });
  // The price stands on the button before it can be pressed.
  fireEvent.click(await screen.findByRole("button", { name: "Retry · 5 credits" }));
  await waitFor(() => expect(calls.find((c) => c.method === "POST" && c.url === "/api/jobs/j2/retry")?.body).toEqual({ prices: [{ credits: 5, provider: "meshy" }] }));
});

it("Dress all names what started, what was asked for before and what did not start", async () => {
  serve((url) =>
    url.endsWith("/dress-all")
      ? Response.json({
          jobs: [job("j1", "Bar counter", { status: "queued" })],
          already: [{ jobId: "j0", objectId: "Stool", objectName: "Stool", status: "running" }],
          notStarted: [{ objectId: "Lamp", objectName: "Lamp", reason: "There are not enough credits for this." }],
        })
      : undefined,
  );
  wrap(<DressAllSheet scene={scene} open onOpenChange={vi.fn()} />);
  fireEvent.click(await screen.findByRole("button", { name: "Start · 11 credits" }));
  expect((await screen.findByRole("alert")).textContent).toBe(
    "Started: Bar counter. Already asked for, and not paid again: Stool. Not started: Lamp (There are not enough credits for this).",
  );
});

it("Dress all leaves out what is being made or has a result, until it is checked again", async () => {
  serve((url) => (url.endsWith("/dress/jobs") ? Response.json({ jobs: [job("j1", "Stool", { status: "running" })], creditsSpent: 5 }) : undefined));
  wrap(<DressAllSheet scene={scene} open onOpenChange={vi.fn()} />);
  expect(await screen.findByRole("button", { name: "Start · 5 credits" })).toBeTruthy();
  expect(screen.getByLabelText("Dress Stool").getAttribute("aria-checked")).toBe("false");
  fireEvent.click(screen.getByLabelText("Dress Stool"));
  expect(await screen.findByRole("button", { name: "Start · 11 credits" })).toBeTruthy();
});

it("Dress all neither prices nor sends an equal request again, and says so before Start", async () => {
  const calls = serve((url, init) => {
    if (url.endsWith("/dress-all")) return Response.json({ jobs: [] });
    if (!url.endsWith("/estimate")) return undefined;
    const { objects } = JSON.parse(String(init!.body)) as { objects: { objectId: string; quality: string }[] };
    return Response.json({
      unit: "credits", totalCredits: objects.length * 5, totalMinutes: 2,
      objects: objects.map((o) => ({ ...o, provider: "meshy", credits: 5, minutes: 2, ...(o.objectId === "Stool" && o.quality === "draft" ? { already: true } : {}) })),
    });
  });
  wrap(<DressAllSheet scene={scene} open onOpenChange={vi.fn()} />);
  expect(await screen.findByRole("button", { name: "Start · 5 credits" })).toBeTruthy();
  expect(screen.getByText(/not made or paid again here: Stool\./)).toBeTruthy();
  fireEvent.click(screen.getByLabelText("Dress Bar counter"));
  expect(await screen.findByRole("button", { name: "Start · 0 credits" })).toHaveProperty("disabled", true);
  // Another quality is another request.
  fireEvent.change(screen.getByLabelText("Stool quality"), { target: { value: "final" } });
  fireEvent.click(await screen.findByRole("button", { name: "Start · 5 credits" }));
  await waitFor(() => expect(calls.find((c) => c.url.endsWith("/dress-all"))?.body).toEqual({ objects: [{ objectId: "Stool", quality: "final" }], prices: [{ credits: 5, provider: "meshy" }] }));
});

it("sends the price shown, repeats the operation after a lost answer, and starts a new one after a reply", async () => {
  const answers = [() => { throw new TypeError("Failed to fetch"); }, () => Response.json(job("j1", "Bar counter", { status: "queued" })), () => Response.json(job("j2", "Bar counter", { status: "queued" }))];
  const calls = serve((url) => (url.endsWith("/dress") ? answers.shift()!() : undefined));
  wrap(<DressControls scene={scene} object={scene.objects[0]} />);
  const sent = () => calls.filter((c) => c.url.endsWith("/dress")).map((c) => c.body as { operationId: string; prices: unknown });
  await screen.findByText(/^5 credits/);
  for (const n of [1, 2, 3]) {
    await waitFor(() => expect(screen.getByRole("button", { name: "draft" })).toHaveProperty("disabled", false));
    fireEvent.click(screen.getByRole("button", { name: "draft" }));
    await waitFor(() => expect(sent()).toHaveLength(n));
  }
  expect(sent()[0].prices).toEqual([{ credits: 5, provider: "meshy" }]);
  expect(sent()[1].operationId).toBe(sent()[0].operationId);
  expect(sent()[2].operationId).not.toBe(sent()[0].operationId);
});

it("prices a retry with the job's own provider, whichever is chosen above", async () => {
  const calls = serve((url, init) => {
    if (url.endsWith("/candidates")) return Response.json([job("f1", "Bar counter", { status: "failed", error: "Timed out", provider: "tripo" })]);
    if (!url.endsWith("/estimate")) return undefined;
    const { objects } = JSON.parse(String(init!.body)) as { objects: { provider?: string }[] };
    return Response.json({ unit: "credits", totalCredits: 0, totalMinutes: 0, objects: objects.map((o) => ({ quality: "draft", ...o, provider: o.provider ?? "meshy", credits: o.provider === "tripo" ? 9 : 5, minutes: 1 })) });
  });
  wrap(<DressControls scene={scene} object={scene.objects[0]} />);
  fireEvent.click(await within(await screen.findByRole("alert")).findByRole("button", { name: "Retry · 9 credits" }));
  await waitFor(() => expect(calls.find((c) => c.url === "/api/jobs/f1/retry")?.body).toEqual({ prices: [{ credits: 9, provider: "tripo" }] }));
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

it("asks for the price of a picture apart, so that a missing one leaves the others known", async () => {
  const calls = serve((url, init) => {
    if (url.endsWith("/candidates"))
      return Response.json([job("text", "Bar counter", { status: "failed", error: "Timed out" }), job("picture", "Bar counter", { status: "failed", error: "Timed out", fromReference: true })]);
    if (url.startsWith("/api/assets")) return Response.json({ key: "users/u/ref.png" });
    if (url.endsWith("/estimate") && String(init!.body).includes('"reference":true')) return Response.json({ error: "No price" }, { status: 400 });
    return undefined;
  });
  const { container } = wrap(<DressControls scene={scene} object={object("Bar counter")} />);
  // The strip shows both; only the one from a picture has no price.
  await waitFor(() => expect(screen.getAllByRole("button", { name: /^Retry/ }).map((b) => b.textContent)).toEqual(expect.arrayContaining(["Retry · 5 credits", "Retry · price unavailable"])));
  const draft = screen.getByRole("button", { name: "draft" }) as HTMLButtonElement;
  expect(draft.disabled).toBe(false);
  fireEvent.change(container.querySelector("input[type=file]")!, { target: { files: [new File(["png"], "ref.png", { type: "image/png" })] } });
  await screen.findByText("Reference image set");
  await waitFor(() => expect(screen.getAllByText("Price unavailable")).toHaveLength(2));
  expect(draft.disabled).toBe(true);
  // The text job keeps its price beside it.
  expect(await screen.findAllByRole("button", { name: "Retry · 5 credits" })).not.toHaveLength(0);
  expect(calls.some((c) => c.method === "POST" && c.url.endsWith("/dress"))).toBe(false);
});
