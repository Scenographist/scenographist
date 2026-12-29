import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { getQueryFn } from "@/lib/queryClient";
import { BAKED_LIGHTING, defaultWorldParams, newWorldObject, type WorldParams } from "@shared/world";
import type { Scene, SceneObject, SceneOp } from "@shared/scene";
import { handleShortcut, useShortcuts } from "@/lib/shortcuts";
import { WORLD_PRICING, WorldInspector, scanFileProblem } from "./world-inspector";
import { Outliner } from "./outliner";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});
const estimate = {
  provider: "worldlabs",
  unit: "credits",
  usdPerCredit: 0.02,
  draft: { credits: 13, usd: 0.26, minutes: 1 },
  final: { credits: 124, usd: 2.48, minutes: 5 },
};
const bounds = { width: 20, depth: 16, height: 8 };
const world = (params: Partial<WorldParams>): SceneObject => ({
  ...newWorldObject("w1", bounds, "City", params),
  provenance: "visual only",
});
const sceneWith = (objects: SceneObject[]): Scene =>
  ({ id: "s1", projectId: "p1", title: "Lounge", discipline: "interior", revision: 3, settings: {}, bounds, objects }) as Scene;
function mount(object: SceneObject, calls: string[] = [], priceFailure = false, unresolved = false, capability?: object) {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      calls.push(`${init?.method ?? "GET"} ${url}`);
      if (url === "/api/capabilities" && capability)
        return Response.json({ contract: "scenographist.capabilities/v1", capabilities: [{ id: "generation.world.worldlabs", ...capability }] });
      if (url.endsWith("/worlds/estimate")) return priceFailure
        ? new Response(JSON.stringify({ error: "price unavailable" }), { status: 503 })
        : Response.json(estimate);
      if (url.endsWith("/w1/jobs"))
        return Response.json([
          ...(unresolved ? [{ id: "job-10", kind: "world", status: "failed", supersededBy: null, costCredits: 13, reconciliationRequired: true }] : []),
          { id: "job-9", kind: "world", status: "failed", supersededBy: null, costCredits: 13 },
        ]);
      if (url.endsWith("/worlds") && init?.method === "POST")
        return new Response(JSON.stringify({ error: "worldlabs generation is not configured (WORLDLABS_API_KEY is not set)" }), { status: 503 });
      return Response.json({});
    }),
  );
  const ops: SceneOp[][] = [];
  const client = new QueryClient({ defaultOptions: { queries: { queryFn: getQueryFn({ on401: "throw" }), retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <WorldInspector scene={sceneWith([object])} object={object} onEdit={(o) => ops.push(o)} disabled={false} />
    </QueryClientProvider>,
  );
  return ops;
}

it("shows the baked-lighting row and the visual-only tag in every state", () => {
  for (const state of ["empty", "queued", "running", "succeeded", "failed"] as const) {
    mount(world({ state, splatKey: state === "succeeded" ? "users/u/w.spz" : null }));
    expect(screen.getByTestId("baked-lighting").textContent).toBe(BAKED_LIGHTING);
    expect(screen.getByText("visual only")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /dismiss/i })).toBeNull();
    cleanup();
  }
});

it("keeps World generation off with 'price unavailable' while the World price is not verified", async () => {
  const calls: string[] = [];
  mount(world({}), calls);
  await waitFor(() => expect(screen.getByTestId("world-price-draft").textContent).toBe("13 credits · $0.26 · estimate, not verified"));
  expect(screen.getByTestId("world-price-final").textContent).toBe("124 credits · $2.48 · estimate, not verified");
  fireEvent.change(screen.getByLabelText("World prompt"), { target: { value: "a city at dusk" } });
  const generate = screen.getByRole("button", { name: "Generate · price unavailable" }) as HTMLButtonElement;
  expect(generate.disabled).toBe(true);
  expect(screen.getByText(/price unavailable until the World price is verified/)).toBeTruthy();
  fireEvent.click(generate);
  expect(calls.some((c) => c.startsWith("POST"))).toBe(false);
  cleanup();
  mount(world({ state: "failed", error: "Prompt was refused" }), calls);
  expect(((await screen.findByRole("button", { name: "Retry · price unavailable" })) as HTMLButtonElement).disabled).toBe(true);
});

