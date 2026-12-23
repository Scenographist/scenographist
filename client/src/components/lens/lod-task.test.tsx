import { afterEach, expect, it, vi } from "vitest";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { Scene, SceneObject } from "@shared/scene";
import type { WebGLRenderer } from "three";
import { viewportBridge } from "../studio/viewport-bridge";
import { useLodTask } from "./lod-task";

const mocks = vi.hoisted(() => ({
  optimize: vi.fn(),
  upload: vi.fn(),
  request: vi.fn(),
}));
vi.mock("@/lib/lod-optimize", () => ({ optimizeLods: mocks.optimize }));
vi.mock("./common", () => ({
  assetUrl: (k: string) => `/api/assets/${k}`,
  uploadBlob: mocks.upload,
}));
vi.mock("@/lib/queryClient", () => ({ apiRequest: mocks.request }));
afterEach(() => {
  cleanup();
  vi.resetAllMocks();
});
const object = { id: "a", asset: "users/u/source.glb" } as SceneObject;
const scene = {
  id: "s",
  revision: 2,
  objects: [object],
  settings: {},
} as Scene;
const output = () => ({
  source: { triangles: 100 },
  sourceBytes: 100,
  fetchMs: 1,
  decodeMs: 2,
  levels: [1, 2, 3].map((level) => ({
    level,
    target: 50,
    measured: { triangles: 60 },
    fileBytes: 8,
    error: 0,
    simplifyMs: 1,
    verifyMs: 1,
    data: new ArrayBuffer(8),
  })),
});
function setup() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const wrapper = ({ children }: { children: React.ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  const hook = renderHook(({ scene }) => useLodTask(scene), {
    wrapper,
    initialProps: { scene },
  });
  const unregister = viewportBridge.registerRenderer({} as WebGLRenderer);
  return { ...hook, client, unregister };
}
it("attaches only verified files against the captured revision and drops binary UI state", async () => {
  mocks.optimize.mockResolvedValue(output());
  mocks.upload.mockResolvedValue("users/u/lod.glb");
  mocks.request.mockResolvedValue(
    new Response(JSON.stringify({ ...scene, revision: 3 })),
  );
  const h = setup();
  await act(() => h.result.current.start(object));
  expect(mocks.upload).toHaveBeenCalledTimes(3);
  const body = mocks.request.mock.calls[0][2];
  expect(body.baseRevision).toBe(2);
  expect(body.ops[0].value.lodSources).toEqual({ a: object.asset });
  expect(h.result.current.report?.levels[0]).not.toHaveProperty("data");
  expect(h.client.getQueryData(["/api/scenes", "s"])).toMatchObject({
    revision: 3,
  });
  h.unregister();
});
it.each(["cancel", "revision", "scene"])(
  "discards late generation after %s and releases the busy state",
  async (reason) => {
    let finish!: (v: unknown) => void;
    mocks.optimize.mockImplementation(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    const h = setup();
    let running!: Promise<void>;
    act(() => {
      running = h.result.current.start(object);
    });
    await waitFor(() => expect(mocks.optimize).toHaveBeenCalled());
    const signal = mocks.optimize.mock.calls[0][2] as AbortSignal;
    if (reason === "cancel") act(() => h.result.current.cancel());
    else
      h.rerender({
        scene: {
          ...scene,
          id: reason === "scene" ? "other" : "s",
          revision: 3,
        },
      });
    expect(signal.aborted).toBe(true);
    await act(async () => {
      finish(output());
      await running;
    });
    expect(mocks.upload).not.toHaveBeenCalled();
    expect(mocks.request).not.toHaveBeenCalled();
    expect(h.result.current.busy).toBeNull();
    h.unregister();
  },
);
it("reports a rejected revision commit without claiming saved results", async () => {
  mocks.optimize.mockResolvedValue(output());
  mocks.upload.mockResolvedValue("users/u/lod.glb");
  mocks.request.mockRejectedValue(new Error("Scene revision conflict"));
  const h = setup();
  await act(() => h.result.current.start(object));
  expect(h.result.current.error).toContain("revision conflict");
  expect(h.result.current.report).toBeNull();
  h.unregister();
});
it("retains results when its live acknowledgement arrives before HTTP and never rolls back a newer revision", async () => {
  mocks.optimize.mockResolvedValue(output());
  mocks.upload.mockResolvedValue("users/u/lod.glb");
  let acknowledge!: (v: Response) => void;
  mocks.request.mockImplementation(
    () =>
      new Promise((resolve) => {
        acknowledge = resolve;
      }),
  );
  const h = setup();
  let running!: Promise<void>;
  act(() => {
    running = h.result.current.start(object);
  });
  await waitFor(() => expect(mocks.request).toHaveBeenCalled());
  h.rerender({ scene: { ...scene, revision: 3 } });
  expect(h.result.current.busy).toBe("a");
  h.client.setQueryData(["/api/scenes", "s"], { ...scene, revision: 4 });
  await act(async () => {
    acknowledge(new Response(JSON.stringify({ ...scene, revision: 3 })));
    await running;
  });
  expect(h.result.current.report?.objectId).toBe("a");
  expect(h.result.current.busy).toBeNull();
  expect(h.client.getQueryData(["/api/scenes", "s"])).toMatchObject({
    revision: 4,
  });
  h.unregister();
});
