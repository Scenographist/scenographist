/**
 * Constraint diagnosis (#556): why a layout breaks its rules, and which small
 * changes were checked and would fix it. Pure and offline.
 *
 * Five outcomes, never merged:
 *   invalid       the question itself is malformed (inconsistent bounds, unknown ids);
 *   unknown       a rule needs a dimension nobody supplied;
 *   feasible      the rules hold now, or at least one rechecked repair exists;
 *   infeasible    proved: no allowed change satisfies every rule;
 *   inconclusive  the search budget ran out first. Not a "no".
 *
 * All lengths are whole micrometres, so "infeasible" is exact at that grid. The
 * search splits intervals of allowed values and drops an interval only when
 * some rule fails everywhere in it. The budget counts intervals, not seconds,
 * so a result does not depend on the machine.
 *
 * Objects are axis-aligned boxes. Locked objects never move, and a rule is
 * never relaxed: a repair that breaks any rule is not returned.
 */
import { z } from "zod";
import { applyOps, SceneValidationError, validateScene, type Scene, type SceneOp } from "./scene";

export const DIAGNOSIS_VERSION = "constraint-diagnosis/v1";
export const DEFAULT_BUDGET = 20_000;

const id = z.string().min(1).max(100);
const LIMIT = 10_000_000_000; // 10 km in micrometres, the scene's own limit
const um = z.number().int().min(-LIMIT).max(LIMIT);
const length = um.nonnegative();
export const AXES = ["x", "y", "z"] as const;
export const SIZES = ["width", "height", "depth"] as const;
const FIELDS = [...AXES, ...SIZES] as const;
export type Axis = (typeof AXES)[number];
export type Field = (typeof FIELDS)[number];
const SIZE_OF: Record<Axis, Field> = { x: "width", y: "height", z: "depth" };
const axis = z.enum(AXES);
const field = z.enum(FIELDS);

const base = { id, requirement: z.string().trim().min(1).max(160) };
const range = { min: length.nullable(), max: length.nullable() };
export const ruleSchema = z.discriminatedUnion("kind", [
  /** One size of one object. */
  z.object({ ...base, kind: z.literal("size"), object: id, size: z.enum(SIZES), ...range }).strict(),
  /** Free space between two boxes along one axis, whichever side each is on. */
  z.object({ ...base, kind: z.literal("gap"), objects: z.tuple([id, id]), axis, ...range }).strict(),
  /** Straight-line distance between two centres. */
  z.object({ ...base, kind: z.literal("centre-distance"), objects: z.tuple([id, id]), ...range }).strict(),
  /** The whole box stays between two planes. */
  z.object({ ...base, kind: z.literal("within"), object: id, axis, min: um.nullable(), max: um.nullable() }).strict(),
]);
export type Rule = z.infer<typeof ruleSchema>;

const objectSchema = z.object({
  id, locked: z.boolean(),
  /** Null means not known. It is never read as zero. */
  values: z.object({ x: um.nullable(), y: um.nullable(), z: um.nullable(), width: length.nullable(), height: length.nullable(), depth: length.nullable() }).strict(),
}).strict();
/** A value the designer allows to change, and how far. */
export const freedomSchema = z.object({ object: id, field, min: um, max: um }).strict();
export type Freedom = z.infer<typeof freedomSchema>;
export const problemSchema = z.object({
  objects: z.array(objectSchema).min(1).max(500),
  rules: z.array(ruleSchema).min(1).max(32),
  freedoms: z.array(freedomSchema).max(6),
}).strict();
export type Problem = z.infer<typeof problemSchema>;

export interface RuleResult {
  ruleId: string;
  requirement: string;
  kind: Rule["kind"];
  objectIds: string[];
  unit: "µm";
  required: { min: number | null; max: number | null };
  /** For `within`, the two box edges; otherwise one measured length. */
  actual: number[];
  satisfied: boolean;
}
export interface Change { object: string; field: Field; from: number; to: number }
/**
 * `rules` is the full recheck: every rule, not only the ones that were broken.
 * `least`: proved to be the smallest movement of these values (to 1 mm when several change).
 */
