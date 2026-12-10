import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, expect, it, vi } from "vitest";
import type { Scene } from "@shared/scene";
import { FromImage } from "./from-image";

// #31 app side on a workspace with no image-to-layout host: the estimate and
// the start refusal are the Worker's real shapes (image-layout.test.ts). The
// panel says why, that nothing ran or was charged, and never polls a job.
const scene = { id: "scene", revision: 1, objects: [], settings: {}, bounds: { width: 10, depth: 10, height: 4 } } as unknown as Scene;
const refusal = "Image layout is not configured: no image-to-layout host is set up for this workspace";
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it("names an unavailable reconstruction host, states nothing ran or was charged, and starts no job", async () => {
  const calls: string[] = [];
  vi.stubGlobal("URL", Object.assign(URL, { createObjectURL: () => "blob:x" }));
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
    calls.push(`${init?.method ?? "GET"} ${url}`);
    if (url === "/api/assets") return new Response(JSON.stringify({ key: "users/u/a.png" }), { status: 201 });
    if (url.endsWith("/estimate")) return new Response(JSON.stringify({ configured: false, price: null }));
    if (url === "/api/scenes/scene/image-layouts") return new Response(JSON.stringify({ error: refusal }), { status: 503 });
    return new Response("{}", { status: 500 });
  }));
  render(<QueryClientProvider client={new QueryClient()}><FromImage scene={scene} /></QueryClientProvider>);
  fireEvent.change(screen.getByLabelText("Reference image"), {
    target: { files: [new File([new Uint8Array([1])], "a.png", { type: "image/png" })] },
  });
  fireEvent.click(await screen.findByText("Make blockout"));
  expect((await screen.findByText(new RegExp(refusal))).textContent).toBe(`${refusal}. Nothing was run and nothing was charged.`);
  expect(screen.queryByText("Reading the image into objects…")).toBeNull();
  expect(calls.filter((c) => c.includes("/image-layouts/"))).toEqual(["GET /api/scenes/scene/image-layouts/estimate"]);
  expect(calls.filter((c) => c.startsWith("POST /api/scenes/scene/image-layouts"))).toHaveLength(1);
});
