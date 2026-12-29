/**
 * Bounded JPEG decoder for the colour textures of uploaded models (#445):
 * 8-bit baseline and progressive Huffman files, grey or three colours, up to
 * 4096 texels a side. It needs no library, so equal bytes give equal texels
 * everywhere the renderer runs. A file it cannot read in full is refused.
 * Follows ITU-T T.81, with the smooth chroma upsampling that browsers use.
 */
const MAX_SIDE = 4096;
const MAX_FILE_BYTES = 32 * 1024 * 1024;
/** Real progressive files hold about ten. Each scan passes over the whole picture. */
const MAX_SCANS = 64;
/** cos(k*pi/16)/2, and the first one for the flat term. Written out, so no platform's cosine decides a texel. */
const COS = [0.5, 0.4903926402016152, 0.46193976625564337, 0.4157348061512726, 0.35355339059327373, 0.2777851165098011, 0.19134171618254492, 0.09754516100806412];
/** BASIS[x * 8 + u]: what frequency u gives at texel x. */
const BASIS = Float64Array.from({ length: 64 }, (_, i) => {
  const u = i & 7, turn = ((i >> 3) * 2 + 1) * u % 32;
  if (u === 0) return COS[4];
  const k = turn > 16 ? 32 - turn : turn;
  return k === 8 ? 0 : k > 8 ? -COS[16 - k] : COS[k];
});
const ZIGZAG = [0, 1, 8, 16, 9, 2, 3, 10, 17, 24, 32, 25, 18, 11, 4, 5, 12, 19, 26, 33, 40, 48, 41, 34, 27, 20, 13, 6, 7, 14, 21, 28, 35, 42, 49, 56, 57, 50, 43, 36, 29, 22, 15, 23, 30, 37, 44, 51, 58, 59, 52, 45, 38, 31, 39, 46, 53, 60, 61, 54, 47, 55, 62, 63];

/** For each 16-bit look-ahead: the code's length in the high byte and its symbol in the low one. 0 is no code. */
type Huffman = Uint16Array;
interface Component { id: number; h: number; v: number; tq: number; /** Blocks that carry the picture, and blocks stored. */ wide: number; high: number; stride: number; coefficients: Int16Array; quant: Uint16Array | null; dc: number }

function huffman(counts: Uint8Array, symbols: Uint8Array): Huffman {
  const out = new Uint16Array(65536);
  let code = 0, at = 0;
  for (let length = 1; length <= 16; length++, code <<= 1) for (let i = 0; i < counts[length - 1]; i++, code++) {
    if (code >= 1 << length) throw new Error('JPEG code table is not valid');
    out.fill(length << 8 | symbols[at++], code << (16 - length), (code + 1) << (16 - length));
  }
  return out;
}

/** The bits of one scan. A marker ends them; reading past it is refused. */
class Bits {
  private held = 0; private count = 0; private padding = 0;
  constructor(private readonly b: Uint8Array, public at: number) {}
  private fill() {
    while (this.count <= 16) {
      let byte = this.b[this.at];
      if (byte === undefined || (byte === 0xff && this.b[this.at + 1] !== 0)) { byte = 0; this.padding += 8; }
      else this.at += byte === 0xff ? 2 : 1;
      this.held = (this.held << 8 | byte) & 0xffffff; this.count += 8;
    }
  }
  private drop(n: number) { this.count -= n; if (this.count < this.padding) throw new Error('JPEG data is cut short'); }
  symbol(table: Huffman): number {
    this.fill();
    const found = table[this.held >>> (this.count - 16) & 0xffff];
    if (!found) throw new Error('JPEG data is damaged');
    this.drop(found >> 8);
    return found & 255;
  }
  read(n: number): number {
    if (!n) return 0;
    this.fill();
    const value = this.held >>> (this.count - n) & ((1 << n) - 1);
    this.drop(n);
    return value;
  }
  signed(n: number): number { const v = this.read(n); return n && v < 1 << (n - 1) ? v - (1 << n) + 1 : v; }
  /** Drops the bits left before a marker and stands on it. */
  restart(expected: number) {
    this.held = this.count = this.padding = 0;
    while (this.b[this.at] === 0xff && this.b[this.at + 1] === 0xff) this.at++;
    if (this.b[this.at] !== 0xff || this.b[this.at + 1] !== 0xd0 + expected) throw new Error('JPEG data is damaged');
    this.at += 2;
  }
}

