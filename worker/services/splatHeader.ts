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
 * - KSPLAT: v0.1 allocation count; SOG: bounded ZIP meta.json inspection.
 */
import { inflateSync } from "fflate";
import type { Env } from "../env";

const HEAD_BYTES = 64 * 1024;

export function plyPointCount(head: Uint8Array): number | null {
  const text = new TextDecoder("latin1").decode(head);
  if (!/^ply\r?\n/.test(text)) return null;
  const end = /^end_header\r?$/m.exec(text);
  if (!end) return null;
  const header = text.slice(0, end.index);
  if (!/^format (ascii|binary_little_endian|binary_big_endian) 1\.0\r?$/m.test(header)) return null;
  let count = 0, vertex = false, seenVertex = false;
  const fields = new Set<string>();
  for (const line of header.split(/\r?\n/)) {
    const tokens = line.trim().split(/[ \t]+/);
    if (tokens[0] === "element") {
      if (tokens.length !== 3 || !/^\d+$/.test(tokens[2])) return null;
      vertex = tokens[1] === "vertex";
      if (vertex) {
        if (seenVertex) return null; // Ambiguous even when the first count is zero.
        seenVertex = true;
        count = Number(tokens[2]);
      }
      continue;
    }
    if (vertex && tokens[0] === "property" && tokens.length === 3
      && /^\w+$/.test(tokens[1]) && /^\w+$/.test(tokens[2])) fields.add(tokens[2]);
  }
  // Only vertex properties describe splats; other elements cannot supply them.
  const unpacked = ["x", "y", "z", "opacity", "scale_0", "scale_1", "scale_2", "rot_0", "rot_1", "rot_2", "rot_3", "f_dc_0", "f_dc_1", "f_dc_2"];
  const packed = ["packed_position", "packed_rotation", "packed_scale", "packed_color"];
  return Number.isSafeInteger(count) && count > 0 && (unpacked.every((f) => fields.has(f)) || packed.every((f) => fields.has(f))) ? count : null;
}

/** numPoints from the decompressed start of an SPZ file. */
export function spzPointCountFromRaw(raw: Uint8Array): number | null {
  if (raw.length < 16) return null;
  const view = new DataView(raw.buffer, raw.byteOffset, raw.byteLength);
  if (view.getUint32(0, true) !== 0x5053474e) return null;
  const version = view.getUint32(4, true), count = view.getUint32(8, true);
  return version >= 1 && version <= 3 && count > 0 && raw[12] <= 3 && raw[13] <= 24 && raw[15] === 0 ? count : null;
}

/** Decompress just enough of a gzip SPZ to read its header. */
export async function spzPointCount(head: Uint8Array): Promise<number | null> {
  // Some SPZ writers store the header uncompressed.
  const plain = spzPointCountFromRaw(head);
  if (plain !== null) return plain;
  if (head[0] !== 0x1f || head[1] !== 0x8b) return null;
  const stream = new Blob([head]).stream().pipeThrough(new DecompressionStream("gzip"));
  const reader = stream.getReader();
  const raw = new Uint8Array(16);
  let length = 0;
  try {
    while (length < 16) {
      const { done, value } = await reader.read();
      if (done || !value) break;
      const bytes = value.subarray(0, 16 - length);
      raw.set(bytes, length);
      length += bytes.length;
    }
  } catch {
    // A partial gzip may still yield the complete header, never a guessed count.
  } finally {
    void reader.cancel().catch(() => undefined);
  }
  if (length < 16) return null;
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
      return size > 0 && size % 32 === 0 ? size / 32 : null;
    case "ksplat": {
      if (head.length < 4096 || head[0] !== 0 || head[1] !== 1) return null;
      const view = new DataView(head.buffer, head.byteOffset, head.byteLength);
      const sections = view.getUint32(4, true), count = view.getUint32(12, true);
      return sections > 0 && sections <= 1024 && count > 0 && view.getUint16(20, true) <= 2 && size >= 4096 + sections * 1024 + count * 24 ? count : null;
    }
    default:
      return null;
  }
}

