import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, expect, it, vi } from "vitest";
import { getQueryFn } from "@/lib/queryClient";
import { BAKED_LIGHTING, defaultWorldParams, newWorldObject, type WorldParams } from "@shared/world";
import type { Scene, SceneObject, SceneOp } from "@shared/scene";
import { WorldInspector, scanFileProblem } from "./world-inspector";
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
function mount(object: SceneObject, calls: string[] = [], priceFailure = false) {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      calls.push(`${init?.method ?? "GET"} ${url}`);
      if (url.endsWith("/worlds/estimate")) return priceFailure
        ? new Response(JSON.stringify({ error: "price unavailable" }), { status: 503 })
        : Response.json(estimate);
      if (url.endsWith("/w1/jobs"))
        return Response.json([{ id: "job-9", kind: "world", status: "failed", supersededBy: null, costCredits: 13 }]);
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

it("shows the provider's reason on failure and retries the failed run", async () => {
  const calls: string[] = [];
  mount(world({ state: "failed", error: "Prompt was refused" }), calls);
  expect(screen.getByTestId("world-failed").textContent).toContain("Prompt was refused");
  fireEvent.click(await screen.findByRole("button", { name: "Retry · 13 credits" }));
  await waitFor(() => expect(calls).toContain("POST /api/jobs/job-9/retry"));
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

it("does not allow generation when the price request fails", async () => {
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
