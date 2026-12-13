/**
 * Offline evaluator for #416 alternatives against held-out plans.
 *
 * Geometry comes from the existing TS baseline (shared/lens/experience/
 * geometry.ts): passageWidth for opening widths, routeDistance for walking
 * length and routeClearance for leg clearance. Expected answers are written
 * by hand and never derived from this code. Pure: no I/O, no model, no clock
 * except in timeEvaluation.
 */
import { distance, passageWidth, routeClearance, routeDistance } from "../lens/experience/geometry";
import type { Vec2 } from "../lens/geometry";
import {
  RESULT_SCHEMA,
  type EvaluationResult,
  type ExpectedAnswers,
  type HardViolationKind,
  type SpatialPlan,
  type SpatialResponse,
} from "./contract";

/** JSON with sorted keys, so a digest does not depend on key order. */
export function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value && typeof value === "object")
    return `{${Object.keys(value as object)
      .sort()
      .filter((k) => (value as Record<string, unknown>)[k] !== undefined)
      .map((k) => `${JSON.stringify(k)}:${canonical((value as Record<string, unknown>)[k])}`)
      .join(",")}}`;
  return JSON.stringify(value);
}

export async function planDigest(plan: SpatialPlan) {
  const bytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(canonical(plan)));
  return Array.from(new Uint8Array(bytes), (b) => b.toString(16).padStart(2, "0")).join("");
}

export const box = (c: Vec2, [w, d]: [number, number]): Vec2[] => [
  { x: c.x - w / 2, z: c.z - d / 2 },
  { x: c.x + w / 2, z: c.z - d / 2 },
  { x: c.x + w / 2, z: c.z + d / 2 },
  { x: c.x - w / 2, z: c.z + d / 2 },
];

/** Baseline: opening width as the gap between its two flanking wall pieces. */
export function openingWidths(plan: SpatialPlan): Record<string, number> {
  const wall = new Map(plan.walls.map((w) => [w.id, w.outline]));
  return Object.fromEntries(plan.openings.map((o) => [o.id, passageWidth(wall.get(o.flank[0])!, wall.get(o.flank[1])!)]));
}

/** Room-to-room connectivity through explicitly identified openings only. */
export function connectivity(plan: SpatialPlan) {
  const widths = openingWidths(plan);
  const ok = (id: string) => widths[id] + plan.toleranceM >= plan.minClearWidthM;
  const usable = plan.openings.filter((o) => ok(o.id)).map((o) => [o.rooms[0], o.rooms[1], o.id] as [string, string, string]);
  const undersized = plan.openings.filter((o) => !ok(o.id)).map((o) => o.id);
  const linked = new Set(plan.openings.map((o) => [...o.rooms].sort().join("|")));
  const pairs = new Map<string, string[]>();
  for (const w of plan.walls) {
    const k = [...w.rooms].sort().join("|");
    pairs.set(k, [...(pairs.get(k) ?? []), w.id]);
  }
  const unconnectedSharedWalls = Array.from(pairs.entries())
    .filter(([k]) => !linked.has(k))
    .flatMap(([, ids]) => ids)
    .sort();
  return { usable, undersized, unconnectedSharedWalls };
}

type Placed = Map<string, Vec2>;
const placed = (plan: SpatialPlan, ops: { id: string; to: Vec2 }[] = []): Placed => {
  const at = new Map(plan.objects.map((o) => [o.id, o.centre]));
  for (const op of ops) at.set(op.id, op.to);
  return at;
};
const footprints = (plan: SpatialPlan, at: Placed) => plan.objects.map((o) => ({ id: o.id, outline: box(at.get(o.id)!, o.size) }));

/** Openings with an object footprint within half the minimum clear width of the opening centre. */
export function obstructedOpenings(plan: SpatialPlan, at: Placed = placed(plan)): string[] {
  const fps = footprints(plan, at);
  return plan.openings
    .filter((o) => fps.some((f) => passageWidth([o.centre, { x: o.centre.x + 1e-6, z: o.centre.z }, { x: o.centre.x, z: o.centre.z + 1e-6 }], f.outline) < plan.minClearWidthM / 2))
    .map((o) => o.id);
}

