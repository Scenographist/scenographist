/**
 * Try a revised camera path before saving it (#578): an orbit about a pivot, with
 * its loop seam, the cues that fall on it and the shot's continuity marks. Pure
 * and read-only. An orbit is saved as an ordinary dolly, which older builds read.
 */
import { ticksToFrames } from "../../playback/ticks";
import { compareCues, scoreOf } from "../../playback/score";
import type { Scene } from "../../scene";
import { add, deg, rotate, sub, type Vec3 } from "../geometry";
import { dollyPose, inFrustum } from "./optics";
import { cameraParamsSchema, filmSettings, type Shot } from "./schema";

export type Dolly = NonNullable<Shot["dolly"]>;
type Pose = Dolly["start"];
const length = (v: Vec3) => Math.hypot(v.x, v.y, v.z);
const STEP_DEG = 2;
const SAMPLES = 200;

/** Where the camera is at `s` from 0 to 1. Follows the saved path points when they join start to end. */
export function pathPose(d: Dolly, s: number): Pose {
  const straight = dollyPose(d.start, d.end, s), n = d.path.length - 1;
  if (n < 1 || length(sub(d.path[0], d.start.position)) > 1e-6 || length(sub(d.path[n], d.end.position)) > 1e-6) return straight;
  const at = Math.min(n - 1, Math.floor(s * n)), t = s * n - at, a = d.path[at], b = d.path[at + 1];
  return { rotation: straight.rotation, position: { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t, z: a.z + (b.z - a.z) * t } };
}

export type OrbitResult = { ok: true; dolly: Dolly; radius_m: number } | { ok: false; reason: string };
/**
 * A level orbit about a pivot from a starting pose, keeping the same aim relative
 * to it. Positive sweep is counter-clockwise seen from above. Yaw is applied
 * before roll in this scene, so adding to it is exact only for a camera without roll.
 */
export function orbit(start: Pose, pivot: Vec3, sweep_deg: number): OrbitResult {
  if (!Number.isFinite(sweep_deg) || sweep_deg === 0 || Math.abs(sweep_deg) > 360) return { ok: false, reason: "Enter a turn between -360 and 360 degrees, other than 0." };
  if (start.rotation.z % 360 !== 0) return { ok: false, reason: "This camera is rolled. An orbit can only be previewed for a camera without roll." };
  const radius_m = Math.hypot(start.position.x - pivot.x, start.position.z - pivot.z);
  if (radius_m < 0.01) return { ok: false, reason: "The camera is directly above, below or at the pivot. Choose another pivot." };
  const at = (turn: number): Pose => ({
    position: add(pivot, rotate(sub(start.position, pivot), { x: 0, y: turn, z: 0 })),
    rotation: { ...start.rotation, y: start.rotation.y + turn },
  });
  const steps = Math.ceil(Math.abs(sweep_deg) / STEP_DEG), end = at(sweep_deg);
  const path = Array.from({ length: steps + 1 }, (_, i) => (i === steps ? end.position : at((sweep_deg * i) / steps).position));
  return { ok: true, radius_m, dolly: { start, end, path } };
}

const angle = (a: Vec3, b: Vec3) => deg(Math.acos(Math.min(1, Math.max(-1, (a.x * b.x + a.y * b.y + a.z * b.z) / (length(a) * length(b))))));

export interface MarkReport {
  objectId: string; role: string; position_m: Vec3 | null;
  /** Share of the path with the mark's centre in frame, 0 to 1. Whether something hides it is not checked. */
  inFrame: number | null;
  /** In frame all along the saved shot, but not all along this path. */
  newlyLost: boolean;
  nearest_m: number | null;
}
export interface CueReport { cueId: string; label: string | null; stopId: string | null; tick: number; frame: number; s: number; position_m: Vec3; waitsForGo: boolean }
export interface PathReport {
  format: "scenographist.path-preview/1";
  sceneId: string; revision: number; shotId: string; shotNumber: number; cameraId: string;
  dolly: Dolly; length_m: number;
  seam: { gap_m: number; aim_deg: number; meets: boolean };
  marks: MarkReport[]; cues: CueReport[]; unsupported: string[];
}

