import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, expect, it, vi } from "vitest";
import type { Scene, SceneObject } from "@shared/scene";
import { BAKED_LIGHTING, MAX_SPLAT_BYTES, newWorldObject, type WorldParams } from "@shared/world";
import { WorldInspector } from "./world-inspector";
import { Outliner } from "./outliner";
import { getQueryFn } from "@/lib/queryClient";

const bounds = { width: 24, depth: 18, height: 12 };
const world = (params: Partial<WorldParams> = {}): SceneObject => ({
  ...newWorldObject("w1", bounds, "City at dusk", params),
  provenance: "visual only",
});
const sceneWith = (o: SceneObject): Scene => ({
  id: "scene",
  projectId: "p",
  title: "Skyline terrace lounge",
  discipline: "stage",
  revision: 4,
  settings: {},
  bounds,
  objects: [o],
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function setup(o: SceneObject, jobs: unknown[] = []) {
  const posts: { url: string; body: unknown }[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      if (init?.method === "POST") posts.push({ url, body: JSON.parse(String(init.body)) });
      const body = url.endsWith("/worlds/estimate")
        ? { unit: "credits", draft: { credits: 13, usd: 0.26, minutes: 1 }, final: { credits: 124, usd: 2.48, minutes: 5 } }
        : url.endsWith("/jobs")
          ? { jobs, creditsSpent: 0 }
          : { job: { id: "job-1" } };
      return new Response(JSON.stringify(body), { status: url.endsWith("/worlds") ? 202 : 200, headers: { "Content-Type": "application/json" } });
    }),
  );
  const edits: unknown[] = [];
  const client = new QueryClient({ defaultOptions: { queries: { queryFn: getQueryFn({ on401: "throw" }), retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <WorldInspector scene={sceneWith(o)} object={o} onEdit={(ops) => edits.push(...ops)} disabled={false} />
    </QueryClientProvider>,
  );
  return { posts, edits };
}

it("shows Draft and Final prices in credits and dollars before Generate, then posts one request", async () => {
  const { posts } = setup(world());
  expect(screen.getByRole("note").textContent).toBe(BAKED_LIGHTING);
  await screen.findByText("13 credits · $0.26 · ~1 min");
  expect(screen.getByText("124 credits · $2.48 · ~5 min")).toBeTruthy();
  expect(posts).toHaveLength(0);
  const generate = screen.getByText("Generate Draft world") as HTMLButtonElement;
  expect(generate.disabled).toBe(true);
  fireEvent.change(screen.getByLabelText("World prompt"), { target: { value: "a city at dusk" } });
  fireEvent.click(screen.getByLabelText("Quality").querySelectorAll("input")[1]);
  expect(screen.getByText("Estimate · 124 credits ($2.48)")).toBeTruthy();
  fireEvent.click(screen.getByText("Generate Final world"));
  await waitFor(() => expect(posts).toHaveLength(1));
  expect(posts[0]).toEqual({
    url: "/api/scenes/scene/worlds",
    body: { source: "text", quality: "final", worldId: "w1", prompt: "a city at dusk" },
  });
});

it("keeps the baked-lighting row in every state and shows the failure reason with Retry", async () => {
  setup(world({ state: "failed", error: "Prompt was flagged" }), [
    { id: "job-9", kind: "world", objectId: "w1", status: "failed", supersededBy: null, progress: 0, error: "Prompt was flagged" },
  ]);
  expect(screen.getByRole("note").textContent).toBe(BAKED_LIGHTING);
  expect((await screen.findByRole("alert")).textContent).toContain("Prompt was flagged");
  await screen.findByText("Retry");
});

it("after generation shows points and size, toggles the collider and edits the clip box in metres", () => {
  const { edits } = setup(
    world({
      state: "succeeded",
      pointCount: 500_000,
      byteSize: 12 * 1024 * 1024,
      splatKey: "users/u/worlds/w1/j/splat.spz",
      splatFormat: "spz",
      colliderKey: "users/u/worlds/w1/j/collider.glb",
      clip: { centre: { x: 0, y: 6, z: 0 }, size: { width: 30, depth: 20, height: 12 } },
    }),
  );
  expect(screen.getByRole("note").textContent).toBe(BAKED_LIGHTING);
  expect(screen.getByText("500,000")).toBeTruthy();
  expect(screen.getByText("12.0 MB")).toBeTruthy();
  expect(screen.getByText("30.0 m × 20.0 m × 12.0 m")).toBeTruthy();
  fireEvent.click(screen.getByLabelText("Show collider"));
  expect(edits.at(-1)).toMatchObject({ type: "set params", id: "w1", params: { showCollider: true } });
  const width = screen.getByLabelText("Clip width");
  fireEvent.change(width, { target: { value: "40" } });
  fireEvent.blur(width);
  expect(edits.at(-1)).toMatchObject({ params: { clip: { size: { width: 40, depth: 20, height: 12 } } } });
});

it("Scan upload refuses a file over the limit with the limit in the message", async () => {
  setup(world());
  fireEvent.click(screen.getByRole("radio", { name: "Scan upload" }));
  const file = new File(["x"], "lounge.ply");
  Object.defineProperty(file, "size", { value: MAX_SPLAT_BYTES + 1 });
  fireEvent.change(screen.getByLabelText("Splat file"), { target: { files: [file] } });
  expect((await screen.findByRole("alert")).textContent).toContain("Splat files can be at most 100 MB");
  expect(screen.getByText("Checking file")).toBeTruthy();
});

it("Scan upload runs named stages and ends in a result card with capture date and location", async () => {
  const { posts } = setup(world());
  class FakeXhr {
    status = 201;
    responseText = JSON.stringify({ key: "users/u/worlds/scans/scan_1.spz", size: 3 });
    upload: { onprogress?: (e: { lengthComputable: boolean; loaded: number; total: number }) => void } = {};
    onload?: () => void;
    onerror?: () => void;
    withCredentials = false;
    open() {}
    setRequestHeader() {}
    send() {
      this.upload.onprogress?.({ lengthComputable: true, loaded: 3, total: 3 });
      setTimeout(() => this.onload?.(), 0);
    }
  }
  vi.stubGlobal("XMLHttpRequest", FakeXhr);
  fireEvent.click(screen.getByRole("radio", { name: "Scan upload" }));
  fireEvent.change(screen.getByLabelText("Capture date"), { target: { value: "2026-11-30" } });
  fireEvent.change(screen.getByLabelText("Location"), { target: { value: "Rooftop, Lisbon" } });
  fireEvent.change(screen.getByLabelText("Splat file"), { target: { files: [new File(["abc"], "terrace.spz")] } });
  const card = await screen.findByLabelText("Scan result");
  expect(card.textContent).toContain("Captured 2026-11-30");
  expect(card.textContent).toContain("Rooftop, Lisbon");
  expect(posts.at(-1)).toEqual({
    url: "/api/scenes/scene/worlds/scans",
    body: { key: "users/u/worlds/scans/scan_1.spz", worldId: "w1", name: "City at dusk", capturedAt: "2026-11-30", location: "Rooftop, Lisbon" },
  });
  expect(screen.getByLabelText("Upload stages").textContent).toBe("Checking fileUploading splatAdding to sceneDone");
});

it("lists worlds in the World group with the provenance tag, an eye toggle and + World", () => {
  const add = vi.fn();
  render(
    <Outliner scene={sceneWith(world())} selected={[]} onSelect={() => {}} onEdit={() => {}} disabled={false} onAddWorld={add} />,
  );
  expect(screen.getByText("visual only")).toBeTruthy();
  expect(screen.getByLabelText("Hide City at dusk")).toBeTruthy();
  fireEvent.click(screen.getByText("+ World"));
  expect(add).toHaveBeenCalled();
});