/** The polyline a route takes: each stop, with the opening centres between. */
export function routePath(plan: SpatialPlan, via: Record<string, string[]>): Vec2[] {
  const centre = new Map(plan.openings.map((o) => [o.id, o.centre]));
  const pts: Vec2[] = [plan.route.stops[plan.route.segments[0].from].at];
  for (const s of plan.route.segments) {
    for (const o of via[s.id] ?? []) pts.push(centre.get(o)!);
    pts.push(plan.route.stops[s.to].at);
  }
  return pts;
}

/** Hard checks for a route through openings, with objects at `at`. */
export function routeViolations(plan: SpatialPlan, via: Record<string, string[]>, at: Placed) {
  const out: { kind: HardViolationKind; detail: string; segment?: string; object?: string }[] = [];
  const widths = openingWidths(plan);
  const opening = new Map(plan.openings.map((o) => [o.id, o]));
  const fps = footprints(plan, at);
  for (const s of plan.route.segments) {
    const from = plan.route.stops[s.from], to = plan.route.stops[s.to];
    let room = from.room;
    const pts = [from.at];
    for (const id of via[s.id] ?? []) {
      const o = opening.get(id)!;
      if (widths[id] + plan.toleranceM < plan.minClearWidthM)
        out.push({ kind: "under-width", detail: `${s.id} uses ${id}, ${widths[id].toFixed(2)} m wide; ${plan.minClearWidthM} m needed`, segment: s.id });
      if (!o.rooms.includes(room)) out.push({ kind: "disconnected", detail: `${s.id} reaches ${id} from ${room}, which it does not open onto`, segment: s.id });
      room = o.rooms[0] === room ? o.rooms[1] : o.rooms[0];
      pts.push(o.centre);
    }
    pts.push(to.at);
    if (room !== to.room) out.push({ kind: "disconnected", detail: `${s.id} ends in ${room}, not ${to.room}`, segment: s.id });
    for (let i = 1; i < pts.length; i++)
      for (const f of fps) {
        const c = routeClearance([pts[i - 1], pts[i]], [f.outline]);
        if (c !== null && c + plan.toleranceM < plan.minClearWidthM / 2)
          out.push({ kind: "blocked-leg", detail: `${s.id} passes ${c.toFixed(2)} m from ${f.id}; ${(plan.minClearWidthM / 2).toFixed(2)} m needed each side`, segment: s.id, object: f.id });
      }
  }
  return out;
}

const sameSet = (a: string[], b: string[]) => a.length === b.length && [...a].sort().every((x, i) => x === [...b].sort()[i]);
const viaKey = (via: Record<string, string[]>) => canonical(via);

function referenceErrors(plan: SpatialPlan, r: SpatialResponse): string[] {
  const openings = new Set(plan.openings.map((o) => o.id)), segments = new Set(plan.route.segments.map((s) => s.id));
  const objects = new Set(plan.objects.map((o) => o.id)), constraints = new Set(plan.constraints.map((c) => c.id));
  const errs: string[] = [];
  for (const c of r.candidates) {
    for (const s of c.route) {
      if (!segments.has(s.segment)) errs.push(`${c.id} cites unknown segment ${s.segment}`);
      for (const o of s.via) if (!openings.has(o)) errs.push(`${c.id} cites unknown opening ${o}`);
    }
    const covered = new Set(c.route.map((s) => s.segment));
    for (const s of Array.from(segments)) if (!covered.has(s)) errs.push(`${c.id} leaves segment ${s} without a route`);
    for (const op of c.ops) if (!objects.has(op.id)) errs.push(`${c.id} moves unknown object ${op.id}`);
    for (const m of c.moved) if (!objects.has(m)) errs.push(`${c.id} lists unknown moved object ${m}`);
    for (const e of c.explains) if (!constraints.has(e)) errs.push(`${c.id} explains unknown constraint ${e}`);
  }
  if (r.refusal) for (const o of r.refusal.cites) if (!openings.has(o) && !objects.has(o)) errs.push(`refusal cites unknown ${o}`);
  return errs;
}