/** Read the point count of a stored splat from R2; null when unknown. */
export async function storedPointCount(env: Env, key: string): Promise<number | null> {
  const format = key.split(".").pop()?.toLowerCase() ?? "";
  if (!["ply", "spz", "splat", "ksplat", "sog"].includes(format)) return null;
  const object = await env.BUCKET.get(key, { range: { offset: 0, length: HEAD_BYTES } });
  if (!object) return null;
  if (format === "sog") return sogPointCount(env, key, object.size);
  const head = new Uint8Array(await object.arrayBuffer());
  try {
    return await splatPointCount(head, format, object.size);
  } catch {
    return null;
  }
}

/** Inspect only the ZIP directory and small metadata entry; never inflate textures. */
async function sogPointCount(env: Env, key: string, size: number): Promise<number | null> {
  const read = async (offset: number, length: number) => {
    const object = await env.BUCKET.get(key, { range: { offset, length } });
    return object ? new Uint8Array(await object.arrayBuffer()) : null;
  };
  try {
    const tail = await read(Math.max(0, size - 65557), Math.min(size, 65557));
    if (!tail) return null;
    const view = new DataView(tail.buffer, tail.byteOffset, tail.byteLength);
    let end = tail.length - 22;
    for (; end >= 0; end--) if (view.getUint32(end, true) === 0x06054b50 && end + 22 + view.getUint16(end + 20, true) === tail.length) break;
    if (end < 0 || view.getUint16(end + 4, true) || view.getUint16(end + 6, true)) return null;
    const length = view.getUint32(end + 12, true), offset = view.getUint32(end + 16, true);
    if (length > HEAD_BYTES || offset + length > size - 22) return null;
    const dir = await read(offset, length);
    if (!dir) return null;
    const d = new DataView(dir.buffer, dir.byteOffset, dir.byteLength);
    let metadata: { offset: number; compressed: number; expanded: number; method: number } | undefined;
    const names = new Set<string>();
    for (let i = 0; i < dir.length;) {
      if (i + 46 > dir.length || d.getUint32(i, true) !== 0x02014b50) return null;
      const nameLength = d.getUint16(i + 28, true), next = i + 46 + nameLength + d.getUint16(i + 30, true) + d.getUint16(i + 32, true);
      if (next > dir.length || d.getUint16(i + 8, true) & 1) return null;
      const name = new TextDecoder().decode(dir.subarray(i + 46, i + 46 + nameLength));
      if (names.has(name) || name.includes("..") || name.startsWith("/")) return null;
      names.add(name);
      if (name === "meta.json") metadata = { offset: d.getUint32(i + 42, true), compressed: d.getUint32(i + 20, true), expanded: d.getUint32(i + 24, true), method: d.getUint16(i + 10, true) };
      i = next;
    }
    if (!metadata || metadata.compressed > HEAD_BYTES || metadata.expanded > HEAD_BYTES || metadata.expanded === 0) return null;
    const local = await read(metadata.offset, 30);
    if (!local || new DataView(local.buffer).getUint32(0, true) !== 0x04034b50) return null;
    const l = new DataView(local.buffer), start = metadata.offset + 30 + l.getUint16(26, true) + l.getUint16(28, true);
    if (start + metadata.compressed > offset) return null;
    const packed = await read(start, metadata.compressed);
    if (!packed) return null;
    const raw = metadata.method === 0 ? packed : metadata.method === 8 ? inflateSync(packed, { out: new Uint8Array(metadata.expanded) }) : null;
    if (!raw || raw.length !== metadata.expanded) return null;
    const meta = JSON.parse(new TextDecoder().decode(raw));
    // Spark 2.4 supports SOG v2, not the newer v3 quaternion encoding.
    const files = [meta.means, meta.scales, meta.quats, meta.sh0].flatMap((field) => field?.files ?? []);
    return meta.version === 2 && Number.isSafeInteger(meta.count) && meta.count > 0 && files.length >= 5 && files.every((file: unknown) => typeof file === "string" && names.has(file)) ? meta.count : null;
  } catch { return null; }
}
