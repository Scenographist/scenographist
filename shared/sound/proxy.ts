/**
 * A small copy of a stem for previews (#1209): an ordinary IMA ADPCM WAV, four
 * bits a sample, at half the rate when the stem is 44.1 kHz or faster. The
 * original WAV stays the master and is what every export and render uses.
 */
import { sampleSource, type SampleSource } from "./wav";

const STEPS = [7, 8, 9, 10, 11, 12, 13, 14, 16, 17, 19, 21, 23, 25, 28, 31, 34, 37, 41, 45, 50, 55, 60, 66, 73, 80, 88, 97, 107, 118, 130, 143, 157, 173, 190, 209, 230, 253, 279, 307, 337, 371, 408, 449, 494, 544, 598, 658, 724, 796, 876, 963, 1060, 1166, 1282, 1411, 1552, 1707, 1878, 2066, 2272, 2499, 2749, 3024, 3327, 3660, 4026, 4428, 4871, 5358, 5894, 6484, 7132, 7845, 8630, 9493, 10442, 11487, 12635, 13899, 15289, 16818, 18500, 20350, 22385, 24623, 27086, 29794, 32767];
const MOVE = [-1, -1, -1, -1, 2, 4, 6, 8];
const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));
interface State { value: number; index: number }
function decodeStep(s: State, code: number) {
  const step = STEPS[s.index];
  let diff = step >> 3;
  if (code & 1) diff += step >> 2;
  if (code & 2) diff += step >> 1;
  if (code & 4) diff += step;
  s.value = clamp(s.value + (code & 8 ? -diff : diff), -32768, 32767);
  s.index = clamp(s.index + MOVE[code & 7], 0, 88);
  return s.value;
}
function encodeStep(s: State, sample: number) {
  const step = STEPS[s.index];
  let diff = sample - s.value, code = 0;
  if (diff < 0) { code = 8; diff = -diff; }
  if (diff >= step) { code |= 4; diff -= step; }
  if (diff >= step >> 1) { code |= 2; diff -= step >> 1; }
  if (diff >= step >> 2) code |= 1;
  decodeStep(s, code);
  return code;
}

const REACH = 31;
const TAPS = Array.from({ length: 2 * REACH + 1 }, (_, i) => { const k = i - REACH; return k === 0 ? 0.5 : (Math.sin((Math.PI * k) / 2) / (Math.PI * k)) * (0.42 + 0.5 * Math.cos((Math.PI * k) / (REACH + 1)) + 0.08 * Math.cos((2 * Math.PI * k) / (REACH + 1))); });
/** Half the rate, through a low-pass filter so nothing folds back. */
function halved(source: SampleSource): SampleSource {
  const frames = Math.ceil(source.frames / 2);
  return { channels: source.channels, frames, sampleRate: source.sampleRate / 2, read: (from, count) => {
    const start = 2 * from - REACH, lo = Math.max(0, start), hi = Math.min(source.frames, 2 * (from + count - 1) + REACH + 1);
    return source.read(lo, hi - lo).map((part) => {
      const c = new Float64Array(2 * count + 2 * REACH), out = new Float32Array(count);
      c.set(part, lo - start);
      for (let i = 0; i < count; i++) { let v = 0; for (let k = 0; k < TAPS.length; k++) v += TAPS[k] * c[2 * i + k]; out[i] = v; }
      return out;
    });
  } };
}

