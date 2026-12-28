import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, expect, it, vi } from "vitest";
import { NATIVE_COMPOSITION_KEY } from "@shared/native/composition";
import type { Take } from "@shared/takes";
import { FrozenCells } from "./frozen-cells";

vi.mock("@/components/studio/viewport", () => ({ Viewport: () => <div data-testid="viewport" /> }));
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const take = { id: "t1", number: 1, sceneRevision: 4, snapshot: {
  id: "s", projectId: "p", title: "Hall", discipline: "stage", revision: 4, bounds: { width: 9, depth: 9, height: 9 }, objects: [],
  settings: { [NATIVE_COMPOSITION_KEY]: {} },
} } as unknown as Take;
const reply = (status: number, value: unknown) => new Response(JSON.stringify(value), { status, headers: { "Content-Type": "application/json" } });

it("names each object without a usable file, and freezes them as boxes only when asked", async () => {
  const sent: unknown[] = [];
  const objects = [{ objectId: "a", name: "Statue", reason: "missing" }, { objectId: "b", name: "Vase", reason: "outside-texture" }];
  vi.stubGlobal("fetch", vi.fn((_url: string, init?: RequestInit) => {
    if (init?.method !== "POST") return Promise.resolve(reply(404, {}));
    const body = init.body ? JSON.parse(init.body as string) as { proxies: string[] } : null;
    sent.push(body);
    return Promise.resolve(body
      ? reply(200, { digest: "d", manifest: { definitions: [], composition: { definitions: [] }, scene: { objects: [
        { name: "Statue", fidelity: "proxy" }, { name: "Vase", fidelity: "proxy" }, { name: "Plinth", fidelity: "authored" }] } } })
      : reply(422, { error: "no", details: { reason: "frozen_files", objects } }));
  }));
  render(<QueryClientProvider client={new QueryClient()}><FrozenCells take={take} /></QueryClientProvider>);
  const details = screen.getByText("Preview frozen cells").closest("details")!;
  details.open = true;
  fireEvent(details, new Event("toggle"));
  expect((await screen.findByRole("status")).textContent).toContain("Preparing");
  expect(await screen.findByText("Statue: file is missing")).toBeTruthy();
  expect(screen.getByText("Vase: needs a texture that is not in its file")).toBeTruthy();
  expect(sent).toEqual([null]);
  fireEvent.click(screen.getByRole("button", { name: "Freeze these as boxes" }));
  expect((await screen.findByText("Frozen as boxes, without their files · 2")).nextElementSibling!.textContent).toBe("Statue, Vase");
  expect(screen.getByText("Sizes and settings kept, no file needed · 1").nextElementSibling!.textContent).toBe("Plinth");
  expect(screen.queryByText(/^Files kept/)).toBeNull();
  expect(screen.queryByTestId("viewport")).toBeNull();
  expect(sent).toEqual([null, { proxies: ["a", "b"] }]);
});

it("shows what a take without native parts keeps, and nothing for an empty scene", async () => {
  const objects = Array.from({ length: 8 }, (_, i) => ({ name: `Chair ${i + 1}`, fidelity: "file" }));
  vi.stubGlobal("fetch", vi.fn(() => Promise.resolve(reply(200, { digest: "d", manifest: {
    definitions: [], composition: { definitions: [] }, scene: { objects }, score: { version: 2 },
    cameraLighting: { cameras: [{ name: "Wide" }], fixtures: [{ name: "Key" }], positions: [] } } }))));
  const plain = { ...take, snapshot: { ...take.snapshot!, settings: {}, objects: [{}] } } as unknown as Take;
  const view = render(<QueryClientProvider client={new QueryClient()}><FrozenCells take={plain} /></QueryClientProvider>);
  const details = screen.getByText("What this take keeps").closest("details")!;
  details.open = true;
  fireEvent(details, new Event("toggle"));
  expect((await screen.findByText("Files kept · 9")).nextElementSibling!.textContent)
    .toBe("Chair 1, Chair 2, Chair 3, Chair 4, Chair 5, Chair 6 and 3 more");
  expect(screen.getByText("Sizes and settings kept, no file needed · 2").nextElementSibling!.textContent).toBe("Wide, Key");
  expect(screen.getByText("This take cannot change. Looking at it does not change your scene.")).toBeTruthy();
  view.rerender(<QueryClientProvider client={new QueryClient()}>
    <FrozenCells take={{ ...plain, snapshot: { ...plain.snapshot!, objects: [] } }} /></QueryClientProvider>);
  expect(screen.queryByText("What this take keeps")).toBeNull();
});
