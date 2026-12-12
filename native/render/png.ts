/** Minimal 8-bit RGB PNG writer and structural reader (#391). Decoding for acceptance is done by an independent decoder in tests. */
import { deflateSync, inflateSync } from 'node:zlib';

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; }
  return t;
})();
export function crc32(bytes: Uint8Array, crc = 0xffffffff) {
  for (let i = 0; i < bytes.length; i++) crc = CRC_TABLE[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}
const SIGNATURE = Uint8Array.from([137, 80, 78, 71, 13, 10, 26, 10]);

function chunk(type: string, data: Uint8Array) {
  const out = Buffer.alloc(12 + data.length);
  out.writeUInt32BE(data.length, 0);
  out.write(type, 4, 'latin1');
  Buffer.from(data).copy(out, 8);
  out.writeUInt32BE(crc32(out.subarray(4, 8 + data.length)), 8 + data.length);
  return out;
}

export function encodePng(rgb: Uint8Array, width: number, height: number, text: Record<string, string> = {}): Uint8Array {
  if (rgb.length !== width * height * 3) throw new RangeError('Pixel buffer does not match the dimensions');
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0); ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; ihdr[9] = 2; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
  const raw = Buffer.alloc((width * 3 + 1) * height);
  for (let y = 0; y < height; y++) { raw[y * (width * 3 + 1)] = 0; Buffer.from(rgb.buffer, rgb.byteOffset + y * width * 3, width * 3).copy(raw, y * (width * 3 + 1) + 1); }
  // Fixed zlib level and no timestamp chunk: identical pixels always give identical bytes.
  const texts = Object.entries(text).sort(([a], [b]) => a.localeCompare(b)).map(([k, v]) => chunk('tEXt', Buffer.from(`${k}\0${v}`, 'latin1')));
  return Buffer.concat([SIGNATURE, chunk('IHDR', ihdr), ...texts, chunk('IDAT', deflateSync(raw, { level: 9 })), chunk('IEND', new Uint8Array())]);
}

export interface PngInfo { width: number; height: number; bitDepth: number; colorType: number; text: Record<string, string>; complete: boolean }
/** Structural check: signature, chunk CRCs, IHDR, an IDAT that inflates to exactly the declared size, and IEND. Throws on a truncated or corrupt file. */
export function inspectPng(bytes: Uint8Array): PngInfo & { rgb: Uint8Array } {
  const b = Buffer.from(bytes);
  if (b.length < 8 || !b.subarray(0, 8).equals(Buffer.from(SIGNATURE))) throw new Error('Not a PNG');
  let off = 8, info: Partial<PngInfo> = { text: {} }, idat: Buffer[] = [], ended = false;
  while (off < b.length) {
    if (off + 12 > b.length) throw new Error('Truncated PNG chunk header');
    const len = b.readUInt32BE(off), type = b.toString('latin1', off + 4, off + 8);
    if (off + 12 + len > b.length) throw new Error(`Truncated PNG chunk ${type}`);
    const data = b.subarray(off + 8, off + 8 + len);
    if (crc32(b.subarray(off + 4, off + 8 + len)) !== b.readUInt32BE(off + 8 + len)) throw new Error(`Bad CRC in ${type}`);
    if (type === 'IHDR') Object.assign(info, { width: data.readUInt32BE(0), height: data.readUInt32BE(4), bitDepth: data[8], colorType: data[9] });
    else if (type === 'tEXt') { const z = data.indexOf(0); info.text![data.toString('latin1', 0, z)] = data.toString('latin1', z + 1); }
    else if (type === 'IDAT') idat.push(data);
    else if (type === 'IEND') { ended = true; off += 12 + len; break; }
    off += 12 + len;
  }
  if (!ended) throw new Error('PNG has no IEND: truncated');
  if (!info.width || !info.height) throw new Error('PNG has no IHDR');
  if (info.bitDepth !== 8 || info.colorType !== 2) throw new Error('Only 8-bit RGB is produced here');
  const raw = inflateSync(Buffer.concat(idat)), stride = info.width * 3 + 1;
  if (raw.length !== stride * info.height) throw new Error('Image data is shorter or longer than its dimensions');
  const rgb = new Uint8Array(info.width * info.height * 3);
  for (let y = 0; y < info.height; y++) {
    if (raw[y * stride] !== 0) throw new Error('Unexpected PNG filter');
    rgb.set(raw.subarray(y * stride + 1, (y + 1) * stride), y * info.width * 3);
  }
  return { ...(info as PngInfo), complete: true, rgb };
}
