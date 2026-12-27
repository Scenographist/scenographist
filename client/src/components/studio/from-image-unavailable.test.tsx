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
const ready = { configured: true, provider: "sam3d", price: { credits: 16, minutes: 5 }, unit: "credits" };
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function mount(estimate: object, start: () => Response, file = new File([new Uint8Array([1])], "a.png", { type: "image/png" })) {
  const calls: string[] = [];
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
    calls.push(`${init?.method ?? "GET"} ${url}`);
    if (url === "/api/assets") return new Response(JSON.stringify({ key: "users/u/a.png" }), { status: 201 });
    if (url.endsWith("/estimate")) return new Response(JSON.stringify(estimate));
    if (url === "/api/scenes/scene/image-layouts") return start();
    return new Response("{}", { status: 500 });
  }));
  render(<QueryClientProvider client={new QueryClient()}><FromImage scene={scene} /></QueryClientProvider>);
  fireEvent.change(screen.getByLabelText("Reference image"), { target: { files: [file] } });
  return calls;
}

it("names an unavailable reconstruction host and starts nothing without a price", async () => {
  const calls = mount({ configured: false, price: null }, () => new Response(JSON.stringify({ error: refusal }), { status: 503 }));
  // The cost line names the missing host, not a missing price.
  expect((await screen.findByText(/^Estimate unavailable/)).textContent).toBe("Estimate unavailable · no image-to-layout host is set up");
  const start = screen.getByRole<HTMLButtonElement>("button", { name: "Make blockout" });
  expect(start.disabled).toBe(true);
  fireEvent.click(start);
  expect(calls.filter((c) => c.startsWith("POST /api/scenes/scene/image-layouts"))).toEqual([]);
  // The picture is kept, and the price can be read again.
  fireEvent.click(screen.getByRole("button", { name: "Check the price again" }));
  await screen.findByText(/^Estimate unavailable/);
  expect(screen.getByAltText("Reference")).toBeTruthy();
  expect(calls.filter((c) => c.endsWith("/image-layouts/estimate"))).toHaveLength(2);
});

it("states that nothing ran or was charged when the host went away after the price was read", async () => {
  const calls = mount(ready, () => new Response(JSON.stringify({ error: refusal }), { status: 503 }));
  await screen.findByText("Estimate · 16 credits");
  fireEvent.click(screen.getByText("Make blockout"));
  expect((await screen.findByText(new RegExp(refusal))).textContent).toBe(`${refusal}. Nothing was run and nothing was charged.`);
  expect(screen.queryByText("Reading the image into objects…")).toBeNull();
  expect(calls.filter((c) => c.startsWith("POST /api/scenes/scene/image-layouts"))).toHaveLength(1);
});

it("keeps the picture when the price changed, and asks for the new price", async () => {
  mount(ready, () => Response.json({ error: "The price changed. Check it and confirm again.", details: { reason: "price_changed", credits: 16 } }, { status: 409 }));
  await screen.findByText("Estimate · 16 credits");
  fireEvent.click(screen.getByText("Make blockout"));
  expect((await screen.findByRole("alert")).textContent).toContain("The price changed");
  await screen.findByText("Estimate · 16 credits");
  expect(screen.getByAltText("Reference")).toBeTruthy();
  expect(screen.getByRole<HTMLButtonElement>("button", { name: "Make blockout" }).disabled).toBe(false);
});

it("shows a ready host's quote and an unpriced host differently from a missing host", async () => {
  mount(ready, () => new Response("{}", { status: 500 }));
  expect((await screen.findByText(/^Estimate/)).textContent).toBe("Estimate · 16 credits");
  cleanup();
  mount({ configured: true, provider: "sam3d", price: null, unit: "credits" }, () => new Response("{}", { status: 500 }));
  expect((await screen.findByText(/^Estimate/)).textContent).toBe("Estimate unavailable · no price configured");
});

it("an accepted-format image the host refuses gets the ordinary reason, without the not-configured wording or a job", async () => {
  const tooLarge = "SAM 3D reference images can be at most 20 MB";
  const calls = mount(ready, () => new Response(JSON.stringify({ error: tooLarge }), { status: 413 }));
  await screen.findByText("Estimate · 16 credits");
  fireEvent.click(screen.getByText("Make blockout"));
  expect((await screen.findByText(tooLarge)).textContent).toBe(tooLarge);
  expect(screen.queryByText(/Nothing was run/)).toBeNull();
  expect(calls.filter((c) => /image-layouts\/job|image-layouts\/[^e]/.test(c))).toEqual([]);
});

it("an unsupported file type is refused before any upload", async () => {
  const calls = mount(ready, () => new Response("{}", { status: 500 }), new File([new Uint8Array([1])], "a.gif", { type: "image/gif" }));
  expect((await screen.findByText("Use a PNG, JPEG or WebP image.")).textContent).toBe("Use a PNG, JPEG or WebP image.");
  expect(calls).toEqual([]);
});
