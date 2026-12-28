import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, expect, it, vi } from "vitest";
import { NATIVE_COMPOSITION_KEY } from "@shared/native/composition";
import { PLAYBACK_SETTINGS_KEY } from "@shared/playback/score";
import type { Take } from "@shared/takes";
import { FrozenCells } from "./frozen-cells";

vi.mock("@/components/studio/viewport", () => ({ Viewport: () => <div data-testid="viewport" /> }));
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const take = { id: "t1", number: 1, sceneRevision: 4, snapshot: {
  id: "s", projectId: "p", title: "Hall", discipline: "stage", revision: 4, bounds: { width: 9, depth: 9, height: 9 }, objects: [],
  settings: { [NATIVE_COMPOSITION_KEY]: { instances: [{ definitionId: "frame" }] } },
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
        { id: "a", name: "Statue", fidelity: "proxy" }, { id: "b", name: "Vase", fidelity: "proxy" }, { id: "c", name: "Plinth", fidelity: "authored" }] } } })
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

const open = (over: object, manifest: object) => {
  vi.stubGlobal("fetch", vi.fn(() => Promise.resolve(reply(200, { digest: "d", manifest: { definitions: [], composition: { definitions: [] }, ...manifest } }))));
  render(<QueryClientProvider client={new QueryClient()}>
    <FrozenCells take={{ ...take, snapshot: { ...take.snapshot!, settings: {}, ...over } } as unknown as Take} /></QueryClientProvider>);
  const details = screen.queryByText("What this take keeps")?.closest("details");
  if (!details) return;
  details.open = true;
  fireEvent(details, new Event("toggle"));
};
const row = async (label: string) => (await screen.findByText(label)).nextElementSibling!.textContent;
const named = (id: string, name: string, over: object = {}) => ({ id, name, kind: "box", parentId: null, fidelity: "authored", ...over });

it("shows what a take without native parts keeps", async () => {
  const objects = Array.from({ length: 8 }, (_, i) => named(`c${i}`, `Chair ${i + 1}`, { fidelity: "file" }));
  open({ objects }, { scene: { objects }, score: { version: 2 }, cameraLighting: { cameras: [{ id: "w", name: "Wide" }], fixtures: [{ id: "k", name: "Key" }], positions: [] } });
  expect(await row("Files kept · 9")).toBe("Chair 1, Chair 2, Chair 3, Chair 4, Chair 5, Chair 6 and 3 more");
  expect(await row("Sizes and settings kept, no file needed · 2")).toBe("Wide, Key");
  expect(screen.getByText("This take cannot change. Looking at it does not change your scene.")).toBeTruthy();
  expect(screen.queryByText(/^Not in this/)).toBeNull();
});

it("does not count an unfinished world, a loose part or an outside source as kept", async () => {
  const objects = [named("w", "Hall", { kind: "world" }), named("s", "Beam", { kind: "source-element" }), named("m", "Statue", { fidelity: "file" }),
    named("p", "Arm", { kind: "part", parentId: "m" }), named("q", "Lid", { kind: "part", parentId: "gone" }), named("b", "Plinth")];
  open({ objects }, { scene: { objects } });
  expect(await row("Files kept · 2")).toBe("Statue, Arm");
  expect(await row("Sizes and settings kept, no file needed · 1")).toBe("Plinth");
  expect(await row("Only a record kept, the source is in another program · 1")).toBe("Beam");
  expect(await row("Not in this frozen take · 2")).toBe("Hall, Lid");
});

it("names the objects and the score that an older frozen take does not hold", async () => {
  open({ objects: [named("s", "Statue"), named("c", "Wide", { kind: "camera" })], settings: { [PLAYBACK_SETTINGS_KEY]: {} } }, {});
  expect(await row("Not in this frozen take · 3")).toBe("Statue, Wide, Playback score");
});

it("offers nothing for a take with nothing in it", () => {
  open({ objects: [] }, {});
  expect(document.querySelector("details")).toBeNull();
  open({ objects: [], settings: { [NATIVE_COMPOSITION_KEY]: { instances: [{ definitionId: null }] } } }, {});
  expect(document.querySelector("details")).toBeNull();
});
