/**
 * Scene-linear master frames (#392): uncompressed scanline OpenEXR, half-float
 * B, G, R. The data window equals the display window. Values above 1.0 are
 * kept; no view transform is applied. Deterministic bytes for equal pixels.
 */
const f32 = new Float32Array(1), u32 = new Uint32Array(f32.buffer);
/** float32 → IEEE half bits, round to nearest even; overflow → ±Inf. */
export function toHalf(v: number): number {
  f32[0] = v;
  const x = u32[0], sign = (x >>> 16) & 0x8000, exp = (x >>> 23) & 0xff;
  let m = x & 0x7fffff;
  if (exp === 0xff) return sign | 0x7c00 | (m ? 0x200 : 0);
  const e = exp - 127 + 15;
  if (e >= 31) return sign | 0x7c00;
  if (e <= 0) {
    if (e < -10) return sign;
    m |= 0x800000;
    const shift = 14 - e, rem = m & ((1 << shift) - 1), half = 1 << (shift - 1);
    let hm = m >> shift;
    if (rem > half || (rem === half && hm & 1)) hm++;
    return sign | hm;
  }
  let h = sign | (e << 10) | (m >> 13);
  const rem = m & 0x1fff;
  if (rem > 0x1000 || (rem === 0x1000 && h & 1)) h++;
  return h;
}
export function fromHalf(h: number): number {
  const s = h & 0x8000 ? -1 : 1, e = (h >> 10) & 31, m = h & 1023;
  if (e === 0) return s * m * 2 ** -24;
  if (e === 31) return m ? NaN : s * Infinity;
  return s * (1 + m / 1024) * 2 ** (e - 15);
}

export const attr = (name: string, type: string, value: Buffer) => {
  const head = Buffer.from(`${name}\0${type}\0`, 'latin1'), size = Buffer.alloc(4);
  size.writeInt32LE(value.length);
  return Buffer.concat([head, size, value]);
};
export const i32s = (...v: number[]) => { const b = Buffer.alloc(4 * v.length); v.forEach((x, i) => b.writeInt32LE(x, i * 4)); return b; };
export const f32s = (...v: number[]) => { const b = Buffer.alloc(4 * v.length); v.forEach((x, i) => b.writeFloatLE(x, i * 4)); return b; };
const CHANNELS = ['B', 'G', 'R'] as const; // alphabetical, as OpenEXR stores them

export function writeExr(linear: Float32Array, width: number, height: number, text: Record<string, string> = {}): Uint8Array {
  if (linear.length !== width * height * 3) throw new RangeError('Pixel buffer does not match the dimensions');
  const chlist = Buffer.concat([...CHANNELS.map(c => Buffer.concat([Buffer.from(`${c}\0`, 'latin1'), i32s(1), Buffer.from([0, 0, 0, 0]), i32s(1, 1)])), Buffer.from([0])]);
  const attrs = [
    attr('channels', 'chlist', chlist),
    attr('compression', 'compression', Buffer.from([0])),
    attr('dataWindow', 'box2i', i32s(0, 0, width - 1, height - 1)),
    attr('displayWindow', 'box2i', i32s(0, 0, width - 1, height - 1)),
    attr('lineOrder', 'lineOrder', Buffer.from([0])),
    attr('pixelAspectRatio', 'float', f32s(1)),
    attr('screenWindowCenter', 'v2f', f32s(0, 0)),
    attr('screenWindowWidth', 'float', f32s(1)),
    ...Object.keys(text).sort().map(k => attr(k, 'string', Buffer.from(text[k], 'utf8'))),
  ];
  const header = Buffer.concat([Buffer.from([0x76, 0x2f, 0x31, 0x01, 2, 0, 0, 0]), ...attrs, Buffer.from([0])]);
  const lineBytes = width * 2 * 3, blockBytes = 8 + lineBytes, tableStart = header.length, dataStart = tableStart + 8 * height;
  const out = Buffer.alloc(dataStart + blockBytes * height);
  header.copy(out, 0);
  for (let y = 0; y < height; y++) {
    const off = dataStart + y * blockBytes;
    out.writeBigUInt64LE(BigInt(off), tableStart + 8 * y);
    out.writeInt32LE(y, off); out.writeInt32LE(lineBytes, off + 4);
    CHANNELS.forEach((c, ci) => {
      const k = c === 'R' ? 0 : c === 'G' ? 1 : 2;
      for (let x = 0; x < width; x++) out.writeUInt16LE(toHalf(linear[(y * width + x) * 3 + k]), off + 8 + ci * width * 2 + x * 2);
    });
  }
  return out;
}