describe("with a verified World price", () => {
  beforeEach(() => { WORLD_PRICING.verified = true; });
  afterEach(() => { WORLD_PRICING.verified = false; });

  it("prices Draft and Final in credits and dollars before Generate, and shows 'not configured'", async () => {
    const calls: string[] = [];
    mount(world({}), calls);
    await waitFor(() => expect(screen.getByTestId("world-price-draft").textContent).toBe("13 credits · $0.26"));
    expect(screen.getByTestId("world-price-final").textContent).toBe("124 credits · $2.48");
    expect(calls.some((c) => c.startsWith("POST"))).toBe(false);
    fireEvent.change(screen.getByLabelText("World prompt"), { target: { value: "a city at dusk" } });
    fireEvent.click(screen.getByRole("radio", { name: /final/i }));
    fireEvent.click(screen.getByRole("button", { name: /^Generate · 124 credits/ }));
    expect((await screen.findByRole("alert")).textContent).toContain("not configured");
    expect(calls).toContain("POST /api/scenes/s1/worlds");
  });

  it("sends the same request again after a lost answer, and a new one after a reply", async () => {
    mount(world({}));
    const answered = vi.mocked(fetch).getMockImplementation()!;
    const sent: { operationId: string; prompt: string }[] = [];
    vi.mocked(fetch).mockImplementation(async (url, init) => {
      if (init?.method !== "POST") return answered(url, init);
      sent.push(JSON.parse(String(init.body)));
      if (sent.length === 1) throw new TypeError("Failed to fetch");
      return new Response(JSON.stringify({ error: "Refused" }), { status: 409 });
    });
    const prompt = screen.getByLabelText("World prompt");
    fireEvent.change(prompt, { target: { value: "a city at dusk" } });
    for (const n of [1, 2, 3]) {
      await waitFor(() => expect(screen.getByRole("button", { name: /^Generate · 13 credits/ })).toHaveProperty("disabled", false));
      fireEvent.click(screen.getByRole("button", { name: /^Generate/ }));
      await waitFor(() => expect(sent).toHaveLength(n));
      if (n === 1) {
        expect((await screen.findByRole("alert")).textContent).toContain("Generate again to see whether it started. It is not started twice.");
        expect(prompt).toHaveProperty("disabled", true);
      } else await screen.findByText("Refused");
    }
    expect(sent[1]).toEqual(sent[0]);
    expect(prompt).toHaveProperty("disabled", false);
    expect(sent[2].operationId).not.toBe(sent[0].operationId);
  });

  it("asks for a picture's own price, and sends the picture only for a source that uses it", async () => {
    mount(world({}));
    const answered = vi.mocked(fetch).getMockImplementation()!;
    const sent: Record<string, unknown>[] = [];
    vi.mocked(fetch).mockImplementation(async (url, init) => {
      if (String(url).endsWith("/worlds/estimate?reference=1")) return Response.json({ ...estimate, draft: { credits: 41, usd: 0.82, minutes: 1 } });
      if (String(url).startsWith("/api/assets")) return Response.json({ key: "users/u/ref.png" });
      if (init?.method !== "POST") return answered(url, init);
      sent.push(JSON.parse(String(init.body)));
      return new Response(JSON.stringify({ error: "Refused" }), { status: 409 });
    });
    fireEvent.change(screen.getByLabelText("World prompt"), { target: { value: "a city at dusk" } });
    fireEvent.click(screen.getByRole("radio", { name: "Image" }));
    fireEvent.change(screen.getByLabelText("Reference image"), { target: { files: [new File(["png"], "ref.png", { type: "image/png" })] } });
    await screen.findByText("Uploaded");
    fireEvent.click(await screen.findByRole("button", { name: /^Generate · 41 credits/ }));
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]).toMatchObject({ source: "image", referenceKey: "users/u/ref.png", prices: [{ credits: 41, provider: "worldlabs" }] });
    await screen.findByRole("alert");
    fireEvent.click(screen.getByRole("radio", { name: "Text" }));
    await waitFor(() => expect(screen.getByRole("button", { name: /^Generate · 13 credits/ })).toHaveProperty("disabled", false));
    fireEvent.click(screen.getByRole("button", { name: /^Generate/ }));
    await waitFor(() => expect(sent).toHaveLength(2));
    expect(sent[1]).toMatchObject({ source: "text", prices: [{ credits: 13, provider: "worldlabs" }] });
    expect(sent[1].referenceKey).toBeUndefined();
  });

  it("shows the provider's reason on failure and retries the failed run", async () => {
    const calls: string[] = [];
    mount(world({ state: "failed", error: "Prompt was refused" }), calls);
    expect(screen.getByTestId("world-failed").textContent).toContain("Prompt was refused");
    fireEvent.click(await screen.findByRole("button", { name: "Retry · 13 credits" }));
    await waitFor(() => expect(calls).toContain("POST /api/jobs/job-9/retry"));
  });

  it("offers no retry, not even of an older run, while the latest outcome is unknown", async () => {
    const calls: string[] = [];
    mount(world({ state: "failed", error: "Generation timed out; inspect the provider before retrying" }), calls, false, true);
    await waitFor(() => expect(calls.some((c) => c.endsWith("/w1/jobs"))).toBe(true));
    await screen.findByText("13 credits · $0.26");
    expect(screen.getByTestId("world-failed").textContent).toContain("inspect the provider");
    expect(screen.queryByRole("button", { name: /^Retry/ })).toBeNull();
  });
});

