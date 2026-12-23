import type { Scene, SceneObject } from "../../scene";
import { partVisible } from "../../part-tree";
import { add, rotate, segmentHitsObject, sub, unrotate, type Vec3 } from "../geometry";

type Box = Pick<SceneObject, "position" | "rotation" | "size">;
const TOUCH_TOLERANCE_M = 1e-9;

export interface ApertureFrame extends Box {
  id: string;
  /** Bounds of the opening in the frame's local XY plane, in metres. */
  aperture: { left: number; right: number; bottom: number; top: number };
}

export interface SightlineBlocker extends Box {
  id: string;
  geometry: "authored-box" | "unknown-with-bounds";
}

export interface SightlineState {
  sceneId: string;
  revision: number;
  takeId: string;
  frame: ApertureFrame;
  blockers: SightlineBlocker[];
}

export interface SightlineSampleSet {
  id: string;
  visits: { id: string; eye: Vec3; intent: "reveal" | "conceal" }[];
  targets: { id: string; point: Vec3 }[];
}

/** Use the actual authored display and child aperture from an immutable scene snapshot. */
export function sightlineStateFromTake(
  scene: Scene,
  takeId: string,
  refs: { frameId: string; apertureId: string; blockerIds: string[] },
): SightlineState {
  const byId = new Map(scene.objects.map(object => [object.id, object]));
  const frame = byId.get(refs.frameId), aperture = byId.get(refs.apertureId);
  if (!frame || !aperture || !["box", "wall"].includes(frame.kind) || aperture.kind !== "opening" ||
    aperture.parentId !== frame.id || frame.provenance !== "exact" || aperture.provenance !== "exact" ||
    !partVisible(scene.objects, aperture, byId) || !partVisible(scene.objects, frame, byId)) {
    throw new Error("The selected display and child aperture must be visible authored geometry");
  }
  const centre = unrotate(sub(aperture.position, frame.position), frame.rotation);
  const tolerance = 1e-9;
  const axes = [{ x: 1, y: 0, z: 0 }, { x: 0, y: 1, z: 0 }, { x: 0, y: 0, z: 1 }];
  if (axes.some(axis => {
    const difference = sub(unrotate(rotate(axis, aperture.rotation), frame.rotation), axis);
    return Math.hypot(difference.x, difference.y, difference.z) > tolerance;
  }) || aperture.size.depth + tolerance < frame.size.depth + 2 * Math.abs(centre.z)) {
    throw new Error("The aperture must align with the display and span its full thickness");
  }
  const blockers = refs.blockerIds.map(id => {
    const object = byId.get(id);
    if (!object || id === frame.id || id === aperture.id || !partVisible(scene.objects, object, byId)) {
      throw new Error(`Obstruction ${id} is unavailable in this take`);
    }
    return { ...object, geometry: object.provenance === "exact" && ["box", "wall"].includes(object.kind) ?
      "authored-box" as const : "unknown-with-bounds" as const };
  });
  return {
    sceneId: scene.id, revision: scene.revision, takeId, blockers,
    frame: {
      id: frame.id, position: frame.position, rotation: frame.rotation, size: frame.size,
      aperture: {
        left: centre.x - aperture.size.width / 2, right: centre.x + aperture.size.width / 2,
        bottom: centre.y - aperture.size.height / 2, top: centre.y + aperture.size.height / 2,
      },
    },
  };
}

function checkVec(point: Vec3) {
  if (![point.x, point.y, point.z].every(Number.isFinite)) throw new Error("Sightline coordinates and rotation must be finite");
}

function checkBox(box: Box) {
  checkVec(box.position);
  checkVec(box.rotation);
  if (![box.size.width, box.size.height, box.size.depth].every(n => Number.isFinite(n) && n > 0)) {
    throw new Error("Sightline obstruction needs positive finite box dimensions");
  }
}

function checkIds(rows: { id: string }[], label: string, max: number) {
  if (!rows.length || rows.length > max || rows.some(row => !row.id.trim()) || new Set(rows.map(row => row.id)).size !== rows.length) {
    throw new Error(`Invalid or repeated ${label} IDs`);
  }
}

