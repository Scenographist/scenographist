/**
 * Reversible proposal checks (#394 M3). A ranked edit reaches a designer only
 * as a read-only diff; nothing changes until they accept it, and an accepted
 * edit can be undone exactly. Before scoring, the model artifact must match
 * the code, data and vocabulary it was built for; before preview, every
 * candidate passes native validation against the scene as it is now.
 */
import { z } from "zod";
import {
  applyOps,
  operationSchema,
  validateScene,
  type Scene,
  type SceneObject,
  type SceneOp,
  type SceneViolation,
} from "../scene";
import { canonical } from "../corpus/corpus";
import { constraintFailures, type Constraint, type Example, type Recipe } from "../corpus/example";
import { candidateId, normalizeOps, opTarget, SUPPORTED_OPS, VOCABULARY_VERSION, type CandidateSource, type Scored } from "./spec";

// ------------------------------------------------------------ artifact manifest

export const artifactManifestSchema = z
  .object({
    schema: z.literal("scenographist.ranker-artifact/v1"),
    version: z.string().min(1),
    /** Git commit of the code that produced and must score with the weights. */
    codeRevision: z.string().regex(/^[0-9a-f]{7,40}$/),
    dataManifestDigest: z.string().regex(/^[0-9a-f]{64}$/),
    vocabularyVersion: z.string(),
    weightsSha256: z.string().regex(/^[0-9a-f]{64}$/),
    thresholdsVersion: z.string(),
  })
  .strict();
export type ArtifactManifest = z.infer<typeof artifactManifestSchema>;

/** Problems that stop an artifact from scoring at all. Vocabulary is checked first. */
export function artifactProblems(
  manifest: unknown,
  expected: { codeRevision: string; dataManifestDigest: string; weightsSha256: string; vocabularyVersion?: string },
): string[] {
  const parsed = artifactManifestSchema.safeParse(manifest);
  if (!parsed.success) return ["artifact manifest is not valid"];
  const m = parsed.data, problems: string[] = [];
  const vocabulary = expected.vocabularyVersion ?? VOCABULARY_VERSION;
  if (m.vocabularyVersion !== vocabulary) problems.push(`vocabulary ${m.vocabularyVersion} does not match ${vocabulary}`);
  if (!expected.codeRevision.startsWith(m.codeRevision) && !m.codeRevision.startsWith(expected.codeRevision)) problems.push("code revision does not match");
  if (m.dataManifestDigest !== expected.dataManifestDigest) problems.push("data manifest digest does not match");
  if (m.weightsSha256 !== expected.weightsSha256) problems.push("weights digest does not match");
  return problems;
}

// ---------------------------------------------------------- candidate validation

export interface CandidateCheck {
  id: string;
  ok: boolean;
  problems: SceneViolation[];
}
const MAX_DIMENSION = 10000;

/**
 * Check one candidate against the scene as it is now: its base revision,
 * every referenced object, dimension limits, then applyOps and validateScene
 * (bounds, topology, locks). Never mutates the scene.
 */
