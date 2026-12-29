import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, expect, it, vi } from "vitest";
import type { Scene } from "@shared/scene";
import { FromImage } from "./from-image";

const scene = { id: "scene", revision: 1, objects: [], settings: {}, bounds: { width: 10, depth: 10, height: 4 } } as unknown as Scene;
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  sessionStorage.clear();
});
const layout = { status: "succeeded", error: null, objects: [{ sourceId: "box", objectId: "img", name: "Box", size: { width: 1, depth: 1, height: 1 }, confidence: null, asset: null, state: "ok", violations: [] }] };
const running = { status: "running", error: null, objects: [] };
const show = (id = "scene") => render(<QueryClientProvider client={new QueryClient()}><FromImage scene={{ ...scene, id }} /></QueryClientProvider>);
const begin = async () => {
  await screen.findByText("Estimate · 16 credits");
  fireEvent.click(screen.getByText("Make blockout"));
};

function mount(handler: (url: string, init?: RequestInit) => Response) {
  const calls: string[] = [];
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
    calls.push(`${init?.method ?? "GET"} ${url}`);
    if (url === "/api/assets") return new Response(JSON.stringify({ key: "users/u/a.png" }), { status: 201 });
    if (url.endsWith("/estimate")) return new Response(JSON.stringify({ configured: true, provider: "sam3d", price: { credits: 16, minutes: 5 }, unit: "credits" }));
    if (url === "/api/scenes/scene/image-layouts") return new Response(JSON.stringify({ jobId: "job-1" }), { status: 202 });
    return handler(url, init);
  }));
  render(<QueryClientProvider client={new QueryClient()}><FromImage scene={scene} /></QueryClientProvider>);
  fireEvent.change(screen.getByLabelText("Reference image"), {
    target: { files: [new File([new Uint8Array([1])], "a.png", { type: "image/png" })] },
  });
  return calls;
}

it("marks reconstructed objects as carrying a 3D mesh", async () => {
  mount(() =>
    new Response(JSON.stringify({
      status: "succeeded",
      error: null,
      objects: [
        { sourceId: "chair-1", objectId: "img-1", name: "Chair", size: { width: 0.5, depth: 0.5, height: 0.9 }, confidence: 0.9, asset: "users/u/layouts/job-1/chair-1.glb", state: "ok", violations: [] },
        { sourceId: "box", objectId: "img-2", name: "Box", size: { width: 1, depth: 1, height: 1 }, confidence: null, asset: null, state: "ok", violations: [] },
      ],
    })),
  );
  await screen.findByText("Estimate · 16 credits");
  fireEvent.click(screen.getByText("Make blockout"));
  expect(await screen.findByTestId("mesh-chair-1")).toBeTruthy();
  expect(screen.queryByTestId("mesh-box")).toBeNull();
});

it("cancels a running layout job", async () => {
  const calls = mount((url) =>
    url.endsWith("/cancel")
      ? new Response(JSON.stringify({ cancelled: true }))
      : new Response(JSON.stringify({ status: "running", error: null, objects: [] })),
  );
  await screen.findByText("Estimate · 16 credits");
  fireEvent.click(screen.getByText("Make blockout"));
  fireEvent.click(await screen.findByText("Cancel job"));
  await waitFor(() => expect(screen.getByRole("alert").textContent).toMatch(/Cancelled/));
  expect(calls).toContain("POST /api/scenes/scene/image-layouts/job-1/cancel");
});

it.each(["cancelled", "blocked", "interrupted"])("#159: a %s layout is final: polling stops and the reason shows", async (status) => {
  const calls = mount(() => Response.json({ status, error: "Stopped by the owner", objects: [] }));
  await screen.findByText("Estimate · 16 credits");
  fireEvent.click(screen.getByText("Make blockout"));
  expect((await screen.findByRole("alert")).textContent).toContain("Stopped by the owner");
  expect(screen.queryByText("Cancel job")).toBeNull();
  await new Promise((done) => setTimeout(done, 2200)); // one poll interval
  expect(calls.filter((c) => c.startsWith("GET /api/scenes/scene/image-layouts/job-1"))).toHaveLength(1);
});

it("#159: a reload, or leaving the panel, picks the same job up again and starts no second one", async () => {
  let answer: object = running;
  const calls = mount(() => Response.json(answer));
  await begin();
  await screen.findByText("Cancel job");
  cleanup();
  await new Promise((done) => setTimeout(done, 2200));
  const checks = () => calls.filter((c) => c === "GET /api/scenes/scene/image-layouts/job-1").length;
  expect(checks()).toBe(1); // a closed panel asks nothing
  answer = layout;
  show();
  expect(await screen.findByText("Apply 1")).toBeTruthy();
  cleanup();
  show(); // a finished layout is still there
  fireEvent.click(await screen.findByText("Discard"));
  cleanup();
  show();
  expect(screen.queryByText(/Reading the image/)).toBeNull();
  expect(calls.filter((c) => c === "POST /api/scenes/scene/image-layouts")).toHaveLength(1);
});

it("#159: a job of one scene never shows in another", async () => {
  mount(() => Response.json(layout));
  await begin();
  await screen.findByText("Apply 1");
  cleanup();
  const view = show("other");
  expect(screen.queryByText("Apply 1")).toBeNull();
  view.rerender(<QueryClientProvider client={new QueryClient()}><FromImage scene={scene} /></QueryClientProvider>);
  expect(await screen.findByText("Apply 1")).toBeTruthy();
});

it("#159: a layout that finished before the cancel arrived is shown, not replaced by an error", async () => {
  let done = false;
  mount((url) => {
    if (!url.endsWith("/cancel")) return Response.json(done ? layout : running);
    done = true;
    return Response.json({ error: "Only a queued or running layout job can be cancelled" }, { status: 409 });
  });
  await begin();
  fireEvent.click(await screen.findByText("Cancel job"));
  expect(await screen.findByText("Apply 1", {}, { timeout: 4000 })).toBeTruthy();
  expect(screen.queryByRole("alert")).toBeNull();
});

it("#159: a lost check keeps asking, and says so", async () => {
  let lost = true;
  mount(() => {
    if (lost) { lost = false; throw new TypeError("Failed to fetch"); }
    return Response.json(layout);
  });
  await begin();
  expect(await screen.findByText(/Still checking/)).toBeTruthy();
  expect(await screen.findByText("Apply 1", {}, { timeout: 7000 })).toBeTruthy();
}, 10_000);

it("#159: when the answer to starting is lost, it says the job may exist", async () => {
  const calls = mount(() => Response.json(running));
  const inner = fetch;
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
    if (url === "/api/scenes/scene/image-layouts") throw new TypeError("Failed to fetch");
    return inner(url, init);
  }));
  await begin();
  expect((await screen.findByRole("alert")).textContent).toContain("may have started");
  expect(calls.filter((c) => c.startsWith("GET /api/scenes/scene/image-layouts/job"))).toEqual([]);
});

it("sends the price that was shown with one id for the press (#1196)", async () => {
  mount(() => Response.json(running));
  await begin();
  await waitFor(() => {
    const sent = vi.mocked(fetch).mock.calls.find(([url]) => url === "/api/scenes/scene/image-layouts");
    expect(JSON.parse(String(sent?.[1]?.body))).toEqual({ assetKey: "users/u/a.png", operationId: expect.stringMatching(/^[A-Za-z0-9_-]{16,100}$/), prices: [{ credits: 16, provider: "sam3d" }] });
  });
});
