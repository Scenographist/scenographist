/**
 * Silent review file (#392): the scene-linear masters, view-transformed once
 * (sRGB / Standard), encoded with the local ffmpeg/libx264 as H.264 yuv420p,
 * BT.709 tagged, no audio stream. Decoding and probing use ffmpeg/ffprobe.
 */
import { spawnSync } from 'node:child_process';
import { toDisplay } from './color';
import { readExr } from './exr';
import type { FrameRate } from './timebase';

export const REVIEW_ENCODER = { tool: 'ffmpeg', codec: 'libx264', pixelFormat: 'yuv420p', crf: 10, colour: 'bt709 matrix, bt709 primaries, sRGB transfer, limited range' } as const;

export function toolVersion(tool: 'ffmpeg' | 'ffprobe'): string | null {
  const r = spawnSync(tool, ['-hide_banner', '-version'], { encoding: 'utf8' });
  return r.status === 0 ? r.stdout.split('\n')[0].trim() : null;
}

/** Display frames from EXR masters: the view transform is applied here and only here. */
export function displayFramesFromMasters(masters: Uint8Array[]) {
  return masters.map(m => { const img = readExr(m); return { width: img.width, height: img.height, rgb: toDisplay(img.linear, img.width, img.height) }; });
}

export function encodeReview(frames: { width: number; height: number; rgb: Uint8Array }[], rate: FrameRate, outFile: string) {
  const { width, height } = frames[0];
  const r = spawnSync('ffmpeg', ['-v', 'error', '-y', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-s', `${width}x${height}`, '-framerate', `${rate.num}/${rate.den}`, '-i', '-',
    '-an', '-vf', 'scale=out_color_matrix=bt709:out_range=tv,format=yuv420p', '-c:v', 'libx264', '-preset', 'medium', '-crf', String(REVIEW_ENCODER.crf), '-threads', '1',
    '-colorspace', 'bt709', '-color_primaries', 'bt709', '-color_trc', 'iec61966-2-1', '-color_range', 'tv', '-fflags', '+bitexact', '-flags:v', '+bitexact', '-map_metadata', '-1', outFile],
  { input: Buffer.concat(frames.map(f => Buffer.from(f.rgb))), maxBuffer: 1 << 28 });
  if (r.status !== 0) throw new Error(`ffmpeg failed: ${String(r.stderr).trim()}`);
}

export interface ReviewProbe { streams: { codec_type: string; codec_name: string; width?: number; height?: number; r_frame_rate?: string; nb_read_frames?: string; color_transfer?: string }[]; duration: number; frameTimes: number[] }
export function probeReview(file: string): ReviewProbe {
  const s = spawnSync('ffprobe', ['-v', 'error', '-count_frames', '-show_entries', 'stream=codec_type,codec_name,width,height,r_frame_rate,nb_read_frames,color_transfer:format=duration', '-of', 'json', file], { encoding: 'utf8' });
  const f = spawnSync('ffprobe', ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'frame=pts_time', '-of', 'csv=p=0', file], { encoding: 'utf8' });
  if (s.status !== 0 || f.status !== 0) throw new Error(`ffprobe failed: ${s.stderr || f.stderr}`);
  const j = JSON.parse(s.stdout);
  return { streams: j.streams, duration: Number(j.format.duration), frameTimes: f.stdout.split('\n').filter(Boolean).map(l => Number(l.split(',')[0])) };
}
/** Decodes every frame back to 8-bit sRGB RGB with the matching BT.709 limited-range matrix. */
export function decodeReview(file: string, width: number, height: number): Uint8Array[] {
  const r = spawnSync('ffmpeg', ['-v', 'error', '-i', file, '-vf', 'scale=in_color_matrix=bt709:in_range=tv,format=rgb24', '-f', 'rawvideo', '-'], { maxBuffer: 1 << 28 });
  if (r.status !== 0) throw new Error(`ffmpeg decode failed: ${String(r.stderr)}`);
  const size = width * height * 3, out: Uint8Array[] = [];
  for (let o = 0; o + size <= r.stdout.length; o += size) out.push(Uint8Array.from(r.stdout.subarray(o, o + size)));
  return out;
}
