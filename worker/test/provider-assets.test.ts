import { env } from "cloudflare:test";
import { afterEach, expect, it, vi } from "vitest";
import { hostAssetBody } from "../lib/hostAsset";
import {
  copyProviderAsset,
  providerAssetUrl,
  MAX_PROVIDER_FILE_BYTES,
} from "../lib/providerAsset";
import { validateStoredSplat } from "../lib/splatAsset";
import { providerGlb, providerSpz } from "./fixtures/provider-assets";
import { packGlb } from "../services/export/glb";
import { gzipSync, gunzipSync } from "fflate";
afterEach(() => vi.restoreAllMocks());
it("synthetic SPZ bytes stay identical across clock changes and retain their point count", () => {
  const clock = vi.spyOn(Date, "now").mockReturnValue(Date.UTC(2026, 11, 9));
  const first = providerSpz(7);
  clock.mockReturnValue(Date.UTC(2026, 11, 10));
  const later = providerSpz(7);
  expect(later).toEqual(first);
  expect(new DataView(first.buffer, first.byteOffset, first.byteLength).getUint32(4, true)).toBe(0);
  const raw = gunzipSync(first), header = new DataView(raw.buffer, raw.byteOffset, raw.byteLength);
  expect(header.getUint32(0, true)).toBe(0x5053474e);
  expect(header.getUint32(8, true)).toBe(7);
  expect(raw.byteLength).toBe(16 + 19 * 7);
});
async function validate(bytes: Uint8Array, format: string, fragmented = false) {
  const body = fragmented
    ? new ReadableStream<Uint8Array>({
        start(controller) {
          for (const byte of bytes) controller.enqueue(new Uint8Array([byte]));
          controller.close();
        },
      })
    : new Blob([bytes]).stream();
  return new Uint8Array(
    await new Response(
      await hostAssetBody(body, format, bytes.length),
    ).arrayBuffer(),
  );
}
it("preserves byte-fragmented GLB and CRLF ASCII PLY, including the payload", async () => {
  const glb = providerGlb();
  expect(await validate(glb, "glb", true)).toEqual(glb);
  const ply = new TextEncoder().encode(
    "ply\r\nformat ascii 1.0\r\nelement vertex 1\r\nproperty float x\r\nproperty float y\r\nproperty float z\r\nend_header\r\n1 2 3\r\n",
  );
  expect(await validate(ply, "ply", true)).toEqual(ply);
});
it("rejects external GLB resources and complete-length files with truncated or duplicate chunks", async () => {
  const external = packGlb(
    {
      asset: { version: "2.0" },
      meshes: [{}],
      buffers: [{ uri: "https://evil.invalid/a.bin", byteLength: 4 }],
    },
    new Uint8Array(4),
  );
  await expect(validate(external, "glb")).rejects.toThrow();
  const full = providerGlb(),
    truncated = full.slice(0, -4);
  new DataView(truncated.buffer).setUint32(8, truncated.length, true);
  await expect(validate(truncated, "glb")).rejects.toThrow();
  const duplicate = new Uint8Array(full.length + 8);
  duplicate.set(full);
  const view = new DataView(duplicate.buffer);
  view.setUint32(8, duplicate.length, true);
  view.setUint32(full.length, 0, true);
  view.setUint32(full.length + 4, 0x004e4942, true);
  await expect(validate(duplicate, "glb")).rejects.toThrow();
});
it("rejects binary PLY missing vertices and invalid ASCII data", async () => {
  const header =
    "ply\nformat binary_little_endian 1.0\nelement vertex 999\nproperty float x\nproperty float y\nproperty float z\nend_header\n";
  await expect(
    validate(new TextEncoder().encode(header), "ply"),
  ).rejects.toThrow();
  for (const row of ["NaN 0 0\n", "0 0\n"]) {
    const text =
      header.replace("binary_little_endian", "ascii").replace("999", "1") + row;
    await expect(
      validate(new TextEncoder().encode(text), "ply"),
    ).rejects.toThrow();
  }
});
it("validates complete SPZ payload length, gzip integrity, count and decoded budgets", async () => {
  const key = `users/fixture/${crypto.randomUUID()}.spz`,
    valid = providerSpz(3);
  await env.BUCKET.put(key, valid);
  expect(await validateStoredSplat(env, key)).toBe(3);
  const raw = gunzipSync(valid),
    wrongCount = raw.slice();
  new DataView(wrongCount.buffer).setUint32(8, 4, true);
  const bomb = raw.slice(0, 16);
  new DataView(bomb.buffer).setUint32(8, 0x7fffffff, true);
  const crc = valid.slice();
  crc[crc.length - 1] ^= 255;
  for (const bytes of [
    gzipSync(wrongCount),
    gzipSync(raw.slice(0, -1)),
    gzipSync(bomb),
    crc,
    new Uint8Array([1, 2, 3]),
  ]) {
    await env.BUCKET.put(key, bytes);
    await expect(validateStoredSplat(env, key)).rejects.toThrow();
  }
});
const url = "https://provider.example.test/file.glb";
async function copy(
  format = "glb",
  key = `users/fixture/${crypto.randomUUID()}.${format}`,
) {
  return copyProviderAsset(
    env,
    url,
    key,
    format,
    { userId: "fixture", jobId: "mock" },
    "application/octet-stream",
  );
}
it("rejects unsafe URL forms and redirect targets before contacting them", async () => {
  for (const value of [
    "http://provider.test/x",
    "https://u:p@provider.test/x",
    "https://127.0.0.1/x",
    "https://[::1]/x",
    "https://metadata.internal/x",
    "file:///a",
  ])
    expect(() => providerAssetUrl(value)).toThrow();
  const fetcher = vi
    .spyOn(globalThis, "fetch")
    .mockResolvedValue(
      new Response(null, {
        status: 302,
        headers: { Location: "https://127.0.0.1/private" },
      }),
    );
  await expect(copy()).rejects.toThrow();
  expect(fetcher).toHaveBeenCalledTimes(1);
  expect(fetcher.mock.calls[0][1]).toMatchObject({
    redirect: "manual",
    signal: expect.any(AbortSignal),
    headers: { "Accept-Encoding": "identity" },
  });
});
it("bounds declared and unsized provider files without writing oversized data", async () => {
  const writes = vi.spyOn(env.BUCKET, "put");
  const fetcher = vi.spyOn(globalThis, "fetch");
  fetcher.mockResolvedValueOnce(
    new Response("x", {
      headers: { "Content-Length": String(MAX_PROVIDER_FILE_BYTES + 1) },
    }),
  );
  await expect(copy()).rejects.toThrow(/budget/);
  expect(writes).not.toHaveBeenCalled();
  let cancelled = false;
  fetcher.mockResolvedValueOnce(
    new Response(
      new ReadableStream({
        pull(controller) {
          controller.enqueue(new Uint8Array(64 * 1024));
        },
        cancel() {
          cancelled = true;
        },
      }),
    ),
  );
  await expect(copy()).rejects.toThrow(/budget/);
  expect(cancelled).toBe(true);
  expect(writes).not.toHaveBeenCalled();
});
it("copies small unsized valid files and never overwrites an existing output", async () => {
  const bytes = providerGlb(),
    key = `users/fixture/${crypto.randomUUID()}.glb`;
  vi.spyOn(globalThis, "fetch").mockImplementation(
    async () => new Response(bytes),
  );
  expect(await copy("glb", key)).toBe(bytes.length);
  await expect(copy("glb", key)).rejects.toThrow(/exists/);
  expect(
    new Uint8Array(await (await env.BUCKET.get(key))!.arrayBuffer()),
  ).toEqual(bytes);
});
it("rejects false Content-Length and cleans its own failed write", async () => {
  const key = `users/fixture/${crypto.randomUUID()}.png`;
  vi.spyOn(globalThis, "fetch").mockResolvedValue(
    new Response(new Uint8Array(10), { headers: { "Content-Length": "2" } }),
  );
  await expect(copy("png", key)).rejects.toThrow();
  expect(await env.BUCKET.head(key)).toBeNull();
});
