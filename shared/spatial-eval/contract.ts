/**
 * Held-out spatial evaluation contract for #416 (local, v0).
 *
 * #416 owns alternative generation; nothing here generates candidates. This
 * file fixes the shape of a held-out plan, its hand-computed expected answers,
 * the response an alternative generator returns, and the result the offline
 * evaluator gives back. Until the #416 record is published these are local
 * names; the fields map to S08's opening and route sheets (comment on #416).
 */
import type { Vec2 } from "../lens/geometry";

export const PLAN_SCHEMA = "scenographist.spatial-heldout/v0" as const;
export const RESPONSE_SCHEMA = "scenographist.spatial-response/v0-local" as const;
export const RESULT_SCHEMA = "scenographist.spatial-evaluation/v0-local" as const;

export type Provenance = "measured" | "authored" | "unknown";

export interface SpatialPlan {
  schema: typeof PLAN_SCHEMA;
  id: string;
  /** Immutable world family; every label below is tied to it and to the plan digest. */
  familyId: string;
  inputRevision: number;
  /** Plan units. null means the plan has no known scale. */
  units: "m" | null;
  scaleSource: Provenance;
  toleranceM: number;
  /** Declared minimum clear width: a hard constraint. */
  minClearWidthM: number;
  rooms: { id: string; outline: Vec2[] }[];
  /** Wall pieces either side of an opening, or a whole wall with none. */
  walls: { id: string; rooms: [string, string]; outline: Vec2[] }[];
  /** Explicitly identified openings. A shared wall without one is never a passage. */
  openings: { id: string; rooms: [string, string]; flank: [string, string]; centre: Vec2; provenance: Provenance }[];
  /** Plan boxes of placed objects; locked ones are hard constraints. */
  objects: { id: string; room: string; centre: Vec2; size: [number, number]; locked: boolean }[];
  route: { id: string; stops: { id: string; room: string; at: Vec2 }[]; segments: { id: string; from: number; to: number }[] };
  /** Named hard constraints an explanation has to cite. */
  constraints: { id: string; kind: "min-clear-width" | "locked"; target: string | null }[];
}

export type RefusalReason = "missing-scale" | "incompatible-constraints" | "stale-revision";

/** Hand-computed answers, authored independently of the geometry code. */
export interface ExpectedAnswers {
  fixtureId: string;
  familyId: string;
  /** SHA-256 of the canonical plan the answers were computed for. */
  planDigest: string;
  widthsM: Record<string, number>;
  connectivity: { usable: [string, string, string][]; undersized: string[]; unconnectedSharedWalls: string[] };
  refusal: { reason: RefusalReason; missing: string[]; cites: string[] } | null;
  /** The designer's intended route, before any alternative. */
  before: { via: Record<string, string[]>; feasible: boolean; lengthM: number; blocked: { segment: string; object: string }[]; obstructedOpenings: string[] } | null;
  alternatives: {
    key: string;
    via: Record<string, string[]>;
    moved: string[];
    lengthM: number;
    /** Openings the alternative's route passes through, in first-use order. */
    routeOpenings: string[];
    /** Openings an object stands within half the minimum clear width of, after the alternative. */
    obstructedOpenings: string[];
    explains: string[];
  }[];
  /** Alternative keys in the order a correct ranking gives (walking distance, then moved count, then key). */
  order: string[];
}

export interface MoveOp {
  type: "move";
  id: string;
  to: Vec2;
}

export interface SpatialResponse {
  schema: typeof RESPONSE_SCHEMA;
  fixtureId: string;
  inputRevision: number;
  seed: number;
  /** Mocked or offline generator that produced this; never a hosted model here. */
  source: string;
  refusal: { reason: RefusalReason; detail: string; missing: string[]; cites: string[] } | null;
  candidates: {
    id: string;
    ops: MoveOp[];
    route: { segment: string; via: string[] }[];
    lengthBeforeM: number | null;
    lengthAfterM: number;
    moved: string[];
    /** Constraint ids the candidate's explanation cites. */
    explains: string[];
  }[];
}

export type HardViolationKind = "locked-moved" | "under-width" | "blocked-leg" | "disconnected" | "moved-mismatch";

/** What the evaluator gives back to the geometry owner (item 70). */
export interface EvaluationResult {
  schema: typeof RESULT_SCHEMA;
  fixtureId: string;
  familyId: string;
  planDigest: string;
  inputRevision: number;
  source: string;
  /** label-mismatch and stale stop scoring; reference-error stops ranking and coverage. */
  status: "scored" | "reference-error" | "stale" | "label-mismatch";
  referenceErrors: string[];
  refusal: { expected: RefusalReason | null; got: RefusalReason | null; correct: boolean; citesCorrect: boolean; editsReturned: number } | null;
  candidates: {
    id: string;
    feasible: boolean;
    violations: { kind: HardViolationKind; detail: string }[];
    lengthClaimM: number;
    lengthComputedM: number;
    lengthCorrect: boolean;
    matches: string | null;
  }[];
  /** Coverage: did the feasible candidates reach the expected alternatives? */
  coverage: { expected: string[]; matched: string[]; distinctFeasible: number; met: boolean } | null;
  /** Explanation: scored apart from coverage, per feasible candidate. */
  explanation: { candidate: string; required: string[]; missing: string[] }[] | null;
  ranking: { expected: string[]; got: string[]; correct: boolean } | null;
  passed: boolean;
}
