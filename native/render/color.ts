/**
 * Pinned colour configuration (#391): materials and lights are scene-linear
 * Rec.709; the review output applies the sRGB display, "Standard" view once.
 * The configuration's digest is pinned in the take manifest and recorded in
 * every output, so a preview comparison never relies on an unspecified default.
 */
import { createHash } from 'node:crypto';
import { canonicalJson } from './canonical';

export const COLOR_CONFIG = {
  name: 'scenographist-native-color',
  version: 1,
  working: 'lin_rec709',
  display: 'sRGB',
  view: 'Standard',
  /** Standard view: clamp scene-linear to [0, 1], then the sRGB piecewise encoding; no tone curve. */
  transform: 'clamp01+srgb-oetf',
} as const;
export type ColorConfig = typeof COLOR_CONFIG;
export const COLOR_CONFIG_DIGEST = createHash('sha256').update(canonicalJson(COLOR_CONFIG)).digest('hex');

export const srgbEncode = (linear: number) => {
  const c = Math.min(1, Math.max(0, linear));
  return c <= 0.0031308 ? 12.92 * c : 1.055 * Math.pow(c, 1 / 2.4) - 0.055;
};
export const srgbDecode = (encoded: number) => (encoded <= 0.04045 ? encoded / 12.92 : Math.pow((encoded + 0.055) / 1.055, 2.4));
/** Scene-linear → 8-bit display code value, applied exactly once per output. */
export const displayByte = (linear: number) => Math.round(srgbEncode(linear) * 255);

/** Applies the view transform to a linear RGB float image. */
export function toDisplay(linear: Float32Array, width: number, height: number): Uint8Array {
  const out = new Uint8Array(width * height * 3);
  for (let i = 0; i < out.length; i++) out[i] = displayByte(linear[i]);
  return out;
}
