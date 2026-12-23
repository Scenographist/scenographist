import type { Scene, SceneObject } from "../../scene";
import { partVisible } from "../../part-tree";
import { add, openingType, rotate, sub, unrotate, type Vec3 } from "../geometry";
import { analyzeJourneys } from "./journeys";
import { experienceOf } from "./saved";
import { compareSightlines, sightlineStateFromTake, type SightlineSampleSet } from "./sightline-comparison";

/** Turns two saved takes into the inputs of compareSightlines (#557). Reads only. */
export interface SightlineVisit { id: string; name: string; eye: Vec3; intent: "reveal" | "conceal" }
/** A flat grid of target points parallel to the display, centred on the opening in take A. */
export interface TargetGrid { behindM: number; widthM: number; heightM: number; columns: number; rows: number }
export interface SightlineSetup { visits: SightlineVisit[]; grid: TargetGrid }
export interface ReviewTake { id: string; snapshot: Scene }
export interface DisplayPair { frameId: string; apertureId: string; label: string }

const isWall = (object: SceneObject) => object.kind === "box" || object.kind === "wall";
const ignoredGroups = ["world", "lights", "cameras"];
const ignoredKinds = ["volume", "opening"];

/** Display openings present in both takes. Doors belong to the visitor route, not to a display. */
export function displayPairs(a: Scene, b: Scene): DisplayPair[] {
  const later = new Map(b.objects.map(object => [object.id, object]));
  const earlier = new Map(a.objects.map(object => [object.id, object]));
  return a.objects.flatMap(aperture => {
    const frame = aperture.parentId ? earlier.get(aperture.parentId) : undefined;
    const next = later.get(aperture.id);
    if (aperture.kind !== "opening" || openingType(aperture) === "door" || !frame || !isWall(frame) ||
      next?.kind !== "opening" || next.parentId !== frame.id || !later.has(frame.id)) return [];
    return [{ frameId: frame.id, apertureId: aperture.id, label: `${frame.name} · ${aperture.name}` }];
  });
}

function openingCentre(scene: Scene, pair: DisplayPair) {
  const frame = scene.objects.find(object => object.id === pair.frameId);
  const aperture = scene.objects.find(object => object.id === pair.apertureId);
  if (!frame || !aperture) throw new Error("The display is unavailable in this take");
  return { frame, centre: aperture.position };
}

/** Editable starting positions, not measurements: two eyes 2 m in front, 15 targets 2 m behind. */
export function startingSetup(a: Scene, pair: DisplayPair): SightlineSetup {
  const { frame, centre } = openingCentre(a, pair);
  const eye = (across: number) => ({ ...add(centre, rotate({ x: across, y: 0, z: -2 }, frame.rotation)), y: 1.2 });
  return {
    visits: [
      { id: "visit-1", name: "First visit", eye: eye(0), intent: "conceal" },
      { id: "visit-2", name: "Second visit", eye: eye(0.5), intent: "reveal" },
    ],
    grid: { behindM: 2, widthM: 3.2, heightM: 1, columns: 5, rows: 3 },
  };
}

export function gridTargets(a: Scene, pair: DisplayPair, grid: TargetGrid) {
  const { frame, centre } = openingCentre(a, pair);
  if (![grid.columns, grid.rows].every(n => Number.isInteger(n) && n >= 1 && n <= 9)) {
    throw new Error("Use 1 to 9 target columns and rows");
  }
  if (![grid.behindM, grid.widthM, grid.heightM].every(Number.isFinite) || grid.widthM < 0 || grid.heightM < 0) {
    throw new Error("Target distances must be finite, and the grid size cannot be negative");
  }
  const at = (index: number, count: number, span: number) => count === 1 ? 0 : (index / (count - 1) - 0.5) * span;
  // Highest row first, as read on screen.
  return Array.from({ length: grid.rows * grid.columns }, (_, i) => {
    const column = i % grid.columns, row = Math.floor(i / grid.columns);
    const local = { x: at(column, grid.columns, grid.widthM), y: -at(row, grid.rows, grid.heightM), z: grid.behindM };
    return { id: `r${row + 1}c${column + 1}`, row, column, point: add(centre, rotate(local, frame.rotation)) };
  });
}

/** Columns run along the display's own X axis; true when that reads right to left from this eye. */
export function columnsReversed(a: Scene, pair: DisplayPair, grid: TargetGrid, eye: Vec3) {
  const { frame, centre } = openingCentre(a, pair);
  return unrotate(sub(eye, centre), frame.rotation).z < grid.behindM;
}

function stateOf(take: ReviewTake, pair: DisplayPair) {
  const { objects } = take.snapshot;
  const index = new Map(objects.map(object => [object.id, object]));
  const pierced = new Set(objects.flatMap(object =>
    object.kind === "opening" && object.id !== pair.apertureId && object.parentId && partVisible(objects, object, index)
      ? [object.parentId] : []));
  // The comparison models one opening. Another in the same wall would be reported as solid.
  if (pierced.has(pair.frameId)) throw new Error("This wall has another visible opening, so its sightlines cannot be compared yet");
  const blockerIds = objects.filter(object => object.id !== pair.frameId && object.id !== pair.apertureId &&
    !ignoredGroups.includes(object.group) && !ignoredKinds.includes(object.kind) &&
    partVisible(objects, object, index)).map(object => object.id);
  const state = sightlineStateFromTake(take.snapshot, take.id, { ...pair, blockerIds });
  return {
    ...state,
    // Another wall's box includes its openings: a hit there may pass through one, so it stays unknown.
    blockers: state.blockers.map(blocker => pierced.has(blocker.id) ?
      { ...blocker, geometry: "unknown-with-bounds" as const } : blocker),
  };
}

function routesOf(scene: Scene) {
  const plan = experienceOf(scene);
  if (!plan) return [];
  const analysis = analyzeJourneys(plan, scene);
  return plan.routes.map(route => {
    const measured = analysis.routes.find(row => row.id === route.id)!;
    return {
      id: route.id, name: route.name, targetWidthM: route.targetWidthM, lengthM: measured.lengthM,
      blockedBy: measured.conflicts.filter(row => row.corridorIntersects).map(row => row.objectId),
    };
  });
}

/** Sightlines and, separately, the saved visitor routes for the same two takes. */
export function reviewSightlines(a: ReviewTake, b: ReviewTake, pair: DisplayPair, setup: SightlineSetup) {
  const targets = gridTargets(a.snapshot, pair, setup.grid);
  const samples: SightlineSampleSet = {
    id: `grid-${setup.grid.columns}x${setup.grid.rows}`,
    visits: setup.visits.map(({ id, eye, intent }) => ({ id, eye, intent })),
    targets: targets.map(({ id, point }) => ({ id, point })),
  };
  const states = [stateOf(a, pair), stateOf(b, pair)] as const;
  const comparison = compareSightlines(...states, samples);
  const before = routesOf(a.snapshot), after = routesOf(b.snapshot);
  const routes = Array.from(new Set([...before, ...after].map(route => route.id))).map(id => ({
    id, before: before.find(route => route.id === id) ?? null, after: after.find(route => route.id === id) ?? null,
  }));
  return { comparison, targets, eyes: setup.visits.map(visit => visit.eye), frames: [states[0].frame, states[1].frame] as const, routes };
}
export type SightlineReview = ReturnType<typeof reviewSightlines>;
