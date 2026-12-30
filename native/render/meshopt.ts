/**
 * Bounded decoder for the meshopt compression of uploaded models (#445):
 * EXT_meshopt_compression and KHR_meshopt_compression, for corners, triangles
 * and index lists. Like the JPEG and PNG decoders it needs no library, so equal
 * bytes give equal numbers everywhere the renderer runs. Data that is cut short,
 * too long or outside the format is refused.
 *
 * Follows Khronos' EXT_meshopt_compression, appendix A, and the reference
 * decoder of meshoptimizer 1.1.1 (MIT License, Copyright (C) 2016-2026, by
 * Arseny Kapoulkine; reference decoder by Jasper St. Pierre).
 */
export interface MeshoptView { byteStride: number; count: number; mode: string; filter?: string }

/** Of one view, decoded. A few bytes can stand for a very large one. */
const MAX_VIEW_BYTES = 64 * 1024 * 1024;
/** Bits per value of a group of 16, for each two-bit code: format 0, then format 1 with control 0 and 1. */
const GROUP_BITS = [[0, 2, 4, 8], [0, 1, 2, 4], [1, 2, 4, 8]];
const bad = () => new Error('its compressed shape is damaged');
const unzigzag = (v: number) => (v & 1 ? ~(v >>> 1) : v >>> 1);

/** How many bytes the view holds once decoded. Refuses a form that is not read. */
export function meshoptBytes({ byteStride, count, mode, filter = 'NONE' }: MeshoptView): number {
  const corners = mode === 'ATTRIBUTES', stride = corners ? byteStride % 4 === 0 && byteStride >= 4 && byteStride <= 256 : byteStride === 2 || byteStride === 4;
  if (!stride || !Number.isInteger(byteStride) || !Number.isInteger(count) || count < 1 || !['ATTRIBUTES', 'TRIANGLES', 'INDICES'].includes(mode) || (mode === 'TRIANGLES' && count % 3)) throw bad();
  // The other filters are for directions, turns and colours, which this renderer does not take from a file.
  if (filter !== 'NONE' && !(corners && filter === 'EXPONENTIAL')) throw new Error('its numbers are stored in a form that is not read');
  if (byteStride * count > MAX_VIEW_BYTES) throw new Error('its shape is too large once unpacked');
  return byteStride * count;
}

export function decodeMeshopt(source: Uint8Array, view: MeshoptView): Uint8Array {
  const out = new Uint8Array(meshoptBytes(view));
  if (view.mode === 'ATTRIBUTES') { corners(source, view.count, view.byteStride, out); if (view.filter === 'EXPONENTIAL') exponential(out); }
  else (view.mode === 'TRIANGLES' ? triangles : sequence)(source, view.count, view.byteStride, out);
  return out;
}

function corners(source: Uint8Array, count: number, stride: number, out: Uint8Array) {
  const version = source[0] - 0xa0;
  if (version !== 0 && version !== 1) throw bad();
  const tail = version ? stride + stride / 4 : stride, end = source.length - Math.max(tail, version ? 24 : 32);
  if (end < 1) throw bad();
  // The first corner's base values, and for format 1 how each group of four bytes was predicted.
  const last = source.slice(source.length - tail, source.length - tail + stride), channels = version ? source.subarray(source.length - stride / 4) : new Uint8Array(stride / 4);
  if (channels.some(c => (c & 3) === 3)) throw bad();
  const most = Math.min(Math.floor(0x2000 / stride) & ~15, 256), deltas = new Uint8Array(most * stride);
  let at = 1;
  /** The next `n` bytes. Reading never goes into the tail. */
  const take = (n: number) => { if ((at += n) > end) throw bad(); return at - n; };
  for (let first = 0; first < count; first += most) {
    const size = Math.min(count - first, most), groups = Math.ceil(size / 16), control = version ? take(stride / 4) : 0;
    deltas.fill(0);
    for (let b = 0; b < stride; b++) {
      const base = b * most, how = version ? (source[control + (b >> 2)] >> ((b & 3) * 2)) & 3 : 0;
      if (how === 2) continue;
      if (how === 3) { const from = take(size); deltas.set(source.subarray(from, from + size), base); continue; }
      const heads = take(Math.ceil(groups / 4)), widths = GROUP_BITS[version ? how + 1 : 0];
      for (let g = 0; g < groups; g++) {
        const bits = widths[(source[heads + (g >> 2)] >> ((g & 3) * 2)) & 3], to = base + g * 16;
        if (bits === 0) continue;
        const from = take(bits * 2);
        if (bits === 8) { deltas.set(source.subarray(from, from + 16), to); continue; }
        // Small values are packed. The largest one says that the value follows as a whole byte.
        const all = (1 << bits) - 1, per = 8 / bits;
        for (let i = 0; i < 16; i++) {
          const slot = i % per, v = (source[from + Math.floor(i / per)] >> (bits === 1 ? slot : 8 - bits * (slot + 1))) & all;
          deltas[to + i] = v === all ? source[take(1)] : v;
        }
      }
    }
    for (let i = 0; i < size; i++) for (let g = 0; g < stride; g += 4) {
      const d = (k: number) => deltas[(g + k) * most + i], to = (first + i) * stride + g, how = channels[g / 4] & 3;
      if (how === 0) for (let k = 0; k < 4; k++) last[g + k] += unzigzag(d(k));
      else if (how === 1) for (let k = 0; k < 4; k += 2) {
        const v = (last[g + k] | last[g + k + 1] << 8) + unzigzag(d(k) | d(k + 1) << 8);
        last[g + k] = v; last[g + k + 1] = v >> 8;
      } else {
        const v = d(0) | d(1) << 8 | d(2) << 16 | d(3) << 24, turn = channels[g / 4] >> 4, x = turn ? v >>> turn | v << (32 - turn) : v;
        for (let k = 0; k < 4; k++) last[g + k] ^= x >>> (8 * k);
      }
      for (let k = 0; k < 4; k++) out[to + k] = last[g + k];
    }
  }
  if (at !== end) throw bad();
}

