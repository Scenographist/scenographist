/**
 * X2 (#385): AR entry with a 2D plan fallback, and hit-test results read only
 * inside an active XR frame. Hit poses help with manual placement; they never
 * count as surveyed references.
 */
import type { SessionLike, XrSystemLike } from "./vr-session";
import { finitePoint } from "./calibration";

export type ArEntry = { mode: "ar"; session: SessionLike } | { mode: "plan"; reason: string };

/**
 * Try immersive AR with hit-test; anything else opens the ordinary 2D plan.
 * `overlay` is the page element that stays on screen over the camera, where the browser can do that.
 */
export async function enterAr(xr: XrSystemLike | null | undefined, overlay?: unknown): Promise<ArEntry> {
  if (!xr) return { mode: "plan", reason: "This browser has no WebXR; showing the 2D plan" };
  let supported = false;
  try { supported = await xr.isSessionSupported("immersive-ar"); } catch { supported = false; }
  if (!supported) return { mode: "plan", reason: "This device does not support AR; showing the 2D plan" };
  try {
    const session = await xr.requestSession("immersive-ar", overlay
      ? { requiredFeatures: ["hit-test"], optionalFeatures: ["local-floor", "dom-overlay"], domOverlay: { root: overlay } }
      : { requiredFeatures: ["hit-test"], optionalFeatures: ["local-floor"] });
    return { mode: "ar", session };
  } catch {
    return { mode: "plan", reason: "AR was not allowed or was cancelled; showing the 2D plan" };
  }
}

export interface HitLike { getPose(space: unknown): { transform: { position: { x: number; y: number; z: number } } } | null | undefined }
export interface HitFrameLike { getHitTestResults(source: unknown): HitLike[] }

export type Placement = { kind: "hit"; position: { x: number; y: number; z: number } } | { kind: "manual"; reason: string };

/** Hit results exist only for the frame they came from; outside a frame the reader refuses. */
export class HitReader {
  private frame: HitFrameLike | null = null;
  constructor(private readonly source: unknown, private readonly space: unknown) {}
  /** Call at the start and end of each XR animation frame callback. */
  begin(frame: HitFrameLike) { this.frame = frame; }
  end() { this.frame = null; }
  placement(): Placement {
    if (!this.frame) return { kind: "manual", reason: "No active XR frame: hit results are not available outside a frame" };
    for (const hit of this.frame.getHitTestResults(this.source)) {
      const p = hit.getPose(this.space);
      if (p && finitePoint(p.transform.position)) return { kind: "hit", position: { ...p.transform.position } };
    }
    return { kind: "manual", reason: "No floor found here: place the origin manually" };
  }
}
