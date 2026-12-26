import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, expect, it, vi } from "vitest";
import type { Scene } from "@shared/scene";
import { IMAGE_LAYOUT_NOTICE } from "@shared/image-layout";
import { useShortcuts } from "@/lib/shortcuts";
import { FromImage } from "./from-image";

const scene = { id: "scene", revision: 1, objects: [], settings: {}, bounds: { width: 10, depth: 10, height: 4 } } as unknown as Scene;
const png = () => new File([new Uint8Array([1])], "a.png", { type: "image/png" });
afterEach(() => { cleanup(); vi.unstubAllGlobals(); sessionStorage.clear(); });

function mount(job: () => object = () => ({ status: "running", error: null, objects: [] })) {
  vi.stubGlobal("fetch", vi.fn(async (url: string) => {
    if (url === "/api/assets") return Response.json({ key: "users/u/a.png" });
    if (url.endsWith("/estimate")) return Response.json({ configured: true, price: { credits: 16, minutes: 5 }, unit: "credits" });
    if (url.endsWith("/image-layouts")) return Response.json({ jobId: "job-1" });
    return Response.json(job());
  }));
  render(<QueryClientProvider client={new QueryClient()}><FromImage scene={scene} /></QueryClientProvider>);
}
const row = () => screen.queryByRole("button", { name: "From image" });
// By role, so content inside a hidden part does not count as shown.
const heading = () => screen.getByRole("heading", { level: 2, name: "From image" });
const shown = (text: string | RegExp) => !screen.getByText(text).closest("[hidden]");
const choose = () => fireEvent.change(screen.getByLabelText("Reference image"), { target: { files: [png()] } });

it("starts as one named, folded row under its heading and opens to the notice and the drop zone", () => {
  mount();
  expect(heading().contains(row())).toBe(true);
  expect(row()!.getAttribute("aria-expanded")).toBe("false");
  expect(shown(IMAGE_LAYOUT_NOTICE)).toBe(false);
  expect(shown(/Drop one reference image/)).toBe(false);
  fireEvent.click(row()!);
  expect(row()!.getAttribute("aria-expanded")).toBe("true");
  expect(document.getElementById(row()!.getAttribute("aria-controls")!)!.contains(screen.getByLabelText("Reference image"))).toBe(true);
  expect(shown(IMAGE_LAYOUT_NOTICE)).toBe(true);
  expect(shown(/Drop one reference image/)).toBe(true);
  fireEvent.click(row()!);
  expect(shown(IMAGE_LAYOUT_NOTICE)).toBe(false);
});

it("opens and takes focus from its command", async () => {
  let commands: ReturnType<typeof useShortcuts> = [];
  function Probe() { commands = useShortcuts(); return null; }
  render(<Probe />);
  mount();
  act(() => commands.find((c) => c.id === "blockout-from-image")!.run());
  expect(row()!.getAttribute("aria-expanded")).toBe("true");
  await waitFor(() => expect(document.activeElement).toBe(row()));
});

it("takes an image dropped on the folded row", async () => {
  mount();
  expect(fireEvent.dragOver(row()!)).toBe(false); // the browser would open the file otherwise
  expect(fireEvent.drop(row()!, { dataTransfer: { files: [png()] } })).toBe(false);
  await screen.findByText("Estimate · 16 credits");
  expect(screen.getByAltText("Reference").getAttribute("src")).toMatch(/^\/api\/assets\//);
});

it("shows an upload in progress, which cannot be folded away, and a connection that fails", async () => {
  mount();
  let fail = (_: Error) => {};
  vi.stubGlobal("fetch", vi.fn(() => new Promise((_, reject) => { fail = reject; })));
  choose();
  expect(screen.getByRole("status").textContent).toBe("Uploading the image…");
  expect(row()).toBeNull();
  expect(shown(IMAGE_LAYOUT_NOTICE)).toBe(true);
  await act(async () => fail(new TypeError("Failed to fetch")));
  expect(screen.getByRole("alert").textContent).toContain("The upload did not finish");
  screen.getByRole("button", { name: "Start over" });
});

it("offers Start over when the upload's reply cannot be read", async () => {
  mount();
  vi.stubGlobal("fetch", vi.fn(async () => new Response("<html>", { status: 200 })));
  choose();
  expect((await screen.findByRole("alert")).textContent).toContain("The upload did not finish");
  screen.getByRole("button", { name: "Start over" });
});

it("never folds the confirm, working or result step, even if the row was folded", async () => {
  let done = false;
  mount(() => done
    ? { status: "succeeded", error: null, objects: [{ sourceId: "c", objectId: "i", name: "Chair", size: { width: 1, depth: 1, height: 1 }, confidence: null, state: "ok", violations: [] }] }
    : { status: "running", error: null, objects: [] });
  choose(); // the row is still folded here
  await screen.findByText("Estimate · 16 credits");
  const open = () => { expect(row()).toBeNull(); heading(); expect(shown(IMAGE_LAYOUT_NOTICE)).toBe(true); };
  open();
  done = true;
  fireEvent.click(screen.getByRole("button", { name: "Make blockout" }));
  screen.getByRole("status");
  open();
  await screen.findByRole("button", { name: "Apply 1" });
  open();
});

it("never folds a failure, and folds again only from the empty step", async () => {
  mount();
  fireEvent.change(screen.getByLabelText("Reference image"), { target: { files: [new File(["x"], "a.gif", { type: "image/gif" })] } });
  expect((await screen.findByRole("alert")).textContent).toContain("Use a PNG, JPEG or WebP image.");
  expect(row()).toBeNull();
  expect(shown(IMAGE_LAYOUT_NOTICE)).toBe(true);
  fireEvent.click(screen.getByRole("button", { name: "Start over" }));
  expect(row()!.getAttribute("aria-expanded")).toBe("false");
});