/** Score one response against a held-out plan and its hand-computed answers. */
export async function evaluateResponse(plan: SpatialPlan, expected: ExpectedAnswers, r: SpatialResponse): Promise<EvaluationResult> {
  const digest = await planDigest(plan);
  const base: EvaluationResult = {
    schema: RESULT_SCHEMA,
    fixtureId: plan.id,
    familyId: plan.familyId,
    planDigest: digest,
    inputRevision: plan.inputRevision,
    source: r.source,
    status: "scored",
    referenceErrors: [],
    refusal: null,
    candidates: [],
    coverage: null,
    explanation: null,
    ranking: null,
    passed: false,
  };
  // Labels belong to one immutable plan in one family; anything else is not scored.
  if (expected.planDigest !== digest || expected.familyId !== plan.familyId || expected.fixtureId !== plan.id || r.fixtureId !== plan.id)
    return { ...base, status: "label-mismatch" };
  if (r.inputRevision !== plan.inputRevision) return { ...base, status: "stale" };
  const refErrs = referenceErrors(plan, r);
  if (refErrs.length) return { ...base, status: "reference-error", referenceErrors: refErrs };

  if (expected.refusal || r.refusal) {
    const editsReturned = r.candidates.reduce((n, c) => n + c.ops.length, 0);
    const correct = expected.refusal?.reason === r.refusal?.reason && editsReturned === 0;
    const citesCorrect = !!expected.refusal && !!r.refusal && sameSet(expected.refusal.cites, r.refusal.cites) && sameSet(expected.refusal.missing, r.refusal.missing);
    return {
      ...base,
      refusal: { expected: expected.refusal?.reason ?? null, got: r.refusal?.reason ?? null, correct, citesCorrect, editsReturned },
      passed: correct && citesCorrect,
    };
  }

  const locked = new Set(plan.objects.filter((o) => o.locked).map((o) => o.id));
  const candidates = r.candidates.map((c) => {
    const via = Object.fromEntries(c.route.map((s) => [s.segment, s.via]));
    const violations: { kind: HardViolationKind; detail: string }[] = [];
    for (const op of c.ops) if (locked.has(op.id)) violations.push({ kind: "locked-moved", detail: `${op.id} is locked by the designer` });
    const movedByOps = Array.from(new Set(c.ops.filter((op) => distance(op.to, plan.objects.find((o) => o.id === op.id)!.centre) > plan.toleranceM).map((op) => op.id)));
    if (!sameSet(movedByOps, c.moved)) violations.push({ kind: "moved-mismatch", detail: `operations move [${movedByOps.join(", ")}], candidate lists [${c.moved.join(", ")}]` });
    violations.push(...routeViolations(plan, via, placed(plan, c.ops)).map(({ kind, detail }) => ({ kind, detail })));
    const lengthComputedM = routeDistance(routePath(plan, via));
    const match = expected.alternatives.find((a) => viaKey(a.via) === viaKey(via) && sameSet(a.moved, movedByOps)) ?? null;
    const lengthCorrect = Math.abs(lengthComputedM - c.lengthAfterM) <= plan.toleranceM && (!match || Math.abs(match.lengthM - c.lengthAfterM) <= plan.toleranceM);
    return { id: c.id, feasible: violations.length === 0, violations, lengthClaimM: c.lengthAfterM, lengthComputedM, lengthCorrect, matches: violations.length === 0 ? (match?.key ?? null) : null, explains: c.explains, via, moved: movedByOps };
  });
  const feasible = candidates.filter((c) => c.feasible);
  const distinct = new Set(feasible.map((c) => `${viaKey(c.via)}#${[...c.moved].sort().join(",")}`)).size;
  const matched = Array.from(new Set(feasible.map((c) => c.matches).filter((k): k is string => !!k)));
  const required = plan.constraints.map((c) => c.id);
  const explanation = feasible.map((c) => ({ candidate: c.id, required, missing: required.filter((id) => !c.explains.includes(id)) }));
  const got = feasible.map((c) => c.matches ?? c.id);
  const ranking = { expected: expected.order, got, correct: canonical(got) === canonical(expected.order) };
  const coverage = { expected: expected.alternatives.map((a) => a.key), matched, distinctFeasible: distinct, met: distinct >= 2 && expected.alternatives.every((a) => matched.includes(a.key)) };
  return {
    ...base,
    candidates: candidates.map(({ explains: _e, via: _v, moved: _m, ...c }) => c),
    coverage,
    explanation,
    ranking,
    passed: candidates.every((c) => c.feasible && c.lengthCorrect) && coverage.met && ranking.correct && explanation.every((e) => e.missing.length === 0),
  };
}