export interface Repair { changes: Change[]; rules: RuleResult[]; least: boolean }
export interface Issue { code: string; message: string; ruleIds: string[]; objectIds: string[] }
export type Diagnosis =
  | { version: string; state: "invalid"; issues: Issue[] }
  | { version: string; state: "unknown"; missing: { object: string; field: Field; ruleIds: string[] }[] }
  | { version: string; state: "feasible"; current: RuleResult[]; violated: string[]; repairs: Repair[]; undecided: number; searched: number }
  | { version: string; state: "infeasible"; current: RuleResult[]; violated: string[]; conflict: string[]; conflictMinimal: boolean; lockedObjects: string[]; searched: number }
  | { version: string; state: "inconclusive"; current: RuleResult[]; violated: string[]; searched: number };

// ---- rules as slack intervals ------------------------------------------------

type Span = readonly [number, number];
type Lookup = (object: string, field: Field) => Span;
const minus = (a: Span, b: Span): Span => [a[0] - b[1], a[1] - b[0]];
const plus = (a: Span, b: Span): Span => [a[0] + b[0], a[1] + b[1]];
const twice = (a: Span): Span => [2 * a[0], 2 * a[1]];
const absolute = (a: Span): Span => (a[0] >= 0 ? a : a[1] <= 0 ? [-a[1], -a[0]] : [0, Math.max(-a[0], a[1])]);
/** Only hypot is inexact; its error at 10 km is far below a thousandth of a micrometre. */
const EPS = 1e-3;

const objectsOf = (r: Rule) => ("objects" in r ? [...r.objects] : [r.object]);
function fieldsOf(r: Rule): Field[] {
  if (r.kind === "size") return [r.size];
  if (r.kind === "centre-distance") return [...AXES];
  return [r.axis, SIZE_OF[r.axis]];
}
/** What a rule measures, as intervals, in half-micrometre units where box edges are involved. */
function measured(r: Rule, at: Lookup): { spans: Span[]; scale: 1 | 2 } {
  if (r.kind === "size") return { spans: [at(r.object, r.size)], scale: 1 };
  if (r.kind === "within") {
    const centre = twice(at(r.object, r.axis)), size = at(r.object, SIZE_OF[r.axis]);
    return { spans: [minus(centre, size), plus(centre, size)], scale: 2 };
  }
  const [a, b] = r.objects;
  if (r.kind === "gap") {
    const centres = twice(absolute(minus(at(a, r.axis), at(b, r.axis))));
    return { spans: [minus(centres, plus(at(a, SIZE_OF[r.axis]), at(b, SIZE_OF[r.axis])))], scale: 2 };
  }
  const d = AXES.map((k) => absolute(minus(at(a, k), at(b, k))));
  return { spans: [[Math.hypot(...d.map((s) => s[0])), Math.hypot(...d.map((s) => s[1]))]], scale: 1 };
}
/** -1 fails everywhere in the box, 1 holds everywhere, 0 not decided. */
function decide(r: Rule, at: Lookup): -1 | 0 | 1 {
  const { spans, scale } = measured(r, at);
  let all = true;
  const need = (low: number, high: number) => {
    if (high < -EPS) return false;
    if (low < -EPS) all = false;
    return true;
  };
  const first = spans[0], last = spans[spans.length - 1];
  if (r.min !== null && !need(first[0] - r.min * scale, first[1] - r.min * scale)) return -1;
  if (r.max !== null && !need(r.max * scale - last[1], r.max * scale - last[0])) return -1;
  return all ? 1 : 0;
}

type State = Map<string, Record<Field, number | null>>;
const stateOf = (p: Problem): State => new Map(p.objects.map((o) => [o.id, { ...o.values }]));
const point = (s: State): Lookup => (object, f) => {
  const v = s.get(object)![f]!;
  return [v, v];
};
export function checkRules(p: Problem, state: State = stateOf(p)): RuleResult[] {
  return p.rules.map((r) => {
    const { spans, scale } = measured(r, point(state));
    return {
      ruleId: r.id, requirement: r.requirement, kind: r.kind, objectIds: objectsOf(r), unit: "µm",
      required: { min: r.min, max: r.max }, actual: spans.map((s) => s[0] / scale), satisfied: decide(r, point(state)) === 1,
    };
  });
}

