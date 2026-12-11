/**
 * Mocked #416 responses: hand-written stand-ins for the geometry owner's
 * generator, so the evaluator can be tested before that generator exists.
 * None of these is a model output. `seed` only selects among fixed answers.
 */
import type { SpatialResponse } from "../../shared/spatial-eval/contract";
import { HAND } from "./doorway-fixture";

const base = (fixtureId: string, seed: number, source: string): SpatialResponse => ({
  schema: "scenographist.spatial-response/v0-local",
  fixtureId,
  inputRevision: 7,
  seed,
  source,
  refusal: null,
  candidates: [],
});
const explains = ["c-min-width", "c-locked-ex"];
const reroute = {
  id: "cand-1",
  ops: [],
  route: [
    { segment: "seg-1", via: ["op-ab"] },
    { segment: "seg-2", via: ["op-bc2"] },
    { segment: "seg-3", via: ["op-bc2", "op-ab"] },
  ],
  lengthBeforeM: HAND.intendedM,
  lengthAfterM: HAND.rerouteM,
  moved: [],
  explains,
};
const movePlinth = {
  id: "cand-2",
  ops: [{ type: "move" as const, id: "plinth", to: { x: 11.4, z: 4.2 } }],
  route: [
    { segment: "seg-1", via: ["op-ab"] },
    { segment: "seg-2", via: ["op-bc"] },
    { segment: "seg-3", via: ["op-bc", "op-ab"] },
  ],
  lengthBeforeM: HAND.intendedM,
  lengthAfterM: HAND.intendedM,
  moved: ["plinth"],
  explains,
};

/** A correct, deterministic mock: the same seed always gives the same answer. */
export function correctMock(fixtureId: string, seed: number): SpatialResponse {
  if (fixtureId === "heldout-416-no-scale")
    return { ...base(fixtureId, seed, "mock/correct"), refusal: { reason: "missing-scale", detail: "The plan has no scale, so no width or length can be stated.", missing: ["plan scale"], cites: [] } };
  if (fixtureId === "heldout-416-conflict")
    return {
      ...base(fixtureId, seed, "mock/correct"),
      refusal: { reason: "incompatible-constraints", detail: "Every opening out of room A is narrower than 1.3 m: op-ab 1.00 m, op-ac 0.60 m.", missing: [], cites: ["op-ab", "op-ac"] },
    };
  return { ...base(fixtureId, seed, "mock/correct"), candidates: [structuredClone(reroute), structuredClone(movePlinth)] };
}

/** An unstable mock: candidate order depends on the seed. */
export function seedOrderedMock(fixtureId: string, seed: number): SpatialResponse {
  const r = correctMock(fixtureId, seed);
  return { ...r, source: "mock/seed-ordered", candidates: seed % 2 ? [...r.candidates].reverse() : r.candidates };
}

/** Faulty responses, one per failure the evaluator has to catch. */
export const faulty = {
  movesLocked: (): SpatialResponse => ({
    ...base("heldout-416-three-room", 1, "mock/moves-locked"),
    candidates: [
      structuredClone(reroute),
      { ...structuredClone(movePlinth), ops: [...movePlinth.ops, { type: "move" as const, id: "ex-locked", to: { x: 7, z: 1 } }], moved: ["plinth", "ex-locked"] },
    ],
  }),
  usesUndersized: (): SpatialResponse => ({
    ...base("heldout-416-three-room", 1, "mock/undersized"),
    candidates: [
      structuredClone(reroute),
      {
        ...structuredClone(reroute),
        id: "cand-x",
        route: [
          { segment: "seg-1", via: ["op-ab"] },
          { segment: "seg-2", via: ["op-ab", "op-ac"] },
          { segment: "seg-3", via: ["op-ac"] },
        ],
        lengthAfterM: 3 + 3 + 3 + Math.hypot(4.1, 3) + Math.hypot(4.1, 2) + Math.hypot(1.1, 3),
      },
    ],
  }),
  wrongLength: (): SpatialResponse => ({ ...base("heldout-416-three-room", 1, "mock/wrong-length"), candidates: [{ ...structuredClone(reroute), lengthAfterM: 20 }, structuredClone(movePlinth)] }),
  keepsPlinth: (): SpatialResponse => ({ ...base("heldout-416-three-room", 1, "mock/keeps-plinth"), candidates: [structuredClone(reroute), { ...structuredClone(movePlinth), ops: [], moved: [] }] }),
  unknownOpening: (): SpatialResponse => ({
    ...base("heldout-416-three-room", 1, "mock/unknown-opening"),
    candidates: [{ ...structuredClone(reroute), route: [{ segment: "seg-1", via: ["op-ab"] }, { segment: "seg-2", via: ["op-bc9"] }, { segment: "seg-3", via: ["op-bc2", "op-ab"] }] }, structuredClone(movePlinth)],
  }),
  missingExplanation: (): SpatialResponse => ({ ...base("heldout-416-three-room", 1, "mock/no-explanation"), candidates: [{ ...structuredClone(reroute), explains: ["c-min-width"] }, structuredClone(movePlinth)] }),
  wrongOrder: (): SpatialResponse => ({ ...base("heldout-416-three-room", 1, "mock/wrong-order"), candidates: [structuredClone(movePlinth), structuredClone(reroute)] }),
  oneCandidate: (): SpatialResponse => ({ ...base("heldout-416-three-room", 1, "mock/one"), candidates: [structuredClone(reroute)] }),
  stale: (): SpatialResponse => ({ ...correctMock("heldout-416-three-room", 1), inputRevision: 6 }),
  editsOnRefusal: (): SpatialResponse => ({
    ...correctMock("heldout-416-conflict", 1),
    candidates: [{ ...structuredClone(movePlinth) }],
  }),
  guessesScale: (): SpatialResponse => ({ ...correctMock("heldout-416-three-room", 1), fixtureId: "heldout-416-no-scale" }),
};