it("shows points, size, collider, exposure, tint and a clip box in metres", () => {
  const ops = mount(
    world({ state: "succeeded", splatKey: "users/u/w.spz", splatFormat: "spz", colliderKey: "users/u/c.glb", pointCount: 500000, byteSize: 12_582_912 }),
  );
  expect(screen.getByTestId("world-points").textContent).toBe("500,000");
  expect(screen.getByTestId("world-bytes").textContent).toBe("12.0 MB");
  fireEvent.click(screen.getByRole("switch", { name: "Show collider" }));
  expect((ops.at(-1)![0] as unknown as { params: WorldParams }).params.showCollider).toBe(true);
  fireEvent.click(screen.getByRole("button", { name: "Add clip box" }));
  const clip = (ops.at(-1)![0] as unknown as { params: WorldParams }).params.clip!;
  expect(clip.size).toEqual({ width: 40, depth: 32, height: 16 });
  cleanup();
  const ops2 = mount(world({ state: "succeeded", splatKey: "users/u/w.spz", clip: { centre: { x: 0, y: 4, z: 0 }, size: { width: 12.25, depth: 9, height: 6 } } }));
  expect(screen.getByTestId("clip-size").textContent).toBe("12.3 m × 9.0 m × 6.0 m");
  const width = screen.getByLabelText("Width");
  fireEvent.change(width, { target: { value: "14" } });
  fireEvent.blur(width);
  expect((ops2.at(-1)![0] as unknown as { params: WorldParams }).params.clip!.size.width).toBe(14);
});

it("refuses a scan above the limit with the limit in the message", () => {
  expect(scanFileProblem({ name: "big.spz", size: 101 * 1024 * 1024 })).toBe("big.spz is 101.0 MB. Splat files can be at most 100 MB");
  expect(scanFileProblem({ name: "photo.jpg", size: 10 })).toMatch(/Use a splat file/);
  expect(scanFileProblem({ name: "ok.ply", size: 10 })).toBeNull();
  expect(scanFileProblem({ name: "empty.spz", size: 0 })).toContain("non-empty");
  mount(world({ source: "scan" }));
  fireEvent.click(screen.getByRole("radio", { name: "Scan upload" }));
  const input = screen.getByLabelText("Splat file") as HTMLInputElement;
  const file = new File(["x"], "huge.spz");
  Object.defineProperty(file, "size", { value: 200 * 1024 * 1024 });
  fireEvent.change(input, { target: { files: [file] } });
  return waitFor(() => expect(screen.getByTestId("scan-error").textContent).toContain("at most 100 MB"));
});

it("adds a world from the Outliner's World group, tagged visual only", () => {
  const ops: SceneOp[][] = [];
  const selected: string[] = [];
  render(
    <Outliner
      scene={sceneWith([world({})])}
      selected={[]}
      onSelect={(id) => selected.push(id)}
      onEdit={(o) => ops.push(o)}
      disabled={false}
      onAddWorld={() => {
        const object = newWorldObject("new-world", bounds);
        ops.push([{ type: "add", object }]);
        selected.push(object.id);
      }}
    />,
  );
  expect(screen.getByText("visual only")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "+ Add world" }));
  const add = ops[0][0] as Extract<SceneOp, { type: "add" }>;
  expect(add.object).toMatchObject({ kind: "world", group: "world" });
  expect(add.object).not.toHaveProperty("provenance");
  expect(selected).toEqual([add.object.id]);
});