// ---- search ------------------------------------------------------------------

interface Cell { spans: Span[]; cost: number; seq: number }
class Heap {
  private items: Cell[] = [];
  private less(a: Cell, b: Cell) { return a.cost < b.cost || (a.cost === b.cost && a.seq > b.seq); }
  get size() { return this.items.length; }
  push(c: Cell) {
    const h = this.items;
    let i = h.push(c) - 1;
    while (i && this.less(h[i], h[(i - 1) >> 1])) { const j = (i - 1) >> 1; [h[i], h[j]] = [h[j], h[i]]; i = j; }
  }
  pop(): Cell {
    const h = this.items, top = h[0], end = h.pop()!;
    if (h.length) {
      h[0] = end;
      for (let i = 0; ;) {
        let m = i;
        for (const k of [2 * i + 1, 2 * i + 2]) if (k < h.length && this.less(h[k], h[m])) m = k;
        if (m === i) break;
        [h[i], h[m]] = [h[m], h[i]]; i = m;
      }
    }
    return top;
  }
}
const nearest = (s: Span, v: number) => Math.min(s[1], Math.max(s[0], v));

type Found = { found: number[]; least: boolean };
/** Several values can trade off along a line, so their joint optimum is only chased to 1 mm. */
const JOINT_TOLERANCE = 1000;

/**
 * The allowed change with the least total movement that satisfies `rules`.
 * Cells come off the queue by their least possible movement, so once that
 * reaches the best answer held, nothing better is left. If the budget ends
 * first, an answer already held is still valid; it is just not proved least.
 */
function search(rules: Rule[], state: State, free: Freedom[], budget: { left: number }): Found | "none" | "budget" {
  const start = free.map((f) => state.get(f.object)![f.field]!);
  const costAt = (values: number[]) => values.reduce((n, v, i) => n + Math.abs(v - start[i]), 0);
  const closest = (spans: Span[]) => spans.map((s, i) => nearest(s, start[i]));
  const index = new Map(free.map((f, i) => [`${f.field} ${f.object}`, i]));
  const lookup = (spans: readonly Span[]): Lookup => (object, f) => {
    const i = index.get(`${f} ${object}`);
    if (i !== undefined) return spans[i];
    const v = state.get(object)![f]!;
    return [v, v];
  };
  const holds = (values: number[]) => rules.every((r) => decide(r, lookup(values.map((v): Span => [v, v]))) === 1);
  const tolerance = free.length > 1 ? JOINT_TOLERANCE : 0;
  const heap = new Heap();
  let seq = 0, best: number[] | null = null, bestCost = Infinity;
  const root = free.map((f): Span => [f.min, f.max]);
  heap.push({ spans: root, cost: costAt(closest(root)), seq: seq++ });
  while (heap.size) {
    if (budget.left-- <= 0) return best ? { found: best, least: false } : "budget";
    const cell = heap.pop();
    if (best && cell.cost >= bestCost - tolerance) break;
    if (rules.some((r) => decide(r, lookup(cell.spans)) === -1)) continue;
    const near = closest(cell.spans);
    // The nearest point is the best this cell can do; the others only supply an early valid answer.
    if (holds(near)) { best = near; bestCost = cell.cost; continue; }
    for (const values of [cell.spans.map((s) => Math.floor((s[0] + s[1]) / 2)), cell.spans.map((s) => s[0]), cell.spans.map((s) => s[1])])
      if (costAt(values) < bestCost && holds(values)) { best = values; bestCost = costAt(values); }
    let widest = 0;
    cell.spans.forEach((s, i) => { if (s[1] - s[0] > cell.spans[widest][1] - cell.spans[widest][0]) widest = i; });
    if (!cell.spans.length || cell.spans[widest][1] === cell.spans[widest][0]) continue;
    const [lo, hi] = cell.spans[widest], mid = Math.floor(lo + (hi - lo) / 2);
    for (const half of [[lo, mid], [mid + 1, hi]] as Span[]) {
      const spans = cell.spans.map((s, i) => (i === widest ? half : s)), cost = costAt(closest(spans));
      if (cost < bestCost) heap.push({ spans, cost, seq: seq++ });
    }
  }
  if (!best) return "none";
  // Tidy a joint answer: bring each value as near its start as the others allow.
  if (free.length > 1) {
    const settled = new Map(Array.from(state, ([k, v]) => [k, { ...v }]));
    free.forEach((f, i) => { settled.get(f.object)![f.field] = best![i]; });
    for (let i = 0; i < free.length; i++) {
      const f = free[i], now = best[i], lo = Math.min(start[i], now), hi = Math.max(start[i], now);
      settled.get(f.object)![f.field] = start[i];
      const hit = search(rules, settled, [{ ...f, min: lo, max: hi }], budget);
      if (typeof hit === "object") best[i] = hit.found[0];
      settled.get(f.object)![f.field] = best[i];
    }
  }
  return { found: best, least: true };
}

