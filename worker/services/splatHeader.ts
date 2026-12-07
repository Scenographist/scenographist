/**
 * Point count of a stored splat, read from its header (#12), so the point
 * budget applies to scans and to full-resolution worlds whose tier states no
 * count. Only the first bytes are read from R2.
 *
 * - PLY: the ASCII header's `element vertex N` line.
 * - SPZ: a gzip stream whose first 16 bytes are magic "NGSP" (0x5053474e,
 *   little endian), version, numPoints (uint32 LE), then shDegree,
 *   fractionalBits, flags and a reserved byte (Niantic SPZ format).
 * - SPLAT: 32 bytes per point, no header.
 * - KSPLAT and SOG: not parsed; null.
 */
import type { Env } from "../env";

const HEAD_BYTES = 64 * 1024;

export function plyPointCount(head: Uint8Array): number | null {
  const text = new TextDecoder("latin1").decode(head);
  if (!text.startsWith("ply")) return null;
  const end = text.indexOf("end_header");
  const header = end >= 0 ? text.slice(0, end) : text;
  const match = /^element vertex (\d+)\s*$/m.exec(header);
  return match ? Number(match[1]) : null;
}

/** numPoints from the decompressed start of an SPZ file. */
export function spzPointCountFromRaw(raw: Uint8Array): number | null {
  if (raw.length < 12) return null;
  const view = new DataView(raw.buffer, raw.byteOffset, raw.byteLength);
  if (view.getUint32(0, true) !== 0x5053474e) return null;
  return view.getUint32(8, true);
}

/** Decompress just enough of a gzip SPZ to read its header. */
export async function spzPointCount(head: Uint8Array): Promise<number | null> {
  // Some SPZ writers store the header uncompressed.
  const plain = spzPointCountFromRaw(head);
  if (plain !== null) return plain;
  if (head[0] !== 0x1f || head[1] !== 0x8b) return null;
  const stream = new Blob([head]).stream().pipeThrough(new DecompressionStream("gzip"));
  const reader = stream.getReader();
  const parts: Uint8Array[] = [];
  let length = 0;
  try {
    while (length < 16) {
      const { done, value } = await reader.read();
      if (done || !value) break;
      parts.push(value);
      length += value.length;
    }
  } catch {
    // A truncated gzip stream ends with an error once its data is read.
  } finally {
    reader.cancel().catch(() => undefined);
  }
  const raw = new Uint8Array(length);
  let offset = 0;
  for (const part of parts) {
    raw.set(part, offset);
    offset += part.length;
  }
  return spzPointCountFromRaw(raw);
}

export async function splatPointCount(
  head: Uint8Array,
  format: string,
  size: number,
): Promise<number | null> {
  switch (format) {
    case "ply":
      return plyPointCount(head);
    case "spz":
      return spzPointCount(head);
    case "splat":
      return size % 32 === 0 ? size / 32 : null;
    default:
      return null;
  }
}

/** Read the point count of a stored splat from R2; null when unknown. */
export async function storedPointCount(env: Env, key: string): Promise<number | null> {
  const format = key.split(".").pop()?.toLowerCase() ?? "";
  if (!["ply", "spz", "splat"].includes(format)) return null;
  const object = await env.BUCKET.get(key, { range: { offset: 0, length: HEAD_BYTES } });
  if (!object) return null;
  const head = new Uint8Array(await object.arrayBuffer());
  try {
    return await splatPointCount(head, format, object.size);
  } catch {
    return null;
  }
}
