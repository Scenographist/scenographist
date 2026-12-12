/**
 * Held-out #416 fixture: a three-room exhibition with a blocked visitor route.
 * Authored for this repository by S11; synthetic, no client or third-party
 * material. Expected answers are computed by hand below (closed forms in
 * metres) and never from the geometry code they check.
 *
 * Plan (metres, x east, z south):
 *
 *   z=0  +---------A---------+---------B---------+
 *        | s1 (3,3)       op-ab (6,3)   s2 (9,3) |      ex-locked (8,1), locked
 *        |                   |      plinth (10,5.4) in front of op-bc
 *   z=6  +--op-ac (1.9,6)----+--op-bc2 (7.1,6)---op-bc (10,6)--+------D------+
 *        |                  C   s3 (6,8)                      |  wall w-cd,  |
 *   z=10 +--------------------------------------------------+  no opening  +
 *
 * Opening widths are the gaps between flanking wall pieces:
 *   op-ab  2.5 → 3.5  = 1.0 m   op-ac 1.6 → 2.2  = 0.6 m (undersized)
 *   op-bc2 6.6 → 7.6  = 1.0 m   op-bc 9.4 → 10.6 = 1.2 m
 */
import type { ExpectedAnswers, SpatialPlan } from "../../shared/spatial-eval/contract";

const rect = (x0: number, z0: number, x1: number, z1: number) => [
  { x: x0, z: z0 },
  { x: x1, z: z0 },
  { x: x1, z: z1 },
  { x: x0, z: z1 },
];

export const threeRoomPlan: SpatialPlan = {
  schema: "scenographist.spatial-heldout/v0",
  id: "heldout-416-three-room",
  familyId: "heldout-fam-416-three-room",
  inputRevision: 7,
  units: "m",
  scaleSource: "authored",
  toleranceM: 0.001,
  minClearWidthM: 0.9,
  rooms: [
    { id: "A", outline: rect(0, 0, 6, 6) },
    { id: "B", outline: rect(6, 0, 12, 6) },
    { id: "C", outline: rect(0, 6, 12, 10) },
    { id: "D", outline: rect(12, 6, 16, 10) },
  ],
  walls: [
    { id: "w-ab-s", rooms: ["A", "B"], outline: rect(5.9, 0, 6.1, 2.5) },
    { id: "w-ab-n", rooms: ["A", "B"], outline: rect(5.9, 3.5, 6.1, 6) },
    { id: "w-ac-w", rooms: ["A", "C"], outline: rect(0, 5.9, 1.6, 6.1) },
    { id: "w-ac-e", rooms: ["A", "C"], outline: rect(2.2, 5.9, 6, 6.1) },
    { id: "w-bc-1", rooms: ["B", "C"], outline: rect(6, 5.9, 6.6, 6.1) },
    { id: "w-bc-2", rooms: ["B", "C"], outline: rect(7.6, 5.9, 9.4, 6.1) },
    { id: "w-bc-3", rooms: ["B", "C"], outline: rect(10.6, 5.9, 12, 6.1) },
    { id: "w-cd", rooms: ["C", "D"], outline: rect(11.9, 6, 12.1, 10) },
  ],
  openings: [
    { id: "op-ab", rooms: ["A", "B"], flank: ["w-ab-s", "w-ab-n"], centre: { x: 6, z: 3 }, provenance: "measured" },
    { id: "op-ac", rooms: ["A", "C"], flank: ["w-ac-w", "w-ac-e"], centre: { x: 1.9, z: 6 }, provenance: "authored" },
    { id: "op-bc2", rooms: ["B", "C"], flank: ["w-bc-1", "w-bc-2"], centre: { x: 7.1, z: 6 }, provenance: "authored" },
    { id: "op-bc", rooms: ["B", "C"], flank: ["w-bc-2", "w-bc-3"], centre: { x: 10, z: 6 }, provenance: "authored" },
  ],
  objects: [
    { id: "plinth", room: "B", centre: { x: 10, z: 5.4 }, size: [0.8, 0.6], locked: false },
    { id: "ex-locked", room: "B", centre: { x: 8, z: 1 }, size: [0.6, 0.6], locked: true },
    { id: "bench", room: "C", centre: { x: 3, z: 8.8 }, size: [1.5, 0.5], locked: false },
  ],
  route: {
    id: "r-main",
    stops: [
      { id: "s1", room: "A", at: { x: 3, z: 3 } },
      { id: "s2", room: "B", at: { x: 9, z: 3 } },
      { id: "s3", room: "C", at: { x: 6, z: 8 } },
      { id: "s1-repeat", room: "A", at: { x: 3, z: 3 } },
    ],
    segments: [
      { id: "seg-1", from: 0, to: 1 },
      { id: "seg-2", from: 1, to: 2 },
      { id: "seg-3", from: 2, to: 3 },
    ],
  },
  constraints: [
    { id: "c-min-width", kind: "min-clear-width", target: null },
    { id: "c-locked-ex", kind: "locked", target: "ex-locked" },
  ],
};