function subsets<T>(items: T[], size: number): T[][] {
  if (size === 0) return [[]];
  return items.flatMap((item, i) => subsets(items.slice(i + 1), size - 1).map((rest) => [item, ...rest]));
}

function problems(p: Problem): Issue[] {
  const out: Issue[] = [];
  const add = (code: string, message: string, ruleIds: string[] = [], objectIds: string[] = []) => out.push({ code, message, ruleIds, objectIds });
  const objects = new Map(p.objects.map((o) => [o.id, o]));
  if (objects.size !== p.objects.length) add("duplicate-object", "Two objects share an id");
  if (new Set(p.rules.map((r) => r.id)).size !== p.rules.length) add("duplicate-rule", "Two rules share an id");
  for (const r of p.rules) {
    const ids = objectsOf(r);
    for (const o of ids) if (!objects.has(o)) add("unknown-object", `${r.id} names ${o}, which is not in the scene`, [r.id], [o]);
    if (ids.length === 2 && ids[0] === ids[1]) add("same-object", `${r.id} compares ${ids[0]} with itself`, [r.id], [ids[0]]);
    if (r.min === null && r.max === null) add("no-bound", `${r.id} sets neither a minimum nor a maximum`, [r.id], ids);
    if (r.min !== null && r.max !== null && r.min > r.max) add("inconsistent-bounds", `${r.id} has a minimum above its maximum`, [r.id], ids);
  }
  const seen = new Set<string>();
  for (const f of p.freedoms) {
    const o = objects.get(f.object), key = `${f.field} ${f.object}`;
    if (!o) add("unknown-object", `${f.object} is not in the scene`, [], [f.object]);
    else if (o.locked) add("locked-object", `${f.object} is locked and cannot be offered as a change`, [], [f.object]);
    if (seen.has(key)) add("duplicate-freedom", `${f.object} ${f.field} is listed twice`, [], [f.object]);
    seen.add(key);
    if (f.min > f.max) add("inconsistent-bounds", `${f.object} ${f.field} may change between a minimum above its maximum`, [], [f.object]);
    else if ((SIZES as readonly string[]).includes(f.field) && f.min < 1) add("non-positive-size", `${f.object} ${f.field} must stay above zero`, [], [f.object]);
    else if (o && o.values[f.field] !== null && (o.values[f.field]! < f.min || o.values[f.field]! > f.max))
      add("outside-freedom", `${f.object} ${f.field} is already outside its allowed range`, [], [f.object]);
  }
  return out;
}

