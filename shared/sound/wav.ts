/**
 * PCM WAV metadata and sample reading for released stems (#387), and a writer
 * used only for silent and impulse test signals. The reader never changes the
 * source bytes: it reads through a DataView and copies samples out.
 */

export type ChannelLayout = "mono" | "stereo";
/** Channel order inside the file, by index. WAV stores interleaved frames in this order. */
export const CHANNEL_ORDER: Record<ChannelLayout, readonly string[]> = {
  mono: ["C"],
  stereo: ["L", "R"],
};

export interface WavInfo {
  encoding: "pcm-int" | "pcm-float";
  bitsPerSample: 16 | 24 | 32;
  sampleRate: number;
  channels: number;
  frames: number;
  dataOffset: number;
  dataBytes: number;
}

export type WavProblem =
  | "not_wav"
  | "no_format"
  | "no_data"
  | "unsupported_encoding"
  | "unsupported_sample_rate"
  | "truncated";

/** Rates a stem may declare. Playback resamples; the stored bytes keep their own rate. */
export const SUPPORTED_SAMPLE_RATES = [
  8000, 11025, 16000, 22050, 24000, 32000, 44100, 48000, 88200, 96000, 176400,
  192000,
] as const;

const tag = (v: DataView, at: number) =>
  String.fromCharCode(
    v.getUint8(at),
    v.getUint8(at + 1),
    v.getUint8(at + 2),
    v.getUint8(at + 3),
  );

export function readWavInfo(
  bytes: Uint8Array,
): WavInfo | { problem: WavProblem } {
  if (bytes.byteLength < 12) return { problem: "not_wav" };
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (tag(v, 0) !== "RIFF" || tag(v, 8) !== "WAVE")
    return { problem: "not_wav" };
  let fmt: Omit<WavInfo, "frames" | "dataOffset" | "dataBytes"> | null = null;
  let blockAlign = 0;
  let at = 12;
  while (at + 8 <= bytes.byteLength) {
    const id = tag(v, at);
    const size = v.getUint32(at + 4, true);
    const body = at + 8;
    if (id === "fmt ") {
      if (size < 16 || body + size > bytes.byteLength)
        return { problem: "truncated" };
      let format = v.getUint16(body, true);
      const channels = v.getUint16(body + 2, true);
      const sampleRate = v.getUint32(body + 4, true);
      blockAlign = v.getUint16(body + 12, true);
      const bits = v.getUint16(body + 14, true);
      // WAVE_FORMAT_EXTENSIBLE: the real format is the first two bytes of the sub-format GUID.
      if (format === 0xfffe) {
        if (size < 40) return { problem: "truncated" };
        format = v.getUint16(body + 24, true);
      }
      const encoding =
        format === 1 ? "pcm-int" : format === 3 ? "pcm-float" : null;
      const okBits =
        encoding === "pcm-float"
          ? bits === 32
          : bits === 16 || bits === 24 || bits === 32;
      if (
        !encoding ||
        !okBits ||
        channels < 1 ||
        blockAlign !== channels * (bits / 8)
      )
        return { problem: "unsupported_encoding" };
      if (!(SUPPORTED_SAMPLE_RATES as readonly number[]).includes(sampleRate))
        return { problem: "unsupported_sample_rate" };
      fmt = {
        encoding,
        bitsPerSample: bits as 16 | 24 | 32,
        sampleRate,
        channels,
      };
    } else if (id === "data") {
      if (!fmt) return { problem: "no_format" };
      if (body + size > bytes.byteLength) return { problem: "truncated" };
      if (size % blockAlign) return { problem: "truncated" };
      return {
        ...fmt,
        frames: size / blockAlign,
        dataOffset: body,
        dataBytes: size,
      };
    }
    at = body + size + (size % 2);
  }
  return { problem: fmt ? "no_data" : "no_format" };
}

/** A sound that is read in parts, so a long one is never held as samples all at once. */
export interface SampleSource {
  channels: number;
  frames: number;
  sampleRate: number;
  /** Frames `from` up to `from + count`, one array for each channel. */
  read(from: number, count: number): Float32Array[];
}
export const sampleSource = (samples: Float32Array[], sampleRate: number): SampleSource => ({
  channels: samples.length, frames: samples[0]?.length ?? 0, sampleRate, read: (from, count) => samples.map((c) => c.subarray(from, from + count)),
});
export const wavSource = (bytes: Uint8Array, info: WavInfo): SampleSource => ({
  channels: info.channels, frames: info.frames, sampleRate: info.sampleRate, read: (from, count) => readWavSamples(bytes, info, from, count),
});

/** Deinterleaved samples in [-1, 1], of the whole file or a part of it. The source bytes are not modified. */
export function readWavSamples(
  bytes: Uint8Array,
  info: WavInfo,
  from = 0,
  count = info.frames - from,
): Float32Array[] {
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const out = Array.from(
    { length: info.channels },
    () => new Float32Array(count),
  );
  const width = info.bitsPerSample / 8;
  for (let f = 0; f < count; f++)
    for (let c = 0; c < info.channels; c++) {
      const at =
        info.dataOffset + ((from + f) * info.channels + c) * width;
      let s: number;
      if (info.encoding === "pcm-float") s = v.getFloat32(at, true);
      else if (width === 2) s = v.getInt16(at, true) / 32768;
      else if (width === 3) {
        const raw =
          v.getUint8(at) |
          (v.getUint8(at + 1) << 8) |
          (v.getUint8(at + 2) << 16);
        s = ((raw << 8) >> 8) / 8388608;
      } else s = v.getInt32(at, true) / 2147483648;
      out[c][f] = s;
    }
  return out;
}

/** 16-bit PCM WAV from deinterleaved channels; used for silent and impulse fixtures. */
export function encodeWav16(
  channels: Float32Array[],
  sampleRate: number,
): Uint8Array {
  const n = channels.length,
    frames = channels[0]?.length ?? 0;
  if (!n || channels.some((c) => c.length !== frames))
    throw new Error("Channels must share a length");
  const dataBytes = frames * n * 2;
  const bytes = new Uint8Array(44 + dataBytes);
  const v = new DataView(bytes.buffer);
  const put = (at: number, s: string) =>
    s.split("").forEach((ch, i) => v.setUint8(at + i, ch.charCodeAt(0)));
  put(0, "RIFF");
  v.setUint32(4, 36 + dataBytes, true);
  put(8, "WAVE");
  put(12, "fmt ");
  v.setUint32(16, 16, true);
  v.setUint16(20, 1, true);
  v.setUint16(22, n, true);
  v.setUint32(24, sampleRate, true);
  v.setUint32(28, sampleRate * n * 2, true);
  v.setUint16(32, n * 2, true);
  v.setUint16(34, 16, true);
  put(36, "data");
  v.setUint32(40, dataBytes, true);
  for (let f = 0; f < frames; f++)
    for (let c = 0; c < n; c++) {
      const s = Math.max(-1, Math.min(1, channels[c][f]));
      v.setInt16(
        44 + (f * n + c) * 2,
        Math.round(s < 0 ? s * 32768 : s * 32767),
        true,
      );
    }
  return bytes;
}