/** Each number is a whole one of 24 bits times a power of two from -100 to 100, and becomes a float32. */
function exponential(out: Uint8Array) {
  const view = new DataView(out.buffer);
  for (let i = 0; i < out.length; i += 4) {
    const v = view.getInt32(i, true);
    if (Math.abs(v >> 24) > 100) throw bad();
    view.setFloat32(i, 2 ** (v >> 24) * (v << 8 >> 8), true);
  }
}

const writer = (out: Uint8Array, stride: number) => {
  const view = new DataView(out.buffer);
  let at = 0;
  return (v: number) => { if (stride === 2) view.setUint16(at, v, true); else view.setUint32(at, v, true); at += stride; };
};
/** Whole numbers of up to 32 bits, seven at a time, from `at` up to `end`. */
const reader = (source: Uint8Array, start: number, end: number) => {
  let at = start;
  const byte = () => { if (at >= end) throw bad(); return source[at++]; };
  return { byte, done: () => at === end, number: () => {
    let n = 0;
    for (let shift = 0; shift < 35; shift += 7) { const b = byte(); n |= (b & 127) << shift; if (b < 128) return n >>> 0; }
    throw bad();
  } };
};

function triangles(source: Uint8Array, count: number, stride: number, out: Uint8Array) {
  const total = count / 3, tail = source.length - 16;
  if (source[0] !== 0xe1 || tail < 1 + total) throw bad();
  const data = reader(source, 1 + total, tail), put = writer(out, stride), edges = new Uint32Array(32), recent = new Uint32Array(16);
  let edge = 0, corner = 0, next = 0, last = 0;
  const keep = (v: number) => { recent[corner++ & 15] = v; }, side = (a: number, b: number) => { edges[(edge & 15) * 2] = a; edges[(edge++ & 15) * 2 + 1] = b; };
  /** One of the last 16 kept corners. Naming one before there was any is damage. */
  const seen = (back: number) => { if (back >= corner) throw bad(); return recent[(corner - 1 - back) & 15]; }, far = () => (last = (last + unzigzag(data.number())) >>> 0);
  for (let t = 0; t < total; t++) {
    const code = source[1 + t], high = code >> 4, low = code & 15;
    if (high < 15) {
      if (high >= edge) throw bad();
      const from = ((edge - 1 - high) & 15) * 2, a = edges[from], b = edges[from + 1];
      const c = low === 0 ? next++ : low < 13 ? seen(low) : low === 15 ? far() : (last = (last + (low === 13 ? -1 : 1)) >>> 0);
      if (low === 0 || low >= 13) keep(c);
      side(c, b); side(a, c);
      put(a); put(b); put(c);
      continue;
    }
    const pair = low < 14 ? source[tail + low] : data.byte(), z = pair >> 4, w = pair & 15, explicit = low >= 14;
    if (explicit && pair === 0) next = 0;
    // Every corner is worked out before any is kept: the short codes count back from the triangle before.
    const other = (n: number) => n === 0 ? next++ : explicit && n === 15 ? far() : seen(n - 1);
    const a = low === 15 ? far() : next++, b = other(z), c = other(w), fresh = (n: number) => n === 0 || (explicit && n === 15);
    keep(a); if (fresh(z)) keep(b); if (fresh(w)) keep(c);
    side(b, a); side(c, b); side(a, c);
    put(a); put(b); put(c);
  }
  if (!data.done()) throw bad();
}

function sequence(source: Uint8Array, count: number, stride: number, out: Uint8Array) {
  // Four bytes of zero close the list.
  const data = reader(source, 1, source.length - 4), put = writer(out, stride), last = [0, 0];
  if (source[0] !== 0xd1) throw bad();
  for (let i = 0; i < count; i++) { const v = data.number(); put(last[v & 1] = (last[v & 1] + unzigzag(v >>> 1)) >>> 0); }
  if (!data.done()) throw bad();
}