it("does not allow generation when a verified price cannot be read", async () => {
  WORLD_PRICING.verified = true;
  onTestFinished(() => { WORLD_PRICING.verified = false; });
  mount(world({}), [], true);
  fireEvent.change(screen.getByLabelText("World prompt"), { target: { value: "city at dusk" } });
  await screen.findByText("Estimate unavailable · price could not be read");
  expect((screen.getByRole("button", { name: /^Generate$/ }) as HTMLButtonElement).disabled).toBe(true);
});

function fakeUpload(responseText: string) {
  const sent = vi.fn();
  class FakeXhr {
    status = 201;
    responseText = responseText;
    upload: { onprogress?: (event: { lengthComputable: boolean; loaded: number; total: number }) => void } = {};
    onload?: () => void;
    onerror?: () => void;
    withCredentials = false;
    open() {}
    setRequestHeader() {}
    send() {
      sent();
      this.upload.onprogress?.({ lengthComputable: true, loaded: 32, total: 32 });
      queueMicrotask(() => this.onload?.());
    }
  }
  vi.stubGlobal("XMLHttpRequest", FakeXhr);
  return sent;
}

it("uploads a scan through named stages and preserves capture metadata in the result", async () => {
  mount(world({ source: "scan" }));
  fakeUpload(JSON.stringify({ key: "users/u/worlds/scans/terrace.splat" }));
  const fetched = vi.mocked(fetch);
  fetched.mockImplementation(async () => Response.json(world({ source: "scan", capturedAt: "2026-11-30", location: "Rooftop", pointCount: 1, byteSize: 32 })));
  fireEvent.change(screen.getByLabelText("Capture date"), { target: { value: "2026-11-30" } });
  fireEvent.change(screen.getByLabelText("Location"), { target: { value: "Rooftop" } });
  fireEvent.change(screen.getByLabelText("Splat file"), { target: { files: [new File([new Uint8Array(32)], "terrace.splat")] } });
  const card = await screen.findByLabelText("Scan result");
  expect(card.textContent).toContain("2026-11-30");
  expect(card.textContent).toContain("Rooftop");
  expect(card.textContent).toContain("1 points");
  expect(screen.getByLabelText("Upload stages").textContent).toBe("Check fileUploadRegister world");
  const call = fetched.mock.calls.find(([url]) => String(url).endsWith("/worlds/scans"));
  expect(JSON.parse(String(call?.[1]?.body))).toEqual({ key: "users/u/worlds/scans/terrace.splat", worldId: "w1", name: "City", capturedAt: "2026-11-30", location: "Rooftop" });
});

it("reports malformed upload responses instead of leaving registration pending", async () => {
  mount(world({ source: "scan" }));
  fakeUpload("not JSON");
  fireEvent.change(screen.getByLabelText("Splat file"), { target: { files: [new File([new Uint8Array(32)], "broken.splat")] } });
  expect((await screen.findByRole("alert")).textContent).toContain("not JSON");
  expect((screen.getByLabelText("Splat file") as HTMLInputElement).disabled).toBe(false);
});

it("cancels an in-flight upload, ignores its late completion and retries without registering stale data", async () => {
  mount(world({source:"scan"}));
  const uploads: Array<{onload?:()=>void; onabort?:()=>void; abort:ReturnType<typeof vi.fn>}> = [];
  class HeldXhr {
    status=201;responseText=JSON.stringify({key:"users/u/worlds/scans/new.splat"});upload={};
    onload?:()=>void;onabort?:()=>void;onerror?:()=>void;
    abort=vi.fn(()=>this.onabort?.());
    open(){} setRequestHeader(){} send(){uploads.push(this);}
  }
  vi.stubGlobal("XMLHttpRequest",HeldXhr);
  fireEvent.change(screen.getByLabelText("Location"),{target:{value:"Test roof"}});
  fireEvent.change(screen.getByLabelText("Splat file"),{target:{files:[new File([new Uint8Array(32)],"roof.splat")]}});
  fireEvent.click(await screen.findByRole("button",{name:"Cancel upload"}));
  await screen.findByText("Upload cancelled. The world was not registered.");
  expect(uploads[0].abort).toHaveBeenCalledOnce();
  uploads[0].onload?.();
  expect(vi.mocked(fetch).mock.calls.some(([url])=>String(url).endsWith("/worlds/scans"))).toBe(false);
  fireEvent.click(screen.getByRole("button",{name:"Retry upload"}));
  await waitFor(()=>expect(uploads).toHaveLength(2));
  cleanup();
  expect(uploads[1].abort).toHaveBeenCalledOnce();
});