/** Diagnoses one layout. Deterministic: the same problem and budget give the same result. */
export function diagnose(input: unknown, budget = DEFAULT_BUDGET): Diagnosis {
  const version = DIAGNOSIS_VERSION;
  const parsed = problemSchema.safeParse(input);
  if (!parsed.success)
    return { version, state: "invalid", issues: parsed.error.issues.map((i) => ({ code: "malformed", message: `${i.path.join(".")}: ${i.message}`, ruleIds: [], objectIds: [] })) };
  const p = parsed.data;
  const issues = problems(p);
  if (issues.length) return { version, state: "invalid", issues };

  const state = stateOf(p);
  const missing = new Map<string, { object: string; field: Field; ruleIds: string[] }>();
  const need = (object: string, f: Field, ruleId?: string) => {
    if (state.get(object)![f] !== null) return;
    const entry = missing.get(`${f} ${object}`) ?? { object, field: f, ruleIds: [] };
    if (ruleId) entry.ruleIds.push(ruleId);
    missing.set(`${f} ${object}`, entry);
  };
  for (const r of p.rules) for (const o of objectsOf(r)) for (const f of fieldsOf(r)) need(o, f, r.id);
  for (const f of p.freedoms) need(f.object, f.field);
  if (missing.size) return { version, state: "unknown", missing: Array.from(missing.values()) };

  const current = checkRules(p);
  const violated = current.filter((r) => !r.satisfied).map((r) => r.ruleId);
  if (!violated.length) return { version, state: "feasible", current, violated, repairs: [], undecided: 0, searched: 0 };

  const left = { left: budget };
  const searched = () => budget - Math.max(0, left.left);
  // Fewest things changed first. Every freedom set of the smallest size that works is offered.
  let undecided = 0;
  for (let size = 1; size <= p.freedoms.length; size++) {
    const repairs: Repair[] = [];
    let open = 0;
    const sets = subsets(p.freedoms, size);
    sets.forEach((free, i) => {
      // Share what is left, so one hard set cannot starve the others.
      const share = { left: Math.floor(left.left / (sets.length - i)) };
      const given = share.left;
      const hit = search(p.rules, state, free, share);
      left.left -= given - Math.max(0, share.left);
      if (hit === "budget") { open++; return; }
      if (hit === "none") return;
      const changes = free.map((f, k) => ({ object: f.object, field: f.field, from: state.get(f.object)![f.field]!, to: hit.found[k] })).filter((c) => c.from !== c.to);
      const rules = recheck(p, changes);
      if (rules.every((r) => r.satisfied)) repairs.push({ changes, rules, least: hit.least });
    });
    undecided += open;
    if (repairs.length) {
      const cost = (r: Repair) => r.changes.reduce((n, c) => n + Math.abs(c.to - c.from), 0);
      repairs.sort((a, b) => cost(a) - cost(b));
      return { version, state: "feasible", current, violated, repairs, undecided, searched: searched() };
    }
    // The last size changes everything allowed, so only its answer can prove there is no solution.
    if (size === p.freedoms.length && open) return { version, state: "inconclusive", current, violated, searched: searched() };
  }

  // Proved infeasible. Drop rules one at a time while the rest still conflict.
  let conflict = [...p.rules], conflictMinimal = true;
  for (const r of p.rules) {
    const rest = conflict.filter((x) => x !== r);
    const without = rest.length ? search(rest, state, p.freedoms, left) : "ok";
    if (without === "none") conflict = rest;
    else if (without === "budget") conflictMinimal = false;
  }
  const locked = new Set(p.objects.filter((o) => o.locked).map((o) => o.id));
  return {
    version, state: "infeasible", current, violated, conflict: conflict.map((r) => r.id), conflictMinimal,
    lockedObjects: Array.from(new Set(conflict.flatMap(objectsOf))).filter((o) => locked.has(o)), searched: searched(),
  };
}

/** Every rule, measured again on the concrete changed layout. */
export function recheck(p: Problem, changes: Change[]): RuleResult[] {
  const state = stateOf(p);
  for (const c of changes) state.set(c.object, { ...state.get(c.object)!, [c.field]: c.to });
  return checkRules(p, state);
}

// ---- scenes ------------------------------------------------------------------

const toUm = (metres: number) => Math.round(metres * 1e6);
/**
 * A scene as a problem. Values are rounded to the nearest micrometre. A turned
 * object has no axis-aligned size here, so its size reads as unknown rather
 * than as the wrong box.
 */