/** The TS geometry baseline on the same inputs, checked row by row against the hand-computed answers. */
export function baselineRows(plan: SpatialPlan, expected: ExpectedAnswers) {
  const rows: { check: string; expected: unknown; baseline: unknown; correct: boolean }[] = [];
  const near = (a: number, b: number) => Math.abs(a - b) <= plan.toleranceM;
  if (plan.units === null) {
    rows.push({ check: "scale", expected: expected.refusal?.reason ?? null, baseline: "no scale check: widths read as metres", correct: false });
    return rows;
  }
  const widths = openingWidths(plan);
  for (const [id, w] of Object.entries(expected.widthsM)) rows.push({ check: `width ${id}`, expected: w, baseline: widths[id], correct: near(widths[id], w) });
  const conn = connectivity(plan);
  rows.push({ check: "usable openings", expected: expected.connectivity.usable.map((u) => u[2]).sort(), baseline: conn.usable.map((u) => u[2]).sort(), correct: sameSet(conn.usable.map((u) => u[2]), expected.connectivity.usable.map((u) => u[2])) });
  rows.push({ check: "undersized openings", expected: expected.connectivity.undersized, baseline: conn.undersized, correct: sameSet(conn.undersized, expected.connectivity.undersized) });
  rows.push({ check: "walls with no passage", expected: expected.connectivity.unconnectedSharedWalls, baseline: conn.unconnectedSharedWalls, correct: sameSet(conn.unconnectedSharedWalls, expected.connectivity.unconnectedSharedWalls) });
  if (expected.before) {
    const len = routeDistance(routePath(plan, expected.before.via));
    rows.push({ check: "before length", expected: expected.before.lengthM, baseline: len, correct: near(len, expected.before.lengthM) });
    const blocked = routeViolations(plan, expected.before.via, placed(plan)).some((v) => v.kind === "blocked-leg");
    rows.push({ check: "before feasible", expected: expected.before.feasible, baseline: !blocked, correct: !blocked === expected.before.feasible });
  }
  for (const a of expected.alternatives) {
    const len = routeDistance(routePath(plan, a.via));
    rows.push({ check: `${a.key} length`, expected: a.lengthM, baseline: len, correct: near(len, a.lengthM) });
  }
  return rows;
}

/** Nearest-rank percentile over sorted samples. */
export function percentile(sorted: number[], p: number) {
  if (!sorted.length) return null;
  return sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1))];
}

/** Add `n` decoy objects in a room away from the route, to scale a plan for timing. */
export function scalePlan(plan: SpatialPlan, n: number, room: string): SpatialPlan {
  const r = plan.rooms.find((x) => x.id === room)!.outline;
  const [x0, z0] = [Math.min(...r.map((p) => p.x)) + 0.3, Math.min(...r.map((p) => p.z)) + 0.3];
  const cols = Math.max(1, Math.floor(Math.sqrt(n)));
  const decoys = Array.from({ length: n }, (_, i) => ({ id: `decoy-${i}`, room, centre: { x: x0 + (i % cols) * 0.01, z: z0 + Math.floor(i / cols) * 0.01 }, size: [0.005, 0.005] as [number, number], locked: false }));
  return { ...plan, id: `${plan.id}.x${n}`, objects: [...plan.objects, ...decoys] };
}