const BLOCK = 1024, HEADER = 60;
const framesPerBlock = (channels: number) => ((BLOCK - 4 * channels) * 2) / channels + 1;
export const PROXY_TYPE = "audio/wav";
/** The proxy file for a mono or stereo stem. */
export function encodeProxy(samples: Float32Array[], sampleRate: number): Uint8Array {
  if (samples.some((c) => c.length !== samples[0].length)) throw new Error("A preview copy needs one or two channels of the same length");
  return proxyOf(sampleSource(samples, sampleRate));
}
/** The same for a long sound, read one block at a time. */
export function proxyOf(source: SampleSource): Uint8Array {
  const channels = source.channels;
  if (channels < 1 || channels > 2 || !source.frames) throw new Error("A preview copy needs one or two channels of the same length");
  const data = source.sampleRate >= 44_100 && source.sampleRate % 2 === 0 ? halved(source) : source, rate = data.sampleRate;
  const frames = data.frames, per = framesPerBlock(channels), blocks = Math.ceil(frames / per), bytes = new Uint8Array(HEADER + blocks * BLOCK), v = new DataView(bytes.buffer);
  const put = (at: number, s: string) => { for (let i = 0; i < s.length; i++) bytes[at + i] = s.charCodeAt(i); };
  put(0, "RIFF"); v.setUint32(4, bytes.length - 8, true); put(8, "WAVEfmt "); v.setUint32(16, 20, true); v.setUint16(20, 0x11, true); v.setUint16(22, channels, true); v.setUint32(24, rate, true);
  v.setUint32(28, Math.round((rate * BLOCK) / per), true); v.setUint16(32, BLOCK, true); v.setUint16(34, 4, true); v.setUint16(36, 2, true); v.setUint16(38, per, true);
  // The last block is padded; `fact` says how many frames are real.
  put(40, "fact"); v.setUint32(44, 4, true); v.setUint32(48, frames, true); put(52, "data"); v.setUint32(56, blocks * BLOCK, true);
  let start = 0, part: Float32Array[] = [];
  const pcm = (c: number, i: number) => Math.round(clamp(part[c][Math.min(i, frames - 1) - start], -1, 1) * 32767), states: State[] = Array.from({ length: channels }, () => ({ value: 0, index: 0 }));
  for (let b = 0; b < blocks; b++) {
    const at = HEADER + b * BLOCK;
    start = b * per;
    part = data.read(start, Math.min(per, frames - start));
    states.forEach((s, c) => { s.value = pcm(c, start); v.setInt16(at + 4 * c, s.value, true); bytes[at + 4 * c + 2] = s.index; });
    // Eight samples of one channel, then eight of the next.
    for (let i = 0; i < per - 1; i++) states.forEach((s, c) => { const code = encodeStep(s, pcm(c, start + 1 + i)); bytes[at + 4 * channels + Math.floor(i / 8) * 4 * channels + 4 * c + ((i % 8) >> 1)] |= i % 2 ? code << 4 : code; });
  }
  return bytes;
}
export interface Proxy { sampleRate: number; frames: number; samples: Float32Array[] }
/** Reads a preview copy, or null when it is not one of ours. Browsers do not decode this format themselves. */
export function decodeProxy(bytes: Uint8Array): Proxy | null {
  if (bytes.length < HEADER) return null;
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength), text = (at: number, n: number) => String.fromCharCode(...Array.from(bytes.subarray(at, at + n)));
  const channels = v.getUint16(22, true), frames = v.getUint32(48, true), size = v.getUint32(56, true);
  if (text(0, 4) !== "RIFF" || text(8, 8) !== "WAVEfmt " || v.getUint16(20, true) !== 0x11 || text(40, 4) !== "fact" || text(52, 4) !== "data" || channels < 1 || channels > 2) return null;
  const per = framesPerBlock(channels), blocks = size / BLOCK;
  if (v.getUint16(32, true) !== BLOCK || v.getUint16(38, true) !== per || !frames || blocks !== Math.ceil(frames / per) || bytes.length !== HEADER + size) return null;
  const samples = Array.from({ length: channels }, () => new Float32Array(frames));
  for (let b = 0; b < blocks; b++) for (let c = 0; c < channels; c++) {
    const at = HEADER + b * BLOCK, s: State = { value: v.getInt16(at + 4 * c, true), index: Math.min(88, bytes[at + 4 * c + 2]) }, out = samples[c];
    out[b * per] = s.value / 32768;
    for (let i = 0; i < per - 1 && b * per + 1 + i < frames; i++) { const byte = bytes[at + 4 * channels + Math.floor(i / 8) * 4 * channels + 4 * c + ((i % 8) >> 1)]; out[b * per + 1 + i] = decodeStep(s, i % 2 ? byte >> 4 : byte & 15) / 32768; }
  }
  return { sampleRate: v.getUint32(24, true), frames, samples };
}
