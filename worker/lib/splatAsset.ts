import type { Env } from "../env";
import { storedPointCount } from "../services/splatHeader";
export const MAX_PROVIDER_SPZ_DECODED_BYTES = 256 * 1024 * 1024;

/** Validate the complete legacy SPZ stream before publishing, not only its claimed count.
 * Niantic legacy v1: float16 XYZ; v2+: packed 24-bit XYZ; v3: 4-byte rotation.
 * No point arrays are materialized. Extension frames/v4 remain unsupported.
 */
export async function validateStoredSplat(env: Env, key: string) {
  if (!key.endsWith(".spz")) {
    const count = await storedPointCount(env, key);
    if (count === null) throw new Error("Invalid provider splat header");
    return count;
  }
  const first = await env.BUCKET.get(key, { range: { offset: 0, length: 16 } });
  if (!first) throw new Error("Missing provider splat");
  const prefix = new Uint8Array(await first.arrayBuffer());
  const file = await env.BUCKET.get(key);
  if (!file) throw new Error("Missing provider splat");
  const body =
    prefix[0] === 0x1f && prefix[1] === 0x8b
      ? file.body.pipeThrough(new DecompressionStream("gzip"))
      : file.body;
  const reader = body.getReader(),
    header = new Uint8Array(16);
  let got = 0,
    total = 0,
    expected: number | undefined,
    count = 0;
  try {
    while (true) {
      const part = await reader.read();
      if (part.done) break;
      total += part.value.length;
      if (total > MAX_PROVIDER_SPZ_DECODED_BYTES)
        throw new Error("Provider SPZ exceeds decoded budget");
      const take = part.value.subarray(0, 16 - got);
      header.set(take, got);
      got += take.length;
      if (got === 16 && expected === undefined) {
        const view = new DataView(header.buffer),
          version = view.getUint32(4, true);
        count = view.getUint32(8, true);
        if (
          view.getUint32(0, true) !== 0x5053474e ||
          version < 1 ||
          version > 3 ||
          !count ||
          count > 0x7fffffff ||
          header[12] > 3 ||
          header[13] > 24 ||
          header[14] > 1 ||
          header[15] !== 0
        )
          throw new Error("Invalid or unsupported SPZ header");
        const sh = [0, 3, 8, 15][header[12]];
        expected =
          16 +
          count *
            ((version === 1 ? 6 : 9) +
              1 +
              3 +
              3 +
              (version >= 3 ? 4 : 3) +
              3 * sh);
        if (expected > MAX_PROVIDER_SPZ_DECODED_BYTES)
          throw new Error("Provider SPZ exceeds decoded budget");
      }
      if (expected !== undefined && total > expected)
        throw new Error("Unexpected SPZ payload size");
    }
    if (expected === undefined || total !== expected)
      throw new Error("Truncated SPZ payload");
    return count;
  } catch (error) {
    await reader.cancel().catch(() => undefined);
    throw error;
  } finally {
    reader.releaseLock();
  }
}