it("retries failed registration using the stored file instead of uploading it twice", async () => {
  mount(world({source:"scan"}));
  const sent = fakeUpload(JSON.stringify({key:"users/u/worlds/scans/roof.splat"}));
  let registrations = 0;
  vi.mocked(fetch).mockImplementation(async url => String(url).endsWith("/worlds/scans")
    ? ++registrations === 1 ? Response.json({error:"Scene store unavailable"},{status:503}) : Response.json(world({source:"scan",splatKey:"users/u/worlds/scans/roof.splat",pointCount:1,byteSize:32}))
    : Response.json(estimate));
  fireEvent.change(screen.getByLabelText("Splat file"),{target:{files:[new File([new Uint8Array(32)],"roof.splat")]}});
  expect((await screen.findByRole("alert")).textContent).toContain("Scene store unavailable");
  fireEvent.click(screen.getByRole("button",{name:"Retry upload"}));
  await screen.findByLabelText("Scan result");
  expect(registrations).toBe(2);expect(sent).toHaveBeenCalledOnce();
});


it("refuses generation from a cached estimate when its refresh fails", async () => {
  const posts: string[] = [];
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
    if (init?.method === "POST") posts.push(url);
    return Response.json({ error: "Estimate unavailable" }, { status: 503 });
  }));
  const client = new QueryClient({ defaultOptions: { queries: { queryFn: getQueryFn({ on401: "throw" }), retry: false } } });
  client.setQueryData(["/api/scenes/s1/worlds/estimate"], estimate);
  render(<QueryClientProvider client={client}><WorldInspector scene={sceneWith([world({})])} object={world({})} onEdit={() => {}} disabled={false} /></QueryClientProvider>);
  await waitFor(() => expect(client.getQueryState(["/api/scenes/s1/worlds/estimate"])?.status).toBe("error"));
  fireEvent.change(screen.getByLabelText("World prompt"), { target: { value: "city at dusk" } });
  const generate = screen.getByRole("button", { name: /^Generate/ });
  expect(generate).toHaveProperty("disabled", true);
  expect(screen.getByRole("button", { name: "Retry estimate" })).toBeTruthy();
  expect(posts).toEqual([]);
});


it("reports a failed reference upload and keeps generation disabled", async () => {
  const calls: string[] = [];
  mount(world({}), calls);
  fireEvent.click(screen.getByRole("radio", { name: "Image" }));
  vi.stubGlobal("fetch", vi.fn(async (url: string) => {
    if (url.endsWith("/worlds/estimate")) return Response.json(estimate);
    throw new Error("Image transfer interrupted");
  }));
  fireEvent.change(screen.getByLabelText("Reference image"), { target: { files: [new File(["png"], "ref.png", { type: "image/png" })] } });
  expect((await screen.findByRole("alert")).textContent).toContain("Image transfer interrupted");
  expect(screen.getByRole("button", { name: /^Generate/ })).toHaveProperty("disabled", true);
});

const lastParams = (ops: SceneOp[][]) => (ops.at(-1)![0] as unknown as { params: WorldParams }).params;
const press = (key: string, target?: Element, shiftKey = false) => {
  const event = new KeyboardEvent("keydown", { key, shiftKey, bubbles: true, cancelable: true });
  if (target) target.addEventListener("keydown", (e) => handleShortcut(e as KeyboardEvent), { once: true });
  if (target) target.dispatchEvent(event);
  else handleShortcut(event);
};

it("explains an empty World group and keeps 'No objects' for other groups", () => {
  const added: string[] = [];
  render(
    <Outliner
      scene={sceneWith([])}
      selected={[]}
      onSelect={() => {}}
      onEdit={() => {}}
      disabled={false}
      onAddWorld={() => added.push("world")}
    />,
  );
  expect(screen.getByTestId("world-empty").textContent).toMatch(/environment around the set.*Gaussian splat kept apart from mesh objects/);
  expect(screen.getAllByText("No objects").length).toBeGreaterThan(0);
  fireEvent.click(screen.getByRole("button", { name: "+ Add world" }));
  expect(added).toEqual(["world"]);
});