/** The Exif orientation, or 1. Programs disagree on whether a texture follows it, so any other one is refused. */
function orientation(d: Buffer): number {
  if (d.length < 14 || d.toString('latin1', 0, 6) !== 'Exif\0\0') return 1;
  const t = d.subarray(6), little = t.toString('latin1', 0, 2) === 'II', u16 = (at: number) => at + 2 > t.length ? 0 : little ? t.readUInt16LE(at) : t.readUInt16BE(at);
  const first = little ? t.readUInt32LE(4) : t.readUInt32BE(4);
  for (let i = 0; i < u16(first); i++) if (u16(first + 2 + i * 12) === 0x0112) return u16(first + 10 + i * 12);
  return 1;
}

export function decodeTextureJpeg(bytes: Uint8Array): { width: number; height: number; rgb: Uint8Array } {
  if (bytes.byteLength > MAX_FILE_BYTES) throw new Error('JPEG exceeds the render byte budget');
  const b = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (b[0] !== 0xff || b[1] !== 0xd8) throw new Error('Not a JPEG');
  const quants: (Uint16Array | undefined)[] = [], dcTables: (Huffman | undefined)[] = [], acTables: (Huffman | undefined)[] = [];
  let width = 0, height = 0, hMax = 1, vMax = 1, progressive = false, interval = 0, scans = 0, adobe = -1, jfif = false, components: Component[] = [];

  /** Decodes one scan and returns where its data ends. */
  const scan = (d: Buffer, start: number): number => {
    const n = d[0];
    if (!components.length || !n || n > components.length || d.length !== 4 + n * 2) throw new Error('JPEG scan is not valid');
    if (++scans > MAX_SCANS) throw new Error('JPEG has too many scans');
    const from = d[1 + n * 2], to = d[2 + n * 2], high = d[3 + n * 2] >> 4, low = d[3 + n * 2] & 15;
    if (progressive ? from > to || to > 63 || low > 13 || (from === 0 ? to !== 0 : n !== 1) || (high !== 0 && high !== low + 1) : from !== 0 || to !== 63 || high || low) throw new Error('JPEG scan is not valid');
    const needsDc = from === 0 && !high, needsAc = to > 0;
    const parts = Array.from({ length: n }, (_, i) => {
      const c = components.find(x => x.id === d[1 + i * 2]), tables = d[2 + i * 2], dc = dcTables[tables >> 4], ac = acTables[tables & 15];
      if (!c || (needsDc && !dc) || (needsAc && !ac)) throw new Error('JPEG scan is not valid');
      const quant = quants[c.tq];
      if (!quant) throw new Error('JPEG has no quantisation table');
      c.quant ??= quant.slice(); c.dc = 0;
      return { c, dc: dc!, ac: ac! };
    });
    if (new Set(parts.map(p => p.c)).size !== n) throw new Error('JPEG scan is not valid');
    const bits = new Bits(b, start), bump = 1 << low;
    let run = 0;
    const block = (c: Component, at: number, dc: Huffman, ac: Huffman) => {
      const q = c.coefficients;
      if (from === 0) {
        if (high) { if (bits.read(1)) q[at] |= bump; }
        else { const size = bits.symbol(dc); if (size > 11) throw new Error('JPEG data is damaged'); c.dc += bits.signed(size); q[at] = c.dc * bump; }
        if (progressive) return;
      }
      let k = Math.max(1, from);
      if (!high) { // The whole value, or its first bits.
        if (run) { run--; return; }
        while (k <= to) {
          const rs = bits.symbol(ac), zeros = rs >> 4, size = rs & 15;
          if (!size) {
            if (zeros === 15) { k += 16; continue; }
            if (zeros && !progressive) throw new Error('JPEG data is damaged');
            run = (1 << zeros) - 1 + bits.read(zeros);
            return;
          }
          k += zeros;
          if (k > to) throw new Error('JPEG data is damaged');
          q[at + ZIGZAG[k++]] = bits.signed(size) * bump;
        }
        return;
      }
      // One more bit for each value already there, with new ones between them.
      const refine = (i: number) => { if (bits.read(1) && !(q[i] & bump)) q[i] += q[i] > 0 ? bump : -bump; };
      if (!run) while (k <= to) {
        const rs = bits.symbol(ac), size = rs & 15;
        let zeros = rs >> 4, value = 0;
        if (size > 1) throw new Error('JPEG data is damaged');
        if (size) value = bits.read(1) ? bump : -bump;
        else if (zeros < 15) { run = (1 << zeros) + bits.read(zeros); break; }
        for (; k <= to; k++) {
          const i = at + ZIGZAG[k];
          if (q[i]) refine(i);
          else if (zeros-- === 0) { q[i] = value; k++; break; }
        }
      }
      if (run) { for (; k <= to; k++) if (q[at + ZIGZAG[k]]) refine(at + ZIGZAG[k]); run--; }
    };
    const alone = n === 1 ? parts[0].c : null;
    const across = alone ? alone.wide : Math.ceil(width / 8 / hMax), units = across * (alone ? alone.high : Math.ceil(height / 8 / vMax));
    for (let unit = 0; unit < units; unit++) {
      if (interval && unit && unit % interval === 0) { bits.restart((unit / interval - 1) % 8); run = 0; for (const p of parts) p.c.dc = 0; }
      const ux = unit % across, uy = Math.floor(unit / across);
      if (alone) block(alone, (uy * alone.stride + ux) * 64, parts[0].dc, parts[0].ac);
      else for (const { c, dc, ac } of parts) for (let y = 0; y < c.v; y++) for (let x = 0; x < c.h; x++) block(c, ((uy * c.v + y) * c.stride + ux * c.h + x) * 64, dc, ac);
    }
    return bits.at;
  };

  for (let at = 2; ;) {
    if (b[at] !== 0xff) throw new Error('JPEG is cut short or damaged');
    while (b[at + 1] === 0xff) at++;
    const marker = b[at + 1];
    if (marker === 0xd9) break;
    if (at + 4 > b.length || marker === undefined || marker < 0xc0 || (marker >= 0xd0 && marker <= 0xd8)) throw new Error('JPEG is cut short or damaged');
    const length = b.readUInt16BE(at + 2), d = b.subarray(at + 4, at + 2 + length);
    if (length < 2 || d.length !== length - 2) throw new Error('JPEG is cut short or damaged');
    at += 2 + length;
    if (marker === 0xdb) for (let i = 0; i < d.length;) {
      const wide = d[i] >> 4, id = d[i++] & 15, size = wide ? 128 : 64;
      if (wide > 1 || id > 3 || i + size > d.length) throw new Error('JPEG quantisation table is not valid');
      const table = new Uint16Array(64);
      for (let k = 0; k < 64; k++) table[ZIGZAG[k]] = wide ? d.readUInt16BE(i + k * 2) : d[i + k];
      quants[id] = table; i += size;
    } else if (marker === 0xc4) for (let i = 0; i < d.length;) {
      const kind = d[i] >> 4, id = d[i++] & 15, counts = d.subarray(i, i + 16), total = counts.reduce((sum: number, v: number) => sum + v, 0);
      if (kind > 1 || id > 3 || counts.length < 16 || total > 256 || i + 16 + total > d.length) throw new Error('JPEG code table is not valid');
      (kind ? acTables : dcTables)[id] = huffman(counts, d.subarray(i + 16, i + 16 + total)); i += 16 + total;
    } else if (marker === 0xdd) { if (d.length !== 2) throw new Error('JPEG is cut short or damaged'); interval = d.readUInt16BE(0); }
    else if (marker === 0xe0) jfif ||= d.toString('latin1', 0, 5) === 'JFIF\0';
    else if (marker === 0xe1) { if (orientation(d) > 1) throw new Error('it is stored turned'); }
    else if (marker === 0xee) { if (d.length >= 12 && d.toString('latin1', 0, 5) === 'Adobe') adobe = d[11]; }
    else if (marker === 0xda) at = scan(d, at);
    else if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc8 && marker !== 0xcc) {
      if (marker > 0xc2) throw new Error('its JPEG coding is not read');
      if (components.length || d.length < 6 || d.length !== 6 + d[5] * 3) throw new Error('JPEG frame is not valid');
      if (d[0] !== 8) throw new Error('only 8-bit JPEG is read');
      if (d[5] !== 1 && d[5] !== 3) throw new Error('only grey and three-colour JPEG is read');
      height = d.readUInt16BE(1); width = d.readUInt16BE(3); progressive = marker === 0xc2;
      if (!width || !height || Math.max(width, height) > MAX_SIDE) throw new Error('JPEG dimensions exceed the render budget');
      const read = Array.from({ length: d[5] }, (_, i) => ({ id: d[6 + i * 3], h: d[7 + i * 3] >> 4, v: d[7 + i * 3] & 15, tq: d[8 + i * 3] }));
      if (read.length === 1) read[0].h = read[0].v = 1; // One component is never interleaved.
      if (read.some(c => !c.h || !c.v || c.h > 4 || c.v > 4 || c.tq > 3) || new Set(read.map(c => c.id)).size !== read.length || read.reduce((sum, c) => sum + c.h * c.v, 0) > 10) throw new Error('JPEG frame is not valid');
      hMax = Math.max(...read.map(c => c.h)); vMax = Math.max(...read.map(c => c.v));
      if (read.some(c => hMax % c.h || vMax % c.v)) throw new Error('its colour sampling is not read');
      components = read.map(c => {
        const stride = Math.ceil(width / 8 / hMax) * c.h;
        return { ...c, wide: Math.ceil(Math.ceil(width * c.h / hMax) / 8), high: Math.ceil(Math.ceil(height * c.v / vMax) / 8), stride, coefficients: new Int16Array(stride * Math.ceil(height / 8 / vMax) * c.v * 64), quant: null, dc: 0 };
      });
    } else if (marker === 0xcc || marker === 0xdc) throw new Error('its JPEG coding is not read');
  }
  if (!components.length || components.some(c => !c.quant)) throw new Error('JPEG is cut short or damaged');

  const planes = components.map(c => plane(c, width, height, hMax, vMax)), rgb = new Uint8Array(width * height * 3), clamp = (v: number) => v < 0 ? 0 : v > 255 ? 255 : Math.floor(v + 0.5);
  // As in browsers, a JFIF mark decides first, then Adobe's. Without either, a file that calls its colours R, G and B holds them as they are.
  const plain = components.length === 3 && !jfif && (adobe >= 0 ? adobe === 0 : components.map(c => c.id).join() === '82,71,66');
  const rows = planes.map(() => new Float64Array(width));
  for (let y = 0, o = 0; y < height; y++) {
    planes.forEach((p, i) => p(y, rows[i]));
    for (let x = 0; x < width; x++, o += 3) {
      const a = rows[0][x];
      if (components.length === 1) { rgb[o] = rgb[o + 1] = rgb[o + 2] = a; continue; }
      const cb = rows[1][x], cr = rows[2][x];
      if (plain) { rgb[o] = clamp(a); rgb[o + 1] = clamp(cb); rgb[o + 2] = clamp(cr); continue; }
      rgb[o] = clamp(a + 1.402 * (cr - 128)); rgb[o + 1] = clamp(a - 0.344136286 * (cb - 128) - 0.714136286 * (cr - 128)); rgb[o + 2] = clamp(a + 1.772 * (cb - 128));
    }
  }
  return { width, height, rgb };
}

