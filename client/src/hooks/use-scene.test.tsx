import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, expect, it, vi } from "vitest";
import type { Scene } from "@shared/scene";
import { getQueryFn } from "@/lib/queryClient";
import { useScene } from "./use-scene";

const scene = (id: string): Scene => ({ id, projectId: "project", title: id, discipline: "stage", revision: 1,
  bounds: { width: 24, height: 12, depth: 18 }, settings: {}, objects: [] });
class Socket {
  static instances: Socket[] = [];
  onopen?: () => void; onclose?: () => void; onerror?: () => void;
  onmessage?: (event: { data: string }) => void;
  constructor() { Socket.instances.push(this); }
  close() {}
}
afterEach(() => { cleanup(); vi.unstubAllGlobals(); Socket.instances = []; });
function setup() {
  vi.stubGlobal("WebSocket", Socket);
  const client = new QueryClient({ defaultOptions: { queries: { queryFn: getQueryFn({ on401: "throw" }), retry: false, staleTime: Infinity } } });
  const wrapper = ({ children }: { children: React.ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>;
  return { client, wrapper };
}

it("cancels an in-flight snapshot before applying an optimistic edit", async () => {
  const { client, wrapper } = setup();
  const initial = scene("a");
  client.setQueryData(["/api/scenes", "a"], initial);
  let signal: AbortSignal | undefined;
  let accept!: (response: Response) => void;
  vi.stubGlobal("fetch", vi.fn((_url: string, init?: RequestInit) => {
    if (init?.method === "POST") return new Promise<Response>((resolve) => { accept = resolve; });
    signal = init?.signal ?? undefined;
    if (!signal?.aborted && !accept) return new Promise<Response>((_resolve, reject) => {
      signal?.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")));
    });
    return Promise.resolve(Response.json({ ...initial, revision: 2 }));
  }));
  const { result } = renderHook(() => useScene("a"), { wrapper });
  act(() => { void client.invalidateQueries({ queryKey: ["/api/scenes", "a"] }); });
  await waitFor(() => expect(signal).toBeTruthy());
  const inflight = signal!;
  let edit!: Promise<void>;
  act(() => { edit = result.current.edit([{ type: "set scene setting", key: "blockout", value: { structureLocked: false, centreLine: 1, settingLine: 0, northAngle: 0 } }]); });
  await waitFor(() => expect(accept).toBeTruthy());
  expect(inflight.aborted).toBe(true);
  await act(async () => { accept(Response.json({ ...initial, revision: 2 })); await edit; });
  expect(result.current.pending).toBe(false);
  client.clear();
});

it("does not block the next scene or leak an old edit failure into its console", async () => {
  const { client, wrapper } = setup();
  client.setQueryData(["/api/scenes", "a"], scene("a"));
  client.setQueryData(["/api/scenes", "b"], scene("b"));
  let finishA!: (response: Response) => void;
  vi.stubGlobal("fetch", vi.fn((url: string, init?: RequestInit) => {
    if (init?.method === "POST" && url.includes("/a/")) return new Promise<Response>((resolve) => { finishA = resolve; });
    return Promise.resolve(Response.json(scene(url.includes("/a") ? "a" : "b")));
  }));
  const { result, rerender } = renderHook(({ id }) => useScene(id), { initialProps: { id: "a" }, wrapper });
  let task!: Promise<void>;
  act(() => { task = result.current.edit([{ type: "set scene setting", key: "blockout", value: { structureLocked: false, centreLine: 0, settingLine: 0, northAngle: 0 } }]); });
  await waitFor(() => expect(result.current.pending).toBe(true));
  rerender({ id: "b" });
  expect(result.current.pending).toBe(false);
  await act(async () => { finishA(Response.json({ error: "Old edit refused" }, { status: 409 })); await task; });
  expect(result.current.entries).toEqual([]);
  expect(result.current.data?.id).toBe("b");
  client.clear();
});

it("refetches on reconnect and reconciles skipped revisions", async () => {
  const { client, wrapper } = setup();
  client.setQueryData(["/api/scenes", "a"], scene("a"));
  const fetcher = vi.fn(async () => Response.json({ ...scene("a"), revision: 4 }));
  vi.stubGlobal("fetch", fetcher);
  const { result } = renderHook(() => useScene("a"), { wrapper });
  act(() => Socket.instances[0].onopen?.());
  await waitFor(() => expect(result.current.data?.revision).toBe(4));
  act(() => Socket.instances[0].onclose?.());
  expect(result.current.connection).toBe("reconnecting");
  await waitFor(() => expect(Socket.instances).toHaveLength(2), { timeout: 2500 });
  fetcher.mockResolvedValue(Response.json({ ...scene("a"), revision: 6 }));
  act(() => Socket.instances[1].onopen?.());
  await waitFor(() => expect(result.current.data?.revision).toBe(6));
  fetcher.mockResolvedValue(Response.json({ ...scene("a"), revision: 9 }));
  act(() => Socket.instances[1].onmessage?.({ data: JSON.stringify({ revision: 9, ops: [], provenance: {} }) }));
  await waitFor(() => expect(result.current.data?.revision).toBe(9));
  client.clear();
});

it("recovers the committed snapshot when the HTTP acknowledgement is lost", async () => {
  const { client, wrapper } = setup();
  client.setQueryData(["/api/scenes", "a"], scene("a"));
  vi.stubGlobal("fetch", vi.fn(async (_url: string, init?: RequestInit) => {
    if (init?.method === "POST") throw new TypeError("Connection interrupted");
    return Response.json({ ...scene("a"), revision: 2, title: "Saved remotely" });
  }));
  const { result } = renderHook(() => useScene("a"), { wrapper });
  await act(async () => { await result.current.edit([{ type: "set scene setting", key: "blockout", value: { structureLocked: false, centreLine: 0, settingLine: 0, northAngle: 0 } }]); });
  expect(result.current.data?.revision).toBe(2);
  expect(result.current.data?.title).toBe("Saved remotely");
  expect(result.current.entries[0]).toMatchObject({ failed: true, message: "Connection interrupted" });
  expect(result.current.pending).toBe(false);
  client.clear();
});

it("keeps a newer socket revision when an older reconnect snapshot finishes later", async () => {
  const { client, wrapper } = setup();
  const initial = scene("a");
  client.setQueryData(["/api/scenes", "a"], initial);
  let finish!: (response: Response) => void;
  vi.stubGlobal("fetch", vi.fn(() => new Promise<Response>((resolve) => { finish = resolve; })));
  const { result } = renderHook(() => useScene("a"), { wrapper });
  act(() => Socket.instances[0].onopen?.());
  await waitFor(() => expect(finish).toBeTruthy());
  act(() => Socket.instances[0].onmessage?.({ data: JSON.stringify({ revision: 2, ops: [{ type: "set scene setting", key: "blockout", value: { structureLocked: false, centreLine: 1, settingLine: 0, northAngle: 0 } }], provenance: {} }) }));
  await waitFor(() => expect(result.current.data?.revision).toBe(2));
  await act(async () => { finish(Response.json(initial)); });
  await waitFor(() => expect(result.current.isFetching).toBe(false));
  expect(result.current.data?.revision).toBe(2);
  expect(result.current.data?.settings.blockout).toMatchObject({ centreLine: 1 });
  client.clear();
});
