import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, expect, it, vi } from "vitest";
import type { Scene } from "@shared/scene";
import { FromImage } from "./from-image";

const scene = { id: "scene", revision: 1, objects: [], settings: {}, bounds: { width: 10, depth: 10, height: 4 } } as unknown as Scene;
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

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
