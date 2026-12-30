/**
 * OpenEXR with any number of named channels and ZIP compression (#1164): the
 * picture and its passes in one file. The masters of #392 keep their own plain
 * writer, whose bytes do not change.
 *
 * Equal pixels give equal bytes with one zlib. Another version of it can pack
 * differently, so compare the pixels between machines, not the files.
 */
import { deflateSync, inflateSync } from 'node:zlib';
import { attr, f32s, fromHalf, i32s, readExrHeader, toHalf } from './exr';
import type { GeometryPasses } from './passes';

export type ExrChannel = { name: string; type: 'half' | 'float'; data: Float32Array; stride?: number; offset?: number } | { name: string; type: 'uint'; data: Uint32Array; stride?: number; offset?: number };
const TYPES = ['uint', 'half', 'float'] as const, SIZE = { uint: 4, half: 2, float: 4 };
const LINES = 16, MAX_PIXELS = 4096 * 2304, MAX_CHANNELS = 32;
/** Same pixels, but the bytes of a number lie apart and hold only the change from the last one. */
function pack(raw: Buffer): Buffer {
  const t = Buffer.alloc(raw.length), half = (raw.length + 1) >> 1;
  for (let i = 0; i < raw.length; i++) t[(i & 1 ? half : 0) + (i >> 1)] = raw[i];
  for (let i = t.length - 1; i > 0; i--) t[i] = (t[i] - t[i - 1] + 384) & 255;
  const z = deflateSync(t, { level: 6 });
  return z.length < raw.length ? z : raw;
}
function unpack(z: Buffer, length: number): Buffer {
  if (z.length === length) return z;
  let t: Buffer;
  try { t = inflateSync(z, { maxOutputLength: length }); } catch { throw new Error('Corrupt EXR block'); }
  if (t.length !== length) throw new Error('Corrupt EXR block');
  for (let i = 1; i < t.length; i++) t[i] = (t[i] + t[i - 1] - 128) & 255;
  const raw = Buffer.alloc(length), half = (length + 1) >> 1;
  for (let i = 0; i < length; i++) raw[i] = t[(i & 1 ? half : 0) + (i >> 1)];
  return raw;
}

export function writeExrLayers(channels: ExrChannel[], width: number, height: number, text: Record<string, string> = {}): Uint8Array {
  const sorted = [...channels].sort((a, b) => (a.name < b.name ? -1 : 1));
  if (!sorted.length || sorted.length > MAX_CHANNELS || sorted.some((c, i) => !/^[A-Za-z][\w.]{0,30}$/.test(c.name) || c.name === sorted[i - 1]?.name)) throw new RangeError('Channel names must be different and at most 31 characters');
  for (const c of sorted) if (c.data.length !== width * height * (c.stride ?? 1)) throw new RangeError(`Channel ${c.name} does not match the dimensions`);
  const list = Buffer.concat([...sorted.map(c => Buffer.concat([Buffer.from(`${c.name}\0`, 'latin1'), i32s(TYPES.indexOf(c.type)), Buffer.alloc(4), i32s(1, 1)])), Buffer.from([0])]);
  const window = i32s(0, 0, width - 1, height - 1);
  const header = Buffer.concat([Buffer.from([0x76, 0x2f, 0x31, 0x01, 2, 0, 0, 0]),
    attr('channels', 'chlist', list), attr('compression', 'compression', Buffer.from([3])), attr('dataWindow', 'box2i', window), attr('displayWindow', 'box2i', window), attr('lineOrder', 'lineOrder', Buffer.from([0])),
    attr('pixelAspectRatio', 'float', f32s(1)), attr('screenWindowCenter', 'v2f', f32s(0, 0)), attr('screenWindowWidth', 'float', f32s(1)),
    ...Object.keys(text).sort().map(k => attr(k, 'string', Buffer.from(text[k], 'utf8'))), Buffer.from([0])]);
  const lineBytes = width * sorted.reduce((n, c) => n + SIZE[c.type], 0), blocks: Buffer[] = [], table = Buffer.alloc(8 * Math.ceil(height / LINES));
  let at = header.length + table.length;
  for (let y0 = 0; y0 < height; y0 += LINES) {
    const lines = Math.min(LINES, height - y0), raw = Buffer.alloc(lineBytes * lines);
    let o = 0;
    for (let y = y0; y < y0 + lines; y++) for (const c of sorted) for (let x = 0; x < width; x++) {
      const v = c.data[(y * width + x) * (c.stride ?? 1) + (c.offset ?? 0)];
      if (c.type === 'half') o = raw.writeUInt16LE(toHalf(v), o); else if (c.type === 'float') o = raw.writeFloatLE(v, o); else o = raw.writeUInt32LE(v, o);
    }
    const packed = pack(raw);
    table.writeBigUInt64LE(BigInt(at), (y0 / LINES) * 8);
    blocks.push(i32s(y0, packed.length), packed);
    at += 8 + packed.length;
  }
  return Buffer.concat([header, table, ...blocks]);
}