/** One component's samples, 0 to 255, and a reader that spreads row `y` over the picture's full width. */
function plane(c: Component, width: number, height: number, hMax: number, vMax: number) {
  const across = c.stride * 8, samples = new Uint8Array(across * c.high * 8), half = new Float64Array(64), quant = c.quant!;
  for (let by = 0; by < c.high; by++) for (let bx = 0; bx < c.wide; bx++) {
    const from = (by * c.stride + bx) * 64, to = (by * across + bx) * 8, q = c.coefficients;
    half.fill(0);
    for (let v = 0; v < 8; v++) for (let u = 0; u < 8; u++) {
      const value = q[from + v * 8 + u] * quant[v * 8 + u];
      if (value) for (let x = 0; x < 8; x++) half[v * 8 + x] += value * BASIS[x * 8 + u];
    }
    for (let y = 0; y < 8; y++) for (let x = 0; x < 8; x++) {
      let sum = 128.5;
      for (let v = 0; v < 8; v++) sum += half[v * 8 + x] * BASIS[y * 8 + v];
      samples[to + y * across + x] = sum < 0 ? 0 : sum > 255 ? 255 : sum;
    }
  }
  // As libjpeg does, colour stored at half size is smoothed: samples sit in the middle of the texels they cover, and
  // the value goes evenly from one middle to the next. At any other size, or at most two samples wide, each is repeated.
  const wider = hMax / c.h, taller = vMax / c.v, smooth = wider <= 2 && taller <= 2 && (wider === 1 || Math.ceil(width / wider) > 2);
  const place = (length: number, factor: number, max: number) => {
    const last = Math.ceil(length * factor / max) - 1;
    return Array.from({ length }, (_, i) => {
      const at = smooth ? (i + 0.5) * factor / max - 0.5 : Math.floor(i * factor / max), low = Math.floor(at);
      return [Math.max(0, low), Math.min(last, low + 1), at - low] as const;
    });
  };
  const xs = place(width, c.h, hMax), ys = place(height, c.v, vMax);
  return (y: number, out: Float64Array) => {
    const [y0, y1, fy] = ys[y], top = y0 * across, bottom = y1 * across;
    for (let x = 0; x < width; x++) {
      const [x0, x1, fx] = xs[x];
      out[x] = (samples[top + x0] * (1 - fx) + samples[top + x1] * fx) * (1 - fy) + (samples[bottom + x0] * (1 - fx) + samples[bottom + x1] * fx) * fy;
    }
  };
}