/** Everything the preview says about one path for one shot. Null when the shot or its camera is gone. */
export function pathReport(scene: Scene, shotId: string, dolly: Dolly): PathReport | null {
  const shot = filmSettings(scene).shots.find(s => s.id === shotId);
  const camera = scene.objects.find(o => o.id === shot?.cameraId && o.kind === "camera");
  const params = cameraParamsSchema.safeParse(camera?.params);
  if (!shot || !camera || !params.success) return null;
  const optics = { ...params.data, focalLength: shot.lens };
  const poses = (d: Dolly) => Array.from({ length: SAMPLES + 1 }, (_, i) => pathPose(d, i / SAMPLES));
  const next = poses(dolly);
  const saved = shot.dolly ? poses(shot.dolly) : [{ position: camera.position, rotation: camera.rotation }];

  const marks = (shot.continuity?.marks ?? []).map(({ objectId, role }): MarkReport => {
    const position = scene.objects.find(o => o.id === objectId)?.position;
    if (!position) return { objectId, role, position_m: null, inFrame: null, newlyLost: false, nearest_m: null };
    const sees = (p: Pose) => inFrustum(p, optics, position);
    const seen = next.filter(sees).length;
    return { objectId, role, position_m: { ...position }, inFrame: seen / next.length, newlyLost: seen < next.length && saved.every(sees),
      nearest_m: Math.min(...next.map(p => length(sub(p.position, position)))) };
  });

  const unsupported = [
    "The path moves at a constant speed. Easing is not previewed.",
    "USD, model and plan exports keep the camera at its set position. Only the shot board carries the path.",
  ];
  const cues: CueReport[] = [], range = shot.continuity?.range, read = scoreOf(scene);
  if (!range) unsupported.push("This shot has no frame range, so cues can't be placed on the path.");
  else if (read.status === "unsupported" || read.status === "invalid") unsupported.push("The saved score can't be read, so cues are not shown.");
  else if (read.status === "ok") {
    const { score } = read, rate = range.rate;
    const sameRate = rate.num * score.frameRate.den === score.frameRate.num * rate.den;
    unsupported.push(sameRate ? "Frame 0 of the shot is taken as the start of the score."
      : "The shot and the score use different frame rates, so cues are not placed.");
    for (const cue of sameRate ? score.cues : []) {
      if (cue.trigger.type === "zone-entry") {
        unsupported.push(`Cue ${cue.id} starts when a visitor enters a zone, so it has no fixed place on the path.`);
        continue;
      }
      const tick = cue.trigger.at, frame = ticksToFrames(tick, rate), into = frame - range.firstFrame;
      if (into < 0 || into >= range.frameCount) continue;
      const s = range.frameCount > 1 ? into / (range.frameCount - 1) : 0;
      cues.push({ cueId: cue.id, label: cue.label ?? null, stopId: cue.stopId ?? null, tick, frame, s, position_m: pathPose(dolly, s).position, waitsForGo: cue.trigger.type === "manual" });
    }
    const order = new Map(score.cues.map(cue => [cue.id, cue]));
    cues.sort((a, b) => compareCues({ tick: a.tick, cue: order.get(a.cueId)! }, { tick: b.tick, cue: order.get(b.cueId)! }));
  }

  const view = (p: Pose, v: Vec3) => rotate(v, p.rotation), forward = { x: 0, y: 0, z: -1 }, up = { x: 0, y: 1, z: 0 };
  const gap_m = length(sub(dolly.end.position, dolly.start.position));
  const aim_deg = Math.max(angle(view(dolly.start, forward), view(dolly.end, forward)), angle(view(dolly.start, up), view(dolly.end, up)));
  return {
    format: "scenographist.path-preview/1", sceneId: scene.id, revision: scene.revision, shotId: shot.id, shotNumber: shot.number, cameraId: camera.id, dolly,
    length_m: next.slice(1).reduce((n, p, i) => n + length(sub(p.position, next[i].position)), 0),
    seam: { gap_m, aim_deg, meets: gap_m < 0.001 && aim_deg < 0.1 }, marks, cues, unsupported,
  };
}
