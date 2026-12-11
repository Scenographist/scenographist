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
import { VOCABULARY_VERSION, type Scored } from "./spec";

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
export function checkCandidate(scene: Scene, candidate: { id: string; ops: SceneOp[]; baseRevision: number }): CandidateCheck {
  const problems: SceneViolation[] = [];
  if (candidate.baseRevision !== scene.revision)
    problems.push({ code: "invalid-reference", message: `Proposed against revision ${candidate.baseRevision}; the scene is at ${scene.revision}` });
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