/** The attributes of a flat scanline file. `off` is where the line offset table starts. */
export function readExrHeader(bytes: Uint8Array) {
  if (bytes.byteLength > 64 * 1024 * 1024) throw new Error('EXR exceeds the render byte budget');
  const b = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (b.length < 8 || b.readUInt32LE(0) !== 20000630) throw new Error('Not an OpenEXR file');
  if (b.readUInt32LE(4) !== 2) throw new Error('Only flat OpenEXR version 2 is supported');
  const headerLimit = Math.min(256 * 1024, b.length);
  let off = 8;
  const zstr = () => {
    const end = b.subarray(off, headerLimit).indexOf(0);
    if (end < 0 || end > 31) throw new Error('Invalid EXR attribute name or type');
    const value = b.toString('latin1', off, off + end);
    off += end + 1;
    return value;
  };
  const a = new Map<string, { type: string; value: Buffer }>();
  for (;;) {
    const name = zstr();
    if (!name) break;
    const type = zstr();
    if (off + 4 > headerLimit || a.has(name)) throw new Error('Invalid EXR attribute header');
    const size = b.readInt32LE(off);
    off += 4;
    if (size < 0 || off + size > headerLimit) throw new Error('Invalid EXR attribute length');
    a.set(name, { type, value: b.subarray(off, off + size) });
    off += size;
  }
  const attrValue = (name: string, type: string, length?: number): Buffer => {
    const entry = a.get(name);
    if (!entry || entry.type !== type || (length !== undefined && entry.value.length !== length))
      throw new Error(`Invalid EXR ${name}`);
    return entry.value;
  };
  return { b, off, attributes: a, attrValue };
}

export interface ExrImage { width: number; height: number; dataWindow: number[]; displayWindow: number[]; channels: string[]; compression: number; text: Record<string, string>; linear: Float32Array }
/** Bounded reader for flat, uncompressed RGB HALF scanlines. */
export function readExr(bytes: Uint8Array): ExrImage {
  const { b, off, attributes: a, attrValue } = readExrHeader(bytes);
  const box = (name: string) => {
    const value = attrValue(name, 'box2i', 16);
    return [0, 1, 2, 3].map(k => value.readInt32LE(k * 4));
  };
  const dataWindow = box('dataWindow'), displayWindow = box('displayWindow');
  const compression = attrValue('compression', 'compression', 1)[0];
  if (compression !== 0) throw new Error(`Unsupported EXR compression ${compression}`);
  if (attrValue('lineOrder', 'lineOrder', 1)[0] !== 0) throw new Error('EXR scanline order must be increasing');
  const channels: string[] = [];
  const list = attrValue('channels', 'chlist', 55);
  for (let p = 0; p < 54; p += 18) {
    const name = String.fromCharCode(list[p]);
    if (!['R', 'G', 'B'].includes(name) || channels.includes(name) || list[p + 1] !== 0 ||
        list.readInt32LE(p + 2) !== 1 || list.readInt32LE(p + 10) !== 1 || list.readInt32LE(p + 14) !== 1)
      throw new Error('EXR needs three distinct, full-resolution HALF RGB channels');
    channels.push(name);
  }
  if (list[54] !== 0) throw new Error('Missing EXR channel list terminator');
  const width = dataWindow[2] - dataWindow[0] + 1, height = dataWindow[3] - dataWindow[1] + 1;
  const maxPixels = 4096 * 2304;
  if (width < 1 || height < 1 || width > maxPixels || height > Math.floor(maxPixels / width))
    throw new Error('EXR dimensions exceed the render budget');
  const lineBytes = width * 6;
  const dataStart = off + 8 * height;
  if (dataStart + height * (8 + lineBytes) !== b.length) throw new Error('EXR scanline data length does not match its dimensions');
  const linear = new Float32Array(width * height * 3);
  for (let y = 0; y < height; y++) {
    const block = dataStart + y * (8 + lineBytes);
    if (b.readBigUInt64LE(off + 8 * y) !== BigInt(block) || b.readInt32LE(block) !== y + dataWindow[1] ||
        b.readInt32LE(block + 4) !== lineBytes) throw new Error(`Corrupt EXR scanline ${y}`);
    channels.forEach((c, ci) => {
      const k = c === 'R' ? 0 : c === 'G' ? 1 : 2;
      for (let x = 0; x < width; x++)
        linear[(y * width + x) * 3 + k] = fromHalf(b.readUInt16LE(block + 8 + ci * width * 2 + x * 2));
    });
  }
  const text = Object.fromEntries([...a].filter(([, v]) => v.type === 'string').map(([k, v]) => [k, v.value.toString('utf8')]));
  return { width, height, dataWindow, displayWindow, channels, compression, text, linear };
}