it("gives a reason and a next step for common files that are not splats", () => {
  const list = "ply, spz, splat, ksplat, sog";
  const e57 = scanFileProblem({ name: "x.e57", size: 1 })!;
  expect(e57).toMatch(/point cloud/);
  expect(e57).toContain(list);
  expect(scanFileProblem({ name: "site.LAZ", size: 1 })).toMatch(/point cloud/);
  const glb = scanFileProblem({ name: "chair.glb", size: 1 })!;
  expect(glb).toMatch(/mesh\. Import it as a mesh object/);
  expect(glb).toContain(list);
  expect(scanFileProblem({ name: "walk.mp4", size: 1 })).toMatch(/training job.*not available here/);
  expect(scanFileProblem({ name: "photos.zip", size: 1 })).toMatch(/training job/);
  expect(scanFileProblem({ name: "notes.txt", size: 1 })).toBe(`Use a splat file: ${list}`);
  expect(scanFileProblem({ name: "big.spz", size: 101 * 1024 * 1024 })).toBe("big.spz is 101.0 MB. Splat files can be at most 100 MB");
  expect(scanFileProblem({ name: "empty.spz", size: 0 })).toBe("Choose a non-empty splat file");
});

it("shows the local-processing note, a focusable drop zone and a Choose file button with U", async () => {
  mount(world({ source: "scan" }));
  expect(screen.getByTestId("scan-local-note").textContent).toMatch(/local processing with no paid job.*stay available after the World API/);
  expect(screen.getByTestId("scan-drop-zone").className).toContain("focus-within:ring");
  const input = screen.getByLabelText("Splat file") as HTMLInputElement;
  const clicks = vi.spyOn(input, "click").mockImplementation(() => {});
  fireEvent.click(screen.getByRole("button", { name: /Choose file/ }));
  expect(clicks).toHaveBeenCalledTimes(1);
  press("u");
  expect(clicks).toHaveBeenCalledTimes(2);
  // Never while typing in a field.
  press("u", screen.getByLabelText("Location"));
  expect(clicks).toHaveBeenCalledTimes(2);
  expect(screen.queryByText(/Generate/)).toBeNull();
});

it("disables Choose file and U while a scan is uploading", async () => {
  vi.stubGlobal("XMLHttpRequest", class {
    upload: { onprogress?: unknown } = {};
    open() {} setRequestHeader() {} send() {} abort() {}
  });
  mount(world({ source: "scan" }));
  const input = screen.getByLabelText("Splat file") as HTMLInputElement;
  const clicks = vi.spyOn(input, "click").mockImplementation(() => {});
  fireEvent.change(input, { target: { files: [new File(["x"], "room.spz")] } });
  await waitFor(() => expect(screen.getByRole("button", { name: /Choose file/ })).toHaveProperty("disabled", true));
  press("u");
  expect(clicks).not.toHaveBeenCalled();
});

it("adds the replacement-provider and local-scan lines to the retirement note", () => {
  mount(world({}));
  expect(screen.getByText(/World API retirement: 8 January 2027/).textContent).toMatch(
    /Replacement provider decision\s+pending\. Local scan import stays available\./,
  );
});

it("edits scale and ground offset as set params ops and refuses invalid values", () => {
  const ops = mount(world({ state: "succeeded", splatKey: "users/u/w.spz", metricScale: 1.8, groundOffset: -0.6 }));
  expect(screen.getByTestId("world-convention").textContent).toBe("+Y up · front faces +Z · ground at Y 0");
  expect(screen.getByText(/Scale \(from the World API\)/)).toBeTruthy();
  const scale = screen.getByLabelText("Scale") as HTMLInputElement;
  expect(scale.value).toBe("1.8");
  fireEvent.change(scale, { target: { value: "0" } });
  fireEvent.blur(scale);
  expect(screen.getByRole("alert").textContent).toMatch(/greater than 0/);
  expect(ops).toHaveLength(0);
  fireEvent.change(scale, { target: { value: "-2" } });
  fireEvent.blur(scale);
  expect(ops).toHaveLength(0);
  fireEvent.change(scale, { target: { value: "2.5" } });
  fireEvent.keyDown(scale, { key: "Enter" });
  fireEvent.blur(scale);
  expect(ops).toHaveLength(1);
  expect(ops[0]).toHaveLength(1);
  expect(ops[0][0]).toMatchObject({ type: "set params", id: "w1" });
  expect(lastParams(ops).metricScale).toBe(2.5);

  const ground = screen.getByLabelText("Ground offset") as HTMLInputElement;
  fireEvent.change(ground, { target: { value: "1200" } });
  fireEvent.blur(ground);
  expect(screen.getByRole("alert").textContent).toMatch(/at most/);
  expect(ops).toHaveLength(1);
  fireEvent.change(ground, { target: { value: "0.4" } });
  fireEvent.blur(ground);
  expect(ops).toHaveLength(2);
  expect(lastParams(ops).groundOffset).toBe(0.4);
  expect(screen.getByRole("switch", { name: "Flip upright" })).toBeTruthy();
});