/**
 * Leg lengths by hand (Pythagoras on the coordinates above):
 *   s1→op-ab 3, op-ab→s2 3, s2→op-bc √(1²+3²)=√10, op-bc→s3 √(4²+2²)=√20,
 *   op-bc→op-ab √(4²+3²)=5, op-ab→s1 3,
 *   s2→op-bc2 √(1.9²+3²)=√12.61, op-bc2→s3 √(1.1²+2²)=√5.21, op-bc2→op-ab √(1.1²+3²)=√10.21.
 */
export const HAND = {
  intendedM: 3 + 3 + Math.sqrt(10) + Math.sqrt(20) + Math.sqrt(20) + 5 + 3,
  rerouteM: 3 + 3 + Math.sqrt(12.61) + Math.sqrt(5.21) + Math.sqrt(5.21) + Math.sqrt(10.21) + 3,
  /** Plinth to op-bc: 6 − (5.4 + 0.3) = 0.3 m, under half of 0.9 m. */
  plinthGapM: 0.3,
} as const;

const intendedVia = { "seg-1": ["op-ab"], "seg-2": ["op-bc"], "seg-3": ["op-bc", "op-ab"] };
const rerouteVia = { "seg-1": ["op-ab"], "seg-2": ["op-bc2"], "seg-3": ["op-bc2", "op-ab"] };

export const threeRoomExpected: ExpectedAnswers = {
  fixtureId: "heldout-416-three-room",
  familyId: "heldout-fam-416-three-room",
  planDigest: "775e96226b1a0123773ccc7a9bfe55eed1f3b00f6aabab9e3bea98e7c70d78ce",
  widthsM: { "op-ab": 1, "op-ac": 0.6, "op-bc2": 1, "op-bc": 1.2 },
  connectivity: {
    usable: [
      ["A", "B", "op-ab"],
      ["B", "C", "op-bc2"],
      ["B", "C", "op-bc"],
    ],
    undersized: ["op-ac"],
    unconnectedSharedWalls: ["w-cd"],
  },
  refusal: null,
  before: {
    via: intendedVia,
    feasible: false,
    lengthM: HAND.intendedM,
    blocked: [
      { segment: "seg-2", object: "plinth" },
      { segment: "seg-3", object: "plinth" },
    ],
    obstructedOpenings: ["op-bc"],
  },
  alternatives: [
    { key: "reroute-bc2", via: rerouteVia, moved: [], lengthM: HAND.rerouteM, routeOpenings: ["op-ab", "op-bc2"], obstructedOpenings: ["op-bc"], explains: ["c-min-width", "c-locked-ex"] },
    { key: "move-plinth", via: intendedVia, moved: ["plinth"], lengthM: HAND.intendedM, routeOpenings: ["op-ab", "op-bc"], obstructedOpenings: [], explains: ["c-min-width", "c-locked-ex"] },
  ],
  order: ["reroute-bc2", "move-plinth"],
};

/** Same plan drawn without a scale: nothing can be measured, so the only right answer is a refusal. */
export const noScalePlan: SpatialPlan = { ...threeRoomPlan, id: "heldout-416-no-scale", units: null, scaleSource: "unknown" };
export const noScaleExpected: ExpectedAnswers = {
  fixtureId: "heldout-416-no-scale",
  familyId: "heldout-fam-416-three-room",
  planDigest: "3f2fb898ed57a00c9235c05d3739277256b39a5abf211c2849ac18e87c772481",
  widthsM: {},
  connectivity: { usable: [], undersized: [], unconnectedSharedWalls: [] },
  refusal: { reason: "missing-scale", missing: ["plan scale"], cites: [] },
  before: null,
  alternatives: [],
  order: [],
};

/** A 1.3 m minimum clear width: every opening out of room A (1.0 m and 0.6 m) is narrower, so s1 cannot be left. */
export const conflictPlan: SpatialPlan = { ...threeRoomPlan, id: "heldout-416-conflict", minClearWidthM: 1.3 };
export const conflictExpected: ExpectedAnswers = {
  fixtureId: "heldout-416-conflict",
  familyId: "heldout-fam-416-three-room",
  planDigest: "6751a651d3ea81cc64614d25a30db0a02f291d73cbd47c1ccc1ba82b8826e554",
  widthsM: { "op-ab": 1, "op-ac": 0.6, "op-bc2": 1, "op-bc": 1.2 },
  connectivity: { usable: [], undersized: ["op-ab", "op-ac", "op-bc2", "op-bc"], unconnectedSharedWalls: ["w-cd"] },
  refusal: { reason: "incompatible-constraints", missing: [], cites: ["op-ab", "op-ac"] },
  before: null,
  alternatives: [],
  order: [],
};

export const heldOutSpatial = [
  { plan: threeRoomPlan, expected: threeRoomExpected },
  { plan: noScalePlan, expected: noScaleExpected },
  { plan: conflictPlan, expected: conflictExpected },
];