export interface ExrLayers { width: number; height: number; text: Record<string, string>; channels: Map<string, { type: 'uint' | 'half' | 'float'; data: Float32Array | Uint32Array }> }
/** Bounded reader for what writeExrLayers writes: full-size channels, whole window, ZIP blocks of 16 lines. */
export function readExrLayers(bytes: Uint8Array): ExrLayers {
  const { b, off, attributes, attrValue } = readExrHeader(bytes);
  if (attrValue('compression', 'compression', 1)[0] !== 3) throw new Error('Only ZIP blocks of 16 lines are supported');
  if (attrValue('lineOrder', 'lineOrder', 1)[0] !== 0) throw new Error('EXR scanline order must be increasing');
  const window = attrValue('dataWindow', 'box2i', 16), [x0, y0, x1, y1] = [0, 4, 8, 12].map(k => window.readInt32LE(k)), width = x1 + 1, height = y1 + 1;
  if (x0 !== 0 || y0 !== 0 || !window.equals(attrValue('displayWindow', 'box2i', 16))) throw new Error('EXR data window must be the whole picture');
  if (width < 1 || height < 1 || width > MAX_PIXELS || height > Math.floor(MAX_PIXELS / width)) throw new Error('EXR dimensions exceed the render budget');
  const list = attrValue('channels', 'chlist'), found: { name: string; type: (typeof TYPES)[number] }[] = [];
  let p = 0;
  while (p < list.length - 1) {
    const end = list.indexOf(0, p), type = TYPES[end + 17 <= list.length ? list.readInt32LE(end + 1) : -1], name = list.toString('latin1', p, end);
    if (end <= p || !type || list.readInt32LE(end + 9) !== 1 || list.readInt32LE(end + 13) !== 1 || (found.length && found.at(-1)!.name >= name) || found.length === MAX_CHANNELS) throw new Error('Invalid EXR channel list');
    found.push({ name, type });
    p = end + 17;
  }
  if (!found.length || p !== list.length - 1 || list[p] !== 0) throw new Error('Invalid EXR channel list');
  const lineBytes = width * found.reduce((n, c) => n + SIZE[c.type], 0);
  if (lineBytes * height > 1024 ** 3) throw new Error('EXR exceeds the render byte budget');
  const count = Math.ceil(height / LINES);
  let at = off + 8 * count;
  if (at > b.length) throw new Error('EXR is cut short');
  // Check that every block is there before making room for the picture.
  const blocks: Buffer[] = [];
  for (let i = 0; i < count; i++) {
    if (at + 8 > b.length || b.readBigUInt64LE(off + 8 * i) !== BigInt(at) || b.readInt32LE(at) !== i * LINES) throw new Error(`Corrupt EXR block ${i}`);
    const size = b.readInt32LE(at + 4);
    if (size < 1 || at + 8 + size > b.length) throw new Error(`Corrupt EXR block ${i}`);
    blocks.push(b.subarray(at + 8, at + 8 + size));
    at += 8 + size;
  }
  if (at !== b.length) throw new Error('EXR has extra data');
  const channels: ExrLayers['channels'] = new Map(found.map(c => [c.name, { type: c.type, data: c.type === 'uint' ? new Uint32Array(width * height) : new Float32Array(width * height) }]));
  blocks.forEach((z, i) => {
    const lines = Math.min(LINES, height - i * LINES), raw = unpack(z, lineBytes * lines);
    let o = 0;
    for (let y = i * LINES; y < i * LINES + lines; y++) for (const { type, data } of channels.values()) for (let x = 0; x < width; x++, o += SIZE[type])
      data[y * width + x] = type === 'half' ? fromHalf(raw.readUInt16LE(o)) : type === 'float' ? raw.readFloatLE(o) : raw.readUInt32LE(o);
  });
  return { width, height, channels, text: Object.fromEntries([...attributes].filter(([, v]) => v.type === 'string').map(([k, v]) => [k, v.value.toString('utf8')])) };
}

/** The picture (scene-linear, no view transform) with its passes. The labels go in the header, so the file explains itself. */
export function writePasses(linear: Float32Array, g: GeometryPasses, text: Record<string, string> = {}): Uint8Array {
  const rgb = (layer: string, names: string, data: Float32Array, type: 'half' | 'float' = 'half') => [...names].map((c, offset): ExrChannel => ({ name: `${layer}${c}`, type, data, stride: names.length, offset }));
  return writeExrLayers([
    ...rgb('', 'RGB', linear), { name: 'Z', type: 'float', data: g.depth }, ...rgb('normal.', 'XYZ', g.normal), ...rgb('albedo.', 'RGB', g.albedo),
    { name: 'object.id', type: 'uint', data: g.object }, { name: 'kind.id', type: 'uint', data: g.kind }, ...(g.motion ? rgb('motion.', 'XY', g.motion, 'float') : []),
  ], g.width, g.height, { ...text, 'scenographist:objects': JSON.stringify(g.objects), 'scenographist:kinds': JSON.stringify(g.kinds), 'scenographist:depth': 'metres along the view direction' });
}