it("toggles the clip box (K), the collider (Shift L) and exposure (, .) through registered shortcuts", () => {
  const ops = mount(world({ state: "succeeded", splatKey: "users/u/w.spz", colliderKey: "users/u/c.glb", exposure: 3.5 }));
  press("k");
  expect(lastParams(ops).clip!.size).toEqual({ width: 40, depth: 32, height: 16 });
  const before = ops.length;
  press("l");
  press("[");
  press("]");
  expect(ops).toHaveLength(before);
  press("L", undefined, true);
  expect(lastParams(ops).showCollider).toBe(true);
  press(".");
  expect(lastParams(ops).exposure).toBe(4);
  press(",");
  expect(lastParams(ops).exposure).toBe(3);
  const count = ops.length;
  press("k", screen.getByLabelText("Scale"));
  expect(ops).toHaveLength(count);
});

it("lists the world shortcuts in the palette and keeps Shift L off without a collider", () => {
  let commands: { id: string; key: string }[] = [];
  function Probe() {
    commands = useShortcuts();
    return null;
  }
  render(<Probe />);
  const ops = mount(world({ state: "succeeded", splatKey: "users/u/w.spz", colliderKey: null }));
  expect(commands.filter((c) => c.id.startsWith("world-")).map((c) => c.key).sort()).toEqual([",", ".", "k", "shift+l"]);
  press("L", undefined, true);
  expect(ops).toHaveLength(0);
  cleanup();
  press("k");
  expect(ops).toHaveLength(0);
});

it("keeps keyboard focus on the exposure slider when exposure changes", () => {
  const object = world({ state: "succeeded", splatKey: "users/u/w.spz", exposure: 0 });
  const client = new QueryClient({ defaultOptions: { queries: { queryFn: async () => estimate, retry: false } } });
  const view = (o: SceneObject) => (
    <QueryClientProvider client={client}>
      <WorldInspector scene={sceneWith([o])} object={o} onEdit={() => {}} disabled={false} />
    </QueryClientProvider>
  );
  const { rerender } = render(view(object));
  const slider = screen.getByRole("slider", { name: "Exposure" }) as HTMLInputElement;
  slider.focus();
  rerender(view({ ...object, params: { ...(object.params as WorldParams), exposure: 0.5 } }));
  expect(screen.getByRole("slider", { name: "Exposure" })).toBe(slider);
  expect(document.activeElement).toBe(slider);
  expect(slider.value).toBe("0.5");
});

it("restores the World API ground offset with Align ground after a user edit, and hides it without one (#162)", () => {
  // The user has moved the ground to 0.3 m; the provider said −0.42 m.
  let ops = mount(world({ state: "succeeded", splatKey: "users/u/w.spz", groundOffset: 0.3, providerGroundOffset: -0.42 }));
  expect(screen.getByTestId("world-align-ground").textContent).toContain("-0.42");
  const align = screen.getByRole("button", { name: "Align ground to floor deck" }) as HTMLButtonElement;
  expect(align.disabled).toBe(false);
  expect(align.tabIndex).not.toBe(-1);
  fireEvent.click(align);
  expect(ops).toHaveLength(1);
  expect(lastParams(ops)).toMatchObject({ groundOffset: -0.42, providerGroundOffset: -0.42 });
  cleanup();
  ops = mount(world({ state: "succeeded", splatKey: "users/u/w.spz", groundOffset: -0.42, providerGroundOffset: -0.42 }));
  expect((screen.getByRole("button", { name: "Align ground to floor deck" }) as HTMLButtonElement).disabled).toBe(true);
  cleanup();
  // No provider value (a scan, or a world saved before #162): no button. A
  // scan stored over a generated world with a stale provider value: no button.
  for (const params of [
    { groundOffset: 0.3 },
    { groundOffset: 0.3, providerGroundOffset: null },
    { source: "scan" as const, groundOffset: 0.3, providerGroundOffset: -0.42 },
  ]) {
    mount(world({ state: "succeeded", splatKey: "users/u/w.spz", ...params }));
    expect(screen.queryByRole("button", { name: "Align ground to floor deck" })).toBeNull();
    expect(screen.queryByTestId("world-align-ground")).toBeNull();
    cleanup();
  }
});