export function problemFromScene(scene: Scene, rules: unknown, freedoms: unknown): unknown {
  const structure = (scene.settings.blockout as { structureLocked?: boolean } | undefined)?.structureLocked === true;
  return {
    rules, freedoms,
    objects: scene.objects.map((o) => {
      const turned = Object.values(o.rotation).some((r) => r % 360 !== 0);
      const size = (v: number) => (turned ? null : toUm(v));
      return {
        id: o.id, locked: structure || o.locked,
        values: { x: toUm(o.position.x), y: toUm(o.position.y), z: toUm(o.position.z), width: size(o.size.width), height: size(o.size.height), depth: size(o.size.depth) },
      };
    }),
  };
}

export type PreparedRepair =
  | { ok: true; baseRevision: number; ops: SceneOp[]; rules: RuleResult[] }
  | { ok: false; reason: "stale" | "breaks-rule" | "invalid" | "scene"; detail: string; rules: RuleResult[] };

/**
 * Rechecks a chosen repair against the scene as it is now, then returns one
 * batch to post at that revision, which the Studio undoes as one edit. It
 * refuses if a changed value moved since the diagnosis, if any rule fails on
 * the current scene, or if the scene's own validation fails.
 */
export function prepareRepair(scene: Scene, rules: unknown, freedoms: unknown, repair: Pick<Repair, "changes">): PreparedRepair {
  const no = (reason: "stale" | "breaks-rule" | "invalid" | "scene", detail: string, checked: RuleResult[] = []): PreparedRepair => ({ ok: false, reason, detail, rules: checked });
  const parsed = problemSchema.safeParse(problemFromScene(scene, rules, freedoms));
  if (!parsed.success) return no("invalid", "The rules or allowed changes are malformed");
  const p = parsed.data;
  const issues = problems(p);
  if (issues.length) return no("stale", issues[0].message);
  const state = stateOf(p);
  if (!repair.changes.length) return no("invalid", "The repair changes nothing");
  for (const c of repair.changes) {
    const allowed = p.freedoms.find((f) => f.object === c.object && f.field === c.field);
    if (!allowed || !Number.isSafeInteger(c.to) || c.to < allowed.min || c.to > allowed.max) return no("invalid", `${c.object} ${c.field} is not an allowed change`);
    if (state.get(c.object)![c.field] !== c.from) return no("stale", `${c.object} ${c.field} changed since this was checked`);
  }
  for (const r of p.rules) for (const o of objectsOf(r)) for (const f of fieldsOf(r)) if (state.get(o)![f] === null) return no("stale", `${o} ${f} is no longer known`);
  const checked = recheck(p, repair.changes);
  const broken = checked.filter((r) => !r.satisfied);
  if (broken.length) return no("breaks-rule", broken.map((r) => r.ruleId).join(", "), checked);

  const ops: SceneOp[] = [];
  for (const target of Array.from(new Set(repair.changes.map((c) => c.object)))) {
    const o = scene.objects.find((x) => x.id === target)!;
    const mine = repair.changes.filter((c) => c.object === target);
    const position = { ...o.position }, size = { ...o.size };
    for (const c of mine) {
      if (c.field === "x" || c.field === "y" || c.field === "z") position[c.field] = c.to / 1e6;
      else size[c.field] = c.to / 1e6;
    }
    if (mine.some((c) => (SIZES as readonly string[]).includes(c.field))) ops.push({ type: "resize", id: target, size });
    if (mine.some((c) => (AXES as readonly string[]).includes(c.field))) ops.push({ type: "move", id: target, position });
  }
  try {
    const violations = validateScene(applyOps(scene, ops));
    if (violations.length) return no("scene", violations.map((v) => v.message).join("; "), checked);
  } catch (error) {
    if (error instanceof SceneValidationError) return no("scene", error.message, checked);
    throw error;
  }
  return { ok: true, baseRevision: scene.revision, ops, rules: checked };
}
