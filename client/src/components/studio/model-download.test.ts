import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { downloadModel, HANDOVER_MS, STALLED_MS } from "./model-download";

/** A response whose body the test ends, and which fails when the request is cancelled. */
function slowFetch() {
  const requests: { url: string; signal: AbortSignal; finish: (bytes: number[]) => void; fail: () => void }[] = [];
  vi.stubGlobal("fetch", vi.fn((url: string, { signal }: { signal: AbortSignal }) => new Promise<Response>((resolve, reject) => {
    signal.addEventListener("abort", () => reject(new DOMException("stopped", "AbortError")));
    requests.push({ url, signal, finish: (bytes) => resolve(new Response(new Uint8Array(bytes))), fail: () => reject(new TypeError("offline")) });
  })));
  return requests;
}
beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });
const bytes = (data: ArrayBuffer) => Array.from(new Uint8Array(data));

it("hands a download on to the next view when the first one closes", async () => {
  const requests = slowFetch(), first = new AbortController(), second = new AbortController();
  const lost = downloadModel("/a.glb", first.signal);
  first.abort();
  await expect(lost).rejects.toMatchObject({ name: "AbortError" });
  const kept = downloadModel("/a.glb", second.signal);
  await vi.advanceTimersByTimeAsync(HANDOVER_MS * 4);
  expect(requests).toHaveLength(1);
  expect(requests[0].signal.aborted).toBe(false);
  requests[0].finish([1, 2, 3]);
  expect(bytes(await kept)).toEqual([1, 2, 3]);
});

it("stops a download nobody asks for again, and starts a new one later", async () => {
  const requests = slowFetch(), view = new AbortController();
  downloadModel("/b.glb", view.signal).catch(() => {});
  view.abort();
  await vi.advanceTimersByTimeAsync(HANDOVER_MS - 1);
  expect(requests[0].signal.aborted).toBe(false);
  await vi.advanceTimersByTimeAsync(1);
  expect(requests[0].signal.aborted).toBe(true);
  const again = downloadModel("/b.glb", new AbortController().signal);
  expect(requests).toHaveLength(2);
  requests[1].finish([4]);
  expect(bytes(await again)).toEqual([4]);
});

it("shares one download, and one view closing leaves the other's alone", async () => {
  const requests = slowFetch(), plan = new AbortController();
  const closed = downloadModel("/c.glb", plan.signal), open = downloadModel("/c.glb", new AbortController().signal);
  plan.abort();
  await expect(closed).rejects.toMatchObject({ name: "AbortError" });
  await vi.advanceTimersByTimeAsync(HANDOVER_MS * 4);
  requests[0].finish([5]);
  expect(bytes(await open)).toEqual([5]);
  expect(requests).toHaveLength(1);
});

it("starts a stalled download again for the next view, but not one that still brings bytes or has a view", async () => {
  const requests = slowFetch(), view = () => new AbortController();
  const stuck = view();
  downloadModel("/f.glb", stuck.signal).catch(() => {});
  await vi.advanceTimersByTimeAsync(STALLED_MS);
  stuck.abort();
  const again = downloadModel("/f.glb", view().signal);
  expect(requests).toHaveLength(2);
  expect(requests[0].signal.aborted).toBe(true);
  // Still waited for by one view: a second one shares it.
  await vi.advanceTimersByTimeAsync(STALLED_MS);
  const shared = downloadModel("/f.glb", view().signal);
  expect(requests).toHaveLength(2);
  requests[1].finish([8]);
  expect([bytes(await again), bytes(await shared)]).toEqual([[8], [8]]);

  // Slow, but alive: bytes came a moment ago.
  let body!: ReadableStreamDefaultController<Uint8Array>;
  const fetching = vi.fn(async () => new Response(new ReadableStream<Uint8Array>({ start(c) { body = c; } })));
  vi.stubGlobal("fetch", fetching);
  const slow = view();
  downloadModel("/g.glb", slow.signal).catch(() => {});
  await vi.advanceTimersByTimeAsync(STALLED_MS - 1);
  body.enqueue(new Uint8Array([1]));
  await vi.advanceTimersByTimeAsync(STALLED_MS - 1);
  slow.abort();
  const kept = downloadModel("/g.glb", view().signal);
  body.enqueue(new Uint8Array([2]));
  body.close();
  expect(bytes(await kept)).toEqual([1, 2]);
  expect(fetching).toHaveBeenCalledTimes(1);
});

it("keeps neither the bytes after use nor a failure", async () => {
  const requests = slowFetch(), signal = new AbortController().signal;
  const used = downloadModel("/d.glb", signal);
  requests[0].finish([6]);
  await used;
  const failed = downloadModel("/d.glb", signal);
  expect(requests).toHaveLength(2);
  requests[1].fail();
  await expect(failed).rejects.toThrow("offline");
  const retried = downloadModel("/d.glb", signal);
  expect(requests).toHaveLength(3);
  requests[2].finish([7]);
  expect(bytes(await retried)).toEqual([7]);
});

it("a view that is already closed starts no download", async () => {
  const requests = slowFetch(), view = new AbortController();
  view.abort();
  await expect(downloadModel("/e.glb", view.signal)).rejects.toMatchObject({ name: "AbortError" });
  expect(requests).toHaveLength(0);
});
