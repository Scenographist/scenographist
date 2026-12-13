import type { XrSystemLike } from "@shared/xr/vr-session";

/**
 * The browser's WebXR system, if any. Reading it requests nothing: a session
 * starts only from an explicit VrController.enter() on a user action.
 */
export function browserXr(): XrSystemLike | null {
  if (typeof navigator === "undefined") return null;
  const xr = (navigator as Navigator & { xr?: unknown }).xr;
  return xr ? (xr as XrSystemLike) : null;
}