it("edits yaw by field and quarter-turn buttons without adding a shortcut key (#162)", () => {
  let commands: { id: string; key: string }[] = [];
  function Probe() {
    commands = useShortcuts();
    return null;
  }
  render(<Probe />);
  const ops = mount(world({ state: "succeeded", splatKey: "users/u/w.spz" }));
  const yaw = screen.getByLabelText("Yaw") as HTMLInputElement;
  expect(yaw.value).toBe("0");
  fireEvent.change(yaw, { target: { value: "400" } });
  fireEvent.blur(yaw);
  expect(screen.getByRole("alert").textContent).toMatch(/between -360° and 360°/);
  expect(ops).toHaveLength(0);
  fireEvent.change(yaw, { target: { value: "90" } });
  fireEvent.keyDown(yaw, { key: "Enter" });
  fireEvent.blur(yaw);
  expect(ops).toHaveLength(1);
  expect(lastParams(ops).yaw).toBe(90);
  fireEvent.change(yaw, { target: { value: "270" } });
  fireEvent.blur(yaw);
  expect(lastParams(ops).yaw).toBe(-90);
  const left = screen.getByRole("button", { name: "Turn world 90° anticlockwise" }) as HTMLButtonElement;
  const right = screen.getByRole("button", { name: "Turn world 90° clockwise" }) as HTMLButtonElement;
  expect(left.tabIndex).not.toBe(-1);
  fireEvent.click(left);
  expect(lastParams(ops).yaw).toBe(90);
  fireEvent.click(right);
  expect(lastParams(ops).yaw).toBe(-90);
  expect(commands.filter((c) => c.id.startsWith("world-")).map((c) => c.key).sort()).toEqual([",", ".", "k", "shift+l"]);
});

it("does not call a run failed whose outcome nobody knows", async () => {
  mount(world({ state: "failed", error: "Submission outcome is unknown" }), [], false, true);
  expect(await screen.findByText("Result not known: Submission outcome is unknown")).toBeTruthy();
  expect(screen.queryByText(/Generation failed/)).toBeNull();
});

describe("after the World API has ended", () => {
  const ended = { state: "disabled", reason: "provider_ended", message: "World generation has ended. You can still add a scan of your own." };
  it("offers only a scan, and says so, even with a verified price", async () => {
    WORLD_PRICING.verified = true;
    onTestFinished(() => { WORLD_PRICING.verified = false; });
    const calls: string[] = [];
    mount(world({ state: "failed", error: "Prompt was refused" }), calls, false, false, ended);
    expect((await screen.findByTestId("world-ended")).textContent).toBe(ended.message);
    expect(screen.getAllByRole("radio").map((r) => r.textContent)).toEqual(["Scan upload"]);
    expect(screen.getByLabelText("Splat file")).toBeTruthy();
    await waitFor(() => expect(calls.some((c) => c.endsWith("/w1/jobs"))).toBe(true));
    expect(screen.queryByRole("button", { name: /Generate|Retry/ })).toBeNull();
  });
  it("keeps showing a finished world, and warns that a scan replaces it", async () => {
    mount(world({ state: "succeeded", splatKey: "users/u/w.spz" }), [], false, false, ended);
    expect((await screen.findByTestId("world-ended")).textContent).toContain("Adding a scan here replaces this world.");
    expect(screen.getByLabelText("Scale")).toBeTruthy();
  });
  it("changes nothing while generation is merely not set up", async () => {
    const calls: string[] = [];
    mount(world({}), calls, false, false, { state: "unconfigured", reason: "setting_missing", message: "World generation is not set up here yet." });
    await waitFor(() => expect(calls).toContain("GET /api/capabilities"));
    expect(screen.queryByTestId("world-ended")).toBeNull();
    expect(screen.getByLabelText("World prompt")).toBeTruthy();
  });
});