/** Closed frame solids span the full depth. A ray touching the aperture edge hits a solid. */
function frameSolids(frame: ApertureFrame): Box[] {
  checkBox(frame);
  const { left, right, bottom, top } = frame.aperture;
  const w = frame.size.width / 2, h = frame.size.height / 2;
  if (![left, right, bottom, top].every(Number.isFinite) || !(-w < left && left < right && right < w && -h < bottom && bottom < top && top < h)) {
    throw new Error("Display aperture must lie strictly within the frame's local width and height");
  }
  const piece = (x1: number, x2: number, y1: number, y2: number): Box => ({
    position: add(frame.position, rotate({ x: (x1 + x2) / 2, y: (y1 + y2) / 2, z: 0 }, frame.rotation)),
    size: { width: x2 - x1, height: y2 - y1, depth: frame.size.depth },
    rotation: frame.rotation,
  });
  return [piece(-w, left, -h, h), piece(right, w, -h, h), piece(left, right, -h, bottom), piece(left, right, top, h)];
}

function evaluate(state: SightlineState, samples: SightlineSampleSet) {
  if (!state.sceneId.trim() || !state.takeId.trim() || !Number.isSafeInteger(state.revision) || state.revision < 0) {
    throw new Error("Sightline comparison requires an identified scene, take and revision");
  }
  const solids = frameSolids(state.frame);
  checkIds([state.frame, ...state.blockers], "obstruction", 257);
  state.blockers.forEach(checkBox);
  const obstructions = [
    ...solids.map(box => ({ id: state.frame.id, geometry: "display-frame" as const, box })),
    ...state.blockers.map(box => ({ id: box.id, geometry: box.geometry, box })),
  ];
  const visits = samples.visits.map(({ id, eye, intent }) => {
    const results = samples.targets.map(({ id: targetId, point }) => {
      const lengthM = Math.hypot(eye.x - point.x, eye.y - point.y, eye.z - point.z);
      let firstHit: { id: string; geometry: typeof obstructions[number]["geometry"]; distanceM: number } | null = null;
      for (const { id, geometry, box } of obstructions) {
        const t = segmentHitsObject(eye, point, box, -TOUCH_TOLERANCE_M);
        if (t === null) continue;
        const distanceM = t * lengthM;
        if (!firstHit || distanceM < firstHit.distanceM ||
          (distanceM === firstHit.distanceM && id < firstHit.id)) firstHit = { id, geometry, distanceM };
      }
      const result = !firstHit ? "visible" as const :
        firstHit.geometry === "unknown-with-bounds" ? "unknown" as const : "blocked" as const;
      return { targetId, result, firstHit };
    });
    return { id, intent, visible: results.filter(r => r.result === "visible").length, results };
  });
  const { width, height, depth } = state.frame.size;
  const { left, right, bottom, top } = state.frame.aperture;
  const frameVolumeM3 = (width * height - (right - left) * (top - bottom)) * depth;
  return { takeId: state.takeId, revision: state.revision, frameVolumeM3, visits };
}

/** Compares the same named, finite sample set in world metres, independently of viewport LOD. */
export function compareSightlines(a: SightlineState, b: SightlineState, samples: SightlineSampleSet) {
  if (a.sceneId !== b.sceneId || a.frame.id !== b.frame.id) throw new Error("Compare the same authored display across takes");
  if (!samples.id.trim()) throw new Error("The sightline sample set needs an ID");
  checkIds(samples.visits, "visit", 32);
  checkIds(samples.targets, "target", 128);
  samples.targets.forEach(({ point }) => checkVec(point));
  for (const { eye } of samples.visits) {
    checkVec(eye);
    if (samples.targets.some(({ point }) => point.x === eye.x && point.y === eye.y && point.z === eye.z)) {
      throw new Error("An eye and target cannot have the same position");
    }
  }
  const before = evaluate(a, samples), after = evaluate(b, samples);
  const changes = before.visits.map((old, i) => ({
    visitId: old.id,
    targets: old.results.flatMap((row, j) => {
      const next = after.visits[i].results[j];
      return row.result === next.result ? [] : [{ id: row.targetId, before: row.result, after: next.result }];
    }),
  }));
  return {
    sceneId: a.sceneId, frameId: a.frame.id, units: "m" as const, sampleSetId: samples.id,
    targetCount: samples.targets.length, touchToleranceM: TOUCH_TOLERANCE_M, before, after, changes,
  };
}
