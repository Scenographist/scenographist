/** Bounded non-interlaced 8-bit truecolor PNG for the render contract (#391, #446). */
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
const MAX_PIXELS = 4096 * 2304;
const MAX_FILE_BYTES = 32 * 1024 * 1024;

function paeth(left: number, up: number, upperLeft: number) {
  const estimate = left + up - upperLeft;
  const a = Math.abs(estimate - left), b = Math.abs(estimate - up), c = Math.abs(estimate - upperLeft);
  return a <= b && a <= c ? left : b <= c ? up : upperLeft;
}

/** Colour type to the bytes of one pixel, at 8 bits. */
const CHANNELS: Record<number, number> = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 };
/** glTF tells a reader to ignore a texture's own colour profile, and an opaque surface ignores its alpha. */
const TEXTURE_IGNORES = ['tRNS', 'iCCP', 'gAMA', 'cHRM', 'cICP'];
/**
 * A texture out of an uploaded model: any 8-bit colour type, up to 4096 texels a side, as RGB.
 * Render outputs stay with the stricter `inspectPng`.
 */
export function decodeTexturePng(bytes: Uint8Array): { width: number; height: number; rgb: Uint8Array } {
  const { width, height, rgb } = decodePng(bytes, true);
  return { width, height, rgb };
}
/** Validates chunk CRC/order and limits inflated size before decoding scanline filters. */
export const inspectPng = (bytes: Uint8Array): PngInfo & { rgb: Uint8Array } => decodePng(bytes, false);

function decodePng(bytes: Uint8Array, texture: boolean): PngInfo & { rgb: Uint8Array } {
  if (bytes.byteLength > MAX_FILE_BYTES) throw new Error('PNG exceeds the render byte budget');
  const b = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (b.length < 8 || !b.subarray(0, 8).equals(Buffer.from(SIGNATURE))) throw new Error('Not a PNG');
  const text: Record<string, string> = Object.create(null);
  const idat: Buffer[] = [];
  let colour = 2, palette: Uint8Array | null = null;
  let width = 0, height = 0, dataEnded = false, ended = false;
  for (let off = 8; off < b.length;) {
    if (off + 12 > b.length) throw new Error('Truncated PNG chunk header');
    const len = b.readUInt32BE(off), type = b.toString('latin1', off + 4, off + 8);
    const end = off + 8 + len;
    if (end + 4 > b.length) throw new Error(`Truncated PNG chunk ${type}`);
    if (!/^[A-Za-z]{4}$/.test(type)) throw new Error('Invalid PNG chunk type');
    if (crc32(b.subarray(off + 4, end)) !== b.readUInt32BE(end)) throw new Error(`Bad CRC in ${type}`);
    const data = b.subarray(off + 8, end);
    if (off === 8 && type !== 'IHDR') throw new Error('IHDR must be the first PNG chunk');
    if (idat.length && type !== 'IDAT') dataEnded = true;
    if (type === 'IHDR') {
      if (off !== 8 || len !== 13) throw new Error('Invalid PNG IHDR');
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      if (!width || !height || (texture ? Math.max(width, height) > 4096 : width > MAX_PIXELS || height > Math.floor(MAX_PIXELS / width))) throw new Error('PNG dimensions exceed the render budget');
      colour = data[9];
      if (data[8] !== 8 || (texture ? !CHANNELS[colour] : colour !== 2) || data[10] || data[11] || data[12]) throw new Error(texture ? 'only non-interlaced 8-bit PNG is read' : 'Only non-interlaced 8-bit RGB PNG is supported');
    } else if (type === 'IDAT') {
      if (dataEnded) throw new Error('Non-contiguous PNG IDAT');
      idat.push(data);
    } else if (type === 'IEND') {
      if (len !== 0 || end + 4 !== b.length || !idat.length) throw new Error('Invalid PNG IEND');
      ended = true;
      break;
    } else if (type === 'tEXt') {
      const split = data.indexOf(0);
      if (split > 0 && split <= 79) text[data.toString('latin1', 0, split)] = data.toString('latin1', split + 1);
    } else if (texture && type === 'PLTE') palette = data;
    else if (texture && TEXTURE_IGNORES.includes(type)) { /* not used */ }
    else if (['tRNS', 'iCCP', 'gAMA', 'cHRM', 'cICP', 'acTL', 'fcTL', 'fdAT'].includes(type) || (type[0] === type[0].toUpperCase() && type !== 'PLTE')) {
      throw new Error(`Unsupported PNG chunk ${type}`);
    }
    off = end + 4;
  }
  if (!ended) throw new Error('PNG has no IEND: truncated');
  const channels = CHANNELS[colour], rowBytes = width * channels, stride = rowBytes + 1, rawSize = stride * height;
  const raw = inflateSync(Buffer.concat(idat), { maxOutputLength: rawSize });
  if (raw.length !== rawSize) throw new Error('Image data length does not match its dimensions');
  const pixels = new Uint8Array(rowBytes * height);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * stride];
    if (filter > 4) throw new Error('Unsupported PNG filter');
    for (let x = 0; x < rowBytes; x++) {
      const at = y * rowBytes + x;
      const left = x >= channels ? pixels[at - channels] : 0;
      const up = y ? pixels[at - rowBytes] : 0;
      const upperLeft = y && x >= channels ? pixels[at - rowBytes - channels] : 0;
      const predictor = filter === 0 ? 0 : filter === 1 ? left : filter === 2 ? up
        : filter === 3 ? (left + up) >>> 1 : paeth(left, up, upperLeft);
      pixels[at] = (raw[y * stride + 1 + x] + predictor) & 255;
    }
  }
  let rgb = pixels;
  if (colour !== 2) {
    if (colour === 3 && (!palette || pixels.some(i => i * 3 + 2 >= palette!.length))) throw new Error('PNG palette is incomplete');
    rgb = new Uint8Array(width * height * 3);
    for (let i = 0; i < width * height; i++) for (let k = 0; k < 3; k++) rgb[i * 3 + k] = colour === 3 ? palette![pixels[i] * 3 + k] : pixels[i * channels + (colour === 6 ? k : 0)];
  }
  return { width, height, bitDepth: 8, colorType: colour, text, complete: true, rgb };
}
