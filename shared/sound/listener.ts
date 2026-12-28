/**
 * Listener and attenuation (#387). Pure maths shared by the browser preview
 * and the offline renderer, so a fixture measured offline uses the same curve
 * the preview configures.
 *
 * Distance: the Web Audio "inverse" model with explicit limits,
 *   d' = clamp(d, ref, max)
 *   gain = ref / (ref + rolloff · (d' − ref))
 * so gain is exactly 1 at or inside the reference distance (no singularity
 * when source and listener coincide) and stops falling at the far limit.
 *
 * Panning: equal power on the listener's horizontal plane,
 *   p = right / sqrt(right² + forward²) ∈ [−1, 1],
 *   L = cos((p + 1)·π/4), R = sin((p + 1)·π/4).
 * A source straight ahead, behind, above or at the listener's own position
 * pans centre. This is a stereo monitor model, not binaural rendering.
 */
import type { Vec3 } from "../lens/geometry";
import type { DistanceModel } from "./layout";

export interface ListenerPose {
  position: Vec3;
  forward: Vec3;
  up: Vec3;
  right: Vec3;
  /** Set when the input orientation could not be used as given and a fallback was applied. */
  degenerate: null | "no_forward" | "up_parallel_to_forward" | "non_finite";
}

const EPS = 1e-9;
const sub = (a: Vec3, b: Vec3): Vec3 => ({
  x: a.x - b.x,
  y: a.y - b.y,
  z: a.z - b.z,
});
const dot = (a: Vec3, b: Vec3) => a.x * b.x + a.y * b.y + a.z * b.z;
const cross = (a: Vec3, b: Vec3): Vec3 => ({
  x: a.y * b.z - a.z * b.y,
  y: a.z * b.x - a.x * b.z,
  z: a.x * b.y - a.y * b.x,
});
const scale = (a: Vec3, s: number): Vec3 => ({
  x: a.x * s,
  y: a.y * s,
  z: a.z * s,
});
const length = (a: Vec3) => Math.hypot(a.x, a.y, a.z);
const finite = (a: Vec3) =>
  Number.isFinite(a.x) && Number.isFinite(a.y) && Number.isFinite(a.z);
export const normalise = (a: Vec3): Vec3 | null => {
  const n = length(a);
  return n > EPS && Number.isFinite(n) ? scale(a, 1 / n) : null;
};

/** The scene's default view direction (−Z) and up (+Y), used when an orientation cannot be resolved. */
export const DEFAULT_FORWARD: Vec3 = { x: 0, y: 0, z: -1 };
export const WORLD_UP: Vec3 = { x: 0, y: 1, z: 0 };

/**
 * A listener at the existing camera: position and target as the takes camera
 * stores them ([x, y, z] arrays) or as vectors. Forward and up are normalised
 * and made orthogonal; a degenerate input falls back explicitly and says so.
 */
export function listenerFromCamera(camera: {
  position: Vec3 | readonly [number, number, number];
  target: Vec3 | readonly [number, number, number];
  up?: Vec3;
}): ListenerPose {
  const v = (p: Vec3 | readonly [number, number, number]): Vec3 =>
    Array.isArray(p) ? { x: p[0], y: p[1], z: p[2] } : (p as Vec3);
  const position = v(camera.position);
  const target = v(camera.target);
  const upIn = camera.up ?? WORLD_UP;
  if (!finite(position) || !finite(target) || !finite(upIn)) {
    const safe = finite(position) ? position : { x: 0, y: 0, z: 0 };
    return {
      position: safe,
      forward: DEFAULT_FORWARD,
      up: WORLD_UP,
      right: cross(DEFAULT_FORWARD, WORLD_UP),
      degenerate: "non_finite",
    };
  }
  let degenerate: ListenerPose["degenerate"] = null;
  let forward = normalise(sub(target, position));
  if (!forward) {
    forward = DEFAULT_FORWARD;
    degenerate = "no_forward";
  }
  // Gram–Schmidt: remove the forward component from up.
  let up = normalise(sub(upIn, scale(forward, dot(upIn, forward))));
  if (!up) {
    // Looking straight along up: borrow world −Z (or +X) as the reference.
    const ref =
      Math.abs(forward.z) < 0.9 ? { x: 0, y: 0, z: -1 } : { x: 1, y: 0, z: 0 };
    up = normalise(sub(ref, scale(forward, dot(ref, forward))))!;
    degenerate ??= "up_parallel_to_forward";
  }
  const right = normalise(cross(forward, up))!;
  return { position, forward, up, right, degenerate };
}

export function distanceGain(distanceM: number, model: DistanceModel): number {
  if (!Number.isFinite(distanceM) || distanceM < 0)
    throw new RangeError("Distance must be a finite, non-negative number");
  const { refDistanceM: ref, maxDistanceM: max, rolloff } = model;
  const d = Math.min(Math.max(distanceM, ref), max);
  return ref / (ref + rolloff * (d - ref));
}

export function equalPowerPan(pan: number): { left: number; right: number } {
  const p = Math.max(-1, Math.min(1, Number.isFinite(pan) ? pan : 0));
  const a = ((p + 1) * Math.PI) / 4;
  return { left: Math.cos(a), right: Math.sin(a) };
}

/** Pan and distance for one point source heard by one listener. Every value is finite. */
export function spatialise(
  listener: ListenerPose,
  source: Vec3,
  model: DistanceModel,
) {
  const rel = sub(source, listener.position);
  const distanceM = length(rel);
  const x = dot(rel, listener.right);
  const f = dot(rel, listener.forward);
  const h = Math.hypot(x, f);
  // Even in angle from side to side, as the Web Audio panner is, so a render matches its preview.
  const pan = h > EPS ? (Math.atan2(x, Math.abs(f)) * 2) / Math.PI : 0;
  const gain = distanceGain(distanceM, model);
  const { left, right } = equalPowerPan(pan);
  return { distanceM, pan, gain, left: left * gain, right: right * gain };
}

export const dbToGain = (db: number) => {
  if (!Number.isFinite(db)) throw new RangeError("Gain in dB must be finite");
  return Math.pow(10, db / 20);
};

/**
 * Room acoustics are not modelled or measured. Every preview, fixture and
 * export carries this label until a measured room record exists.
 */
export const ROOM_ACOUSTICS = {
  state: "unmeasured",
  note: "Dry direct sound only: no reflections, reverberation or room measurement are modelled.",
} as const;
