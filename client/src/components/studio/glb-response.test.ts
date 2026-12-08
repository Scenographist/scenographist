import { expect, it } from "vitest";
import { glbResponse, MAX_STUDIO_GLB_BYTES } from "./glb-response";
it("bounds streamed decompressed bytes even without a content length", async () => {
  let cancelled = false;
  const response = new Response(
    new ReadableStream({
      start(c) {
        c.enqueue(new Uint8Array(MAX_STUDIO_GLB_BYTES));
        c.enqueue(new Uint8Array(1));
      },
      cancel() {
        cancelled = true;
      },
    }),
  );
  await expect(glbResponse(response)).rejects.toThrow("50 MiB");
  expect(cancelled).toBe(true);
});
it("checks status/declared size and collects valid chunks exactly", async () => {
  await expect(
    glbResponse(new Response(null, { status: 404 })),
  ).rejects.toThrow("HTTP 404");
  await expect(
    glbResponse(
      new Response(null, {
        headers: { "Content-Length": String(MAX_STUDIO_GLB_BYTES + 1) },
      }),
    ),
  ).rejects.toThrow("50 MiB");
  const result = await glbResponse(new Response(new Uint8Array([1, 2, 3])));
  expect(Array.from(new Uint8Array(result))).toEqual([1, 2, 3]);
});
