import { afterEach, expect, it, vi } from "vitest";
import {
  providerJson,
  SubmissionBusy,
  SubmissionUnknown,
  MAX_PROVIDER_JSON_BYTES,
} from "../lib/providerHttp";
afterEach(() => vi.restoreAllMocks());
const endpoint = "https://provider.example.test/tasks";
it("retries only explicit capacity rejection and preserves unknown submission outcomes", async () => {
  const mocked = vi.spyOn(globalThis, "fetch");
  for (const status of [429, 500, 503, 200]) {
    mocked.mockResolvedValueOnce(new Response("not JSON", { status }));
    await expect(
      providerJson(endpoint, { method: "POST" }),
    ).rejects.toBeInstanceOf(
      status === 429 ? SubmissionBusy : SubmissionUnknown,
    );
  }
  mocked.mockRejectedValueOnce(
    new Error("transport may have lost an accepted task"),
  );
  await expect(
    providerJson(endpoint, { method: "POST" }),
  ).rejects.toBeInstanceOf(SubmissionUnknown);
  mocked.mockResolvedValueOnce(new Response("denied", { status: 403 }));
  await expect(
    providerJson(endpoint, { method: "POST" }),
  ).rejects.toMatchObject({ status: 422 });
});
it("bounds chunked and declared JSON and cancels the stream on excess", async () => {
  let cancelled = false;
  vi.spyOn(globalThis, "fetch").mockResolvedValue(
    new Response(
      new ReadableStream<Uint8Array>({
        pull(controller) {
          controller.enqueue(new Uint8Array(64 * 1024));
        },
        cancel() {
          cancelled = true;
        },
      }),
    ),
  );
  await expect(providerJson(endpoint)).rejects.toMatchObject({ status: 502 });
  expect(cancelled).toBe(true);
  vi.mocked(fetch).mockResolvedValueOnce(
    new Response("{}", {
      headers: { "Content-Length": String(MAX_PROVIDER_JSON_BYTES + 1) },
    }),
  );
  await expect(
    providerJson(endpoint, { method: "POST" }),
  ).rejects.toBeInstanceOf(SubmissionUnknown);
});
it("bounds stalled fetch and stalled body independently, without trusting a mock transport to abort", async () => {
  const controller = new AbortController();
  vi.spyOn(AbortSignal, "timeout").mockReturnValue(controller.signal);
  vi.spyOn(globalThis, "fetch").mockImplementation(() => new Promise(() => {}));
  const pending = providerJson(endpoint, { method: "POST" });
  controller.abort();
  await expect(pending).rejects.toBeInstanceOf(SubmissionUnknown);
  const bodyAbort = new AbortController();
  vi.mocked(AbortSignal.timeout).mockReturnValue(bodyAbort.signal);
  let read!: () => void;
  const entered = new Promise<void>((r) => {
    read = r;
  });
  const stream = new ReadableStream({
    pull() {
      return new Promise(() => {});
    },
  });
  const response = new Response(stream);
  Object.defineProperty(response, "body", {
    get() {
      read();
      return stream;
    },
  });
  vi.mocked(fetch).mockResolvedValue(response);
  const body = providerJson(endpoint);
  await entered;
  bodyAbort.abort();
  await expect(body).rejects.toMatchObject({ status: 502 });
});
it("refuses redirects and invalid UTF-8, and sanitizes provider error bodies", async () => {
  const mock = vi
    .spyOn(globalThis, "fetch")
    .mockResolvedValue(new Response(new Uint8Array([0xff])));
  await expect(
    providerJson(endpoint, { method: "POST" }),
  ).rejects.toBeInstanceOf(SubmissionUnknown);
  expect(mock.mock.calls[0][1]).toMatchObject({
    redirect: "error",
    signal: expect.any(AbortSignal),
  });
  mock.mockResolvedValueOnce(new Response("secret=value", { status: 500 }));
  await expect(providerJson(endpoint)).rejects.toThrow(
    "The provider rejected the request.",
  );
});