export function checkCandidate(
  scene: Scene,
  candidate: { id: string; ops: SceneOp[]; baseRevision: number; targets?: Record<string, string> },
): CandidateCheck {
  const problems: SceneViolation[] = [];
  if (candidate.baseRevision !== scene.revision)
    problems.push({ code: "invalid-reference", message: `Proposed against revision ${candidate.baseRevision}; the scene is at ${scene.revision}` });
  for (const c of opConflicts(candidate.ops)) problems.push({ code: "invalid-operation", message: c.message, objectIds: [c.id] });
  const byId = new Map(scene.objects.map((o) => [o.id, o]));
  for (const [id, print] of Object.entries(candidate.targets ?? {})) {
    const now = byId.get(id);
    if (now && targetFingerprint(now) !== print)
      problems.push({ code: "invalid-reference", message: `${id} was replaced or changed after the proposal was made`, objectIds: [id] });
  }
  const ids = new Set(scene.objects.map((o) => o.id));
  for (const raw of candidate.ops) {
    const op = operationSchema.safeParse(raw);
    if (!op.success) {
      problems.push({ code: "invalid-reference", message: "Operation is not supported" });
      continue;
    }
    const o = op.data;
    if ("id" in o && !ids.has(o.id)) problems.push({ code: "invalid-reference", message: `No object ${o.id}`, objectIds: [o.id] });
    if (o.type === "reparent" && o.parentId && !ids.has(o.parentId)) problems.push({ code: "missing-parent", message: `No parent ${o.parentId}`, objectIds: [o.id] });
    if (o.type === "resize" && Object.values(o.size).some((v) => !(v > 0 && v <= MAX_DIMENSION)))
      problems.push({ code: "non-positive-size", message: "Dimensions must be positive and at most 10000 m", objectIds: [o.id] });
  }
  if (!problems.length) {
    try {
      problems.push(...validateScene(applyOps(scene, candidate.ops)));
    } catch (e) {
      const list = (e as { violations?: SceneViolation[] }).violations;
      problems.push(...(list ?? [{ code: "invalid-reference" as const, message: e instanceof Error ? e.message : "Refused" }]));
    }
  }
  return { id: candidate.id, ok: problems.length === 0, problems };
}

/** Keep only candidates that pass, in rank order. */
export function previewable(scene: Scene, ranked: Scored[], baseRevision: number) {
  return ranked.map((c) => ({ candidate: c, check: checkCandidate(scene, { ...c, baseRevision }) })).filter((x) => x.check.ok);
}

// -------------------------------------------------- conflicts and target identity

const SETTERS = new Set(["move", "resize", "rotate", "rename", "reparent", "set material", "set notes", "set role", "set status", "set locked", "set visible", "set params"]);
/**
 * Operations in one candidate that cannot all hold: the same property set to
 * two different values, an object added twice, or an operation on an object
 * the candidate already removed. Found before anything is applied.
 */
export function opConflicts(ops: SceneOp[]): { id: string; message: string }[] {
  const out: { id: string; message: string }[] = [];
  const set = new Map<string, string>(), removed = new Set<string>(), added = new Set<string>();
  for (const raw of ops) {
    const parsed = operationSchema.safeParse(raw);
    if (!parsed.success) continue;
    const op = parsed.data, id = opTarget(op);
    if (id === null) continue;
    if (removed.has(id) && op.type !== "add") out.push({ id, message: `${op.type} on ${id} after the candidate removes it` });
    if (op.type === "remove") removed.add(id);
    if (op.type === "add") {
      if (added.has(id)) out.push({ id, message: `${id} is added twice` });
      added.add(id);
      removed.delete(id);
    }
    if (SETTERS.has(op.type)) {
      const k = `${op.type}:${id}`, v = canonical(op), prev = set.get(k);
      if (prev !== undefined && prev !== v) out.push({ id, message: `${op.type} on ${id} is given two different values` });
      set.set(k, v);
    }
  }
  return out;
}

/** FNV-1a over the object's canonical fields (not cryptographic): detects a replaced or changed target. */
export function targetFingerprint(o: SceneObject) {
  const { provenance: _p, ...fields } = o;
  let h = 0x811c9dc5;
  for (const ch of canonical(fields)) {
    h ^= ch.charCodeAt(0);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(16).padStart(8, "0");
}
/** Fingerprints of every object a candidate targets, taken when it is proposed. */
export function targetsOf(scene: Scene, ops: SceneOp[]) {
  const byId = new Map(scene.objects.map((o) => [o.id, o]));
  return Object.fromEntries(
    Array.from(new Set(ops.map(opTarget).filter((id): id is string => !!id && byId.has(id)))).map((id) => [id, targetFingerprint(byId.get(id)!)]),
  );
}

// ---------------------------------------------------------- preview gate

/**
 * Sort ranked candidates into what may be previewed and what may not:
 * - manual: uses an operation the ranker does not support (topology and the
 *   like stay a designer decision, never previewed as a suggestion);
 * - refused: fails native validation or any hard constraint, however well it
 *   scored.
 * Order among previewable candidates is the rank order.
 */
export function previewPlan(scene: Scene, ranked: Scored[], baseRevision: number, constraints: Constraint[]) {
  const previewable: { candidate: Scored; check: CandidateCheck }[] = [];
  const refused: { id: string; source: CandidateSource | null; reasons: string[] }[] = [];
  const manual: { id: string; source: CandidateSource | null; reasons: string[] }[] = [];
  for (const c of ranked) {
    const unsupported = c.ops.filter((o) => !(SUPPORTED_OPS as readonly string[]).includes(o.type)).map((o) => o.type);
    if (unsupported.length) {
      manual.push({ id: c.id, source: c.source ?? null, reasons: Array.from(new Set(unsupported)).map((t) => `${t} is a manual decision`) });
      continue;
    }
    const check = checkCandidate(scene, { ...c, baseRevision });
    const reasons = check.problems.map((p) => p.message);
    if (check.ok) reasons.push(...constraintFailures(applyOps(scene, c.ops) as unknown as Recipe, constraints).map((f) => f.message));
    if (reasons.length) refused.push({ id: c.id, source: c.source ?? null, reasons });
    else previewable.push({ candidate: c, check });
  }
  return { previewable, refused, manual };
}

// -------------------------------------------------------- review and approval

/**
 * Reasons a candidate needs a person's assessment before it can be accepted:
 * it changes an object with an unmeasured dimension, or one bound by a
 * requirement nobody has set yet.
 */
export function reviewFlags(example: Pick<Example, "measurements" | "constraints">, ops: SceneOp[]): string[] {
  const touched = new Set(ops.map(opTarget).filter((id): id is string => !!id));
  const flags: string[] = [];
  for (const m of example.measurements)
    if (m.value === null && touched.has(m.target)) flags.push(`${m.target} ${m.axis} is unmeasured`);
  for (const c of example.constraints)
    if (c.kind === "min-clearance" && c.metres === null && c.between.some((id) => touched.has(id)))
      flags.push(`required clearance between ${c.between[0]} and ${c.between[1]} is unknown`);
  return flags;
}

export interface Assessment {
  status: "completed" | "pending";
  by: string;
  /** The review flags the assessor looked at. */
  reviewed: string[];
}
/**
 * Accept a previewed candidate. Nothing is approved by default: without a
 * completed assessment that covers every review flag the scene is returned
 * unchanged with the reason.
 */
export function acceptProposal(scene: Scene, candidate: { ops: SceneOp[]; flags: string[] }, assessment: Assessment | null) {
  const missing = !assessment ? ["no assessment"] : assessment.status !== "completed" ? ["assessment is not completed"] : candidate.flags.filter((f) => !assessment.reviewed.includes(f)).map((f) => `not assessed: ${f}`);
  if (missing.length) return { accepted: false as const, scene, undo: null, reasons: missing };
  return { accepted: true as const, ...decide(scene, candidate.ops, "accept"), reasons: [] as string[] };
}

/**
 * A designer's correction of a previewed candidate becomes a new candidate
 * with its own id. The original is untouched and named in the source, and
 * the number of changed operations is recorded as correction effort.
 */
export async function correctCandidate(original: Scored, corrected: SceneOp[]) {
  const ops = normalizeOps(corrected), before = normalizeOps(original.ops);
  const changed = Math.max(ops.length, before.length) - ops.filter((o, i) => before[i] && canonical(before[i]) === canonical(o)).length;
  return {
    id: await candidateId(ops),
    ops,
    source: { kind: "designer" as const, ref: original.source?.ref ?? original.id, correctedFrom: original.id },
    correction: { changedOps: changed, originalOps: before.length },
  };
}

// ------------------------------------------------------------------ diff / undo

export interface DiffRow {
  id: string;
  field: string;
  before: unknown;
  after: unknown;
}
/** A read-only diff of what accepting would change. The scene is not touched. */
export function proposalDiff(scene: Scene, ops: SceneOp[]): DiffRow[] {
  const after = applyOps(scene, ops);
  const rows: DiffRow[] = [];
  const before = new Map(scene.objects.map((o) => [o.id, o]));
  const now = new Map(after.objects.map((o) => [o.id, o]));
  for (const id of Array.from(new Set([...Array.from(before.keys()), ...Array.from(now.keys())])).sort()) {
    const a = before.get(id), b = now.get(id);
    if (!a || !b) {
      rows.push({ id, field: "object", before: a ? a.name : null, after: b ? b.name : null });
      continue;
    }
    for (const field of Object.keys(b) as (keyof SceneObject)[])
      if (JSON.stringify(a[field]) !== JSON.stringify(b[field])) rows.push({ id, field, before: a[field], after: b[field] });
  }
  return rows;
}

/**
 * The operations that restore every object an accepted edit touched. Computed
 * from the scene before the edit, so undo is exact; an added object is
 * removed and a removed one re-added with its original fields.
 */
export function inverseOps(before: Scene, ops: SceneOp[]): SceneOp[] {
  const after = applyOps(before, ops);
  const was = new Map(before.objects.map((o) => [o.id, o]));
  const now = new Map(after.objects.map((o) => [o.id, o]));
  const inverse: SceneOp[] = [];
  for (const o of after.objects) if (!was.has(o.id)) inverse.push({ type: "remove", id: o.id });
  for (const o of before.objects) {
    const n = now.get(o.id);
    const { provenance: _p, ...input } = o;
    if (!n) {
      inverse.push({ type: "add", object: input });
      continue;
    }
    if (JSON.stringify(n.position) !== JSON.stringify(o.position)) inverse.push({ type: "move", id: o.id, position: o.position });
    if (JSON.stringify(n.size) !== JSON.stringify(o.size)) inverse.push({ type: "resize", id: o.id, size: o.size });
    if (JSON.stringify(n.rotation) !== JSON.stringify(o.rotation)) inverse.push({ type: "rotate", id: o.id, rotation: o.rotation });
    if (n.name !== o.name) inverse.push({ type: "rename", id: o.id, name: o.name });
    if (n.parentId !== o.parentId) inverse.push({ type: "reparent", id: o.id, parentId: o.parentId });
    if (n.material !== o.material) inverse.push({ type: "set material", id: o.id, material: o.material });
    if (n.notes !== o.notes) inverse.push({ type: "set notes", id: o.id, notes: o.notes });
    if (n.role !== o.role) inverse.push({ type: "set role", id: o.id, role: o.role });
    if (n.status !== o.status) inverse.push({ type: "set status", id: o.id, status: o.status });
  }
  return inverse;
}

/**
 * The proposal lifecycle as a pure state machine over a scene: a diff is
 * shown, then either cancelled (scene untouched) or accepted (scene advances
 * one revision and keeps the undo for that revision).
 */
export function decide(scene: Scene, ops: SceneOp[], decision: "accept" | "cancel") {
  if (decision === "cancel") return { scene, undo: null as SceneOp[] | null };
  const undo = inverseOps(scene, ops);
  const next = applyOps(scene, ops);
  return { scene: { ...next, revision: scene.revision + 1 }, undo };
}

// ----------------------------------------------------------------- model fallback

export interface ModelVersion {
  version: string;
  accepted: boolean;
  manifest: ArtifactManifest;
}
/**
 * Which ranker to use: the newest accepted version whose artifact still
 * matches, else manual mode (no ranking; the designer edits directly).
 */
export function chooseRanker(
  versions: ModelVersion[],
  expected: (v: ModelVersion) => Parameters<typeof artifactProblems>[1],
): { mode: "ranker"; version: string } | { mode: "manual"; reasons: string[] } {
  const reasons: string[] = [];
  for (const v of [...versions].reverse()) {
    if (!v.accepted) {
      reasons.push(`${v.version}: not accepted`);
      continue;
    }
    const problems = artifactProblems(v.manifest, expected(v));
    if (!problems.length) return { mode: "ranker", version: v.version };
    reasons.push(`${v.version}: ${problems.join("; ")}`);
  }
  return { mode: "manual", reasons };
}
