/**
 * Experiential design example, version 1 (#375 M2).
 *
 * One example is a brief, the references it may use, an editable native
 * recipe with its revisions, where each measurement came from, the expert's
 * edits as before/after scene operations, what was produced downstream, and
 * reviewer judgments kept apart from machine checks.
 *
 * Vocabulary: recipes are today's native scene objects and edits are native
 * scene operations (shared/scene.ts), validated by applyOps and validateScene.
 * G2's composition document (#379) is not published; when it is, a recipe
 * revision gains its definitions and instances without changing this record's
 * provenance fields. Sound and time are inert references to S09 score cue ids
 * (T1, #380): no track or change is stored here.
 *
 * Nothing in an example is private client work unless `privacy.client` says
 * so, and client work is excluded from training unless a consent record says
 * otherwise. An example with any unresolved or revoked source permission is
 * refused.
 */
import { z } from "zod";
import {
  applyOps,
  boundsSchema,
  disciplineSchema,
  objectInputSchema,
  operationSchema,
  validateScene,
  type Scene,
  type SceneObjectInput,
  type SceneOp,
} from "../scene";
import "../lens/film/schema";
import { sourceProblem } from "../breakdown-proposal";

export const EXAMPLE_SCHEMA = "scenographist.experiential-example/v1" as const;
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const sha256 = z.string().regex(/^[0-9a-f]{64}$/);
const stableId = z.string().regex(/^[a-z0-9][a-z0-9._:-]{0,99}$/);

export const domainSchema = z.enum(["venue", "exhibit", "film", "game"]);
export type Domain = z.infer<typeof domainSchema>;

/**
 * What a granted permission covers. A reference is usable for a purpose only
 * when its scope names that purpose: evaluation (scoring held-in examples),
 * variants (deriving synthetic variants), training (any model fitting) and
 * publication (showing the material outside the corpus).
 */
export const permissionScopes = ["evaluation", "variants", "training", "publication"] as const;
export type PermissionScope = (typeof permissionScopes)[number];
export const permissionSchema = z
  .object({
    status: z.enum(["granted", "unresolved", "revoked"]),
    scope: z.array(z.enum(permissionScopes)).min(1).max(permissionScopes.length),
    /** Why the use is allowed: "authored" for work made for this corpus, else the licence or agreement. */
    basis: z.string().min(1).max(200),
    recordedOn: day,
    /** Who recorded it, as a role (never a person's name). */
    recordedBy: z.string().min(1).max(100),
  })
  .strict();
export const referenceSchema = z
  .object({
    id: stableId,
    kind: z.enum(["image", "drawing", "text", "measurement-sheet"]),
    /** SHA-256 of the source bytes; two references with one fingerprint are one source. */
    fingerprint: sha256,
    source: z
      .object({ origin: z.enum(["authored", "licensed", "client", "public-domain"]), title: z.string().min(1).max(200) })
      .strict(),
    permission: permissionSchema,
  })
  .strict();

export const measurementSchema = z
  .object({
    /** "bounds" for the space itself, else a recipe object id. */
    target: z.string().min(1).max(100),
    axis: z.enum(["width", "depth", "height", "clearance"]),
    /** Metres; null when nobody measured it. */
    value: z.number().positive().max(10000).nullable(),
    provenance: z.enum(["surveyed", "drawing", "brief", "estimated", "unmeasured"]),
    /** The reference the value was read from, where there is one. */
    referenceId: stableId.nullable(),
    /** For provenance "brief": the UTF-16 range of the brief text that states the value. */
    span: z.object({ start: z.number().int().nonnegative(), end: z.number().int().positive() }).strict().nullable().default(null),
  })
  .strict()
  .refine((m) => (m.provenance === "unmeasured") === (m.value === null), "An unmeasured dimension has no value, and only it");

export const recipeSchema = z
  .object({ discipline: disciplineSchema, bounds: boundsSchema, objects: z.array(objectInputSchema).max(500) })
  .strict();
export type Recipe = z.infer<typeof recipeSchema>;
export const revisionSchema = z.object({ id: stableId, parent: stableId.nullable(), recipe: recipeSchema }).strict();

/** Inert reference to a sound or time operation; resolved against S09's score, never played here. */
export const timeReferenceSchema = z
  .object({
    id: stableId,
    kind: z.enum(["cue", "ambience"]),
    label: z.string().min(1).max(200),
    /** S09 score cue id, once one exists. */
    cueId: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._:/-]{0,199}$/).nullable(),
    /** Fixture target in S09 project ticks (T1); null when the brief sets no time. */
    targetTicks: z.number().int().nonnegative().nullable(),
    /** The recipe object it belongs to, if any. */
    objectId: z.string().max(100).nullable(),
  })
  .strict();

export const expertEditSchema = z
  .object({
    id: stableId,
    before: stableId,
    after: stableId,
    ops: z.array(operationSchema).min(1).max(200),
    rationale: z.string().min(1).max(1000),
  })
  .strict();

export const outcomeSchema = z
  .object({
    revision: stableId,
    kind: z.enum(["preview", "build-sheet", "export", "take"]),
    result: z.enum(["produced", "refused", "not-run"]),
    note: z.string().max(500),
  })
  .strict();

/** A person's judgment. Machine checks live in `checks`, never here. */
export const reviewSchema = z
  .object({
    revision: stableId,
    /** Anonymous reviewer code, never a name. */
    reviewer: z.string().regex(/^reviewer-[a-z0-9]{2,20}$/),
    judgment: z.enum(["accept", "revise", "reject"]),
    notes: z.string().max(1000),
  })
  .strict();
export const machineCheckSchema = z
  .object({ revision: stableId, check: z.string().min(1).max(100), passed: z.boolean(), detail: z.string().max(500) })
  .strict();

export const constraintSchema = z.discriminatedUnion("kind", [
  /** Clear floor gap in metres between two objects' footprints; null when the required gap is not known yet. */
  z.object({ kind: z.literal("min-clearance"), between: z.tuple([z.string(), z.string()]), metres: z.number().positive().nullable() }).strict(),
  /** Visitors pass these objects in this order, each next stop farther along +x. */
  z.object({ kind: z.literal("route-order"), stops: z.array(z.string()).min(2) }).strict(),
  /** A camera must exist and stand inside the space's footprint. */
  z.object({ kind: z.literal("camera-inside"), cameraId: z.string() }).strict(),
]);
export type Constraint = z.infer<typeof constraintSchema>;

export const exampleSchema = z
  .object({
    schema: z.literal(EXAMPLE_SCHEMA),
    id: stableId,
    /** Project or world family; splits are made by family before any variant exists. */
    familyId: stableId,
    /** Set on generated variants only. */
    parentId: stableId.nullable().default(null),
    /** Other families this example's recipe borrows from; they share its split. */
    derivedFrom: z.array(stableId).max(20).default([]),
    domain: domainSchema,
    brief: z.string().min(1).max(20000),
    synthetic: z.boolean(),
    privacy: z
      .object({
        client: z.boolean(),
        trainingUse: z.enum(["excluded", "included"]).default("excluded"),
        /** Required to include client work. */
        consentRecord: z.string().max(200).nullable().default(null),
      })
      .strict(),
    references: z.array(referenceSchema).max(50),
    measurements: z.array(measurementSchema),
    revisions: z.array(revisionSchema).min(1),
    constraints: z.array(constraintSchema),
    time: z.array(timeReferenceSchema),
    edits: z.array(expertEditSchema),
    outcomes: z.array(outcomeSchema),
    reviews: z.array(reviewSchema),
    checks: z.array(machineCheckSchema),
  })
  .strict();
export type Example = z.infer<typeof exampleSchema>;
export type ExampleInput = z.input<typeof exampleSchema>;

export function sceneOf(recipe: Recipe, id = "example"): Scene {
  return {
    id,
    projectId: "corpus",
    title: "Example",
    discipline: recipe.discipline,
    revision: 0,
    settings: {},
    bounds: recipe.bounds,
    objects: recipe.objects.map((o) => ({ ...o, provenance: "exact" as const })),
  };
}
export function recipeOf(scene: Scene): Recipe {
  return {
    discipline: scene.discipline,
    bounds: scene.bounds,
    objects: scene.objects.map(({ provenance: _p, ...o }) => o as SceneObjectInput),
  };
}

/** Apply native operations to a recipe; throws what applyOps throws. */
export function applyRecipeOps(recipe: Recipe, ops: SceneOp[]): Recipe {
  return recipeOf(applyOps(sceneOf(recipe), ops));
}

function footprintGap(a: SceneObjectInput, b: SceneObjectInput) {
  const gap = (pa: number, sa: number, pb: number, sb: number) => Math.max(0, Math.abs(pa - pb) - (sa + sb) / 2);
  const gx = gap(a.position.x, a.size.width, b.position.x, b.size.width);
  const gz = gap(a.position.z, a.size.depth, b.position.z, b.size.depth);
  return Math.hypot(gx, gz);
}

export type ConstraintFailure = { kind: Constraint["kind"] | "missing-reference"; message: string };
/** Constraints whose requirement is not known yet: neither a pass nor a failure. */
export function unknownConstraints(constraints: Constraint[]): Constraint[] {
  return constraints.filter((c) => c.kind === "min-clearance" && c.metres === null);
}
/** Hard constraint checks over a recipe. Pure; never reads reviewer judgments. */
export function constraintFailures(recipe: Recipe, constraints: Constraint[]): ConstraintFailure[] {
  const byId = new Map(recipe.objects.map((o) => [o.id, o]));
  const out: ConstraintFailure[] = [];
  const need = (id: string) => {
    const o = byId.get(id);
    if (!o) out.push({ kind: "missing-reference", message: `No object ${id}` });
    return o;
  };
  for (const c of constraints) {
    if (c.kind === "min-clearance") {
      const [a, b] = [need(c.between[0]), need(c.between[1])];
      if (c.metres === null) continue; // unknown requirement: reported by unknownConstraints, never passed or failed
      if (a && b && footprintGap(a, b) + 1e-9 < c.metres)
        out.push({ kind: c.kind, message: `${a.id} and ${b.id} are ${footprintGap(a, b).toFixed(2)} m apart; ${c.metres} m needed` });
    } else if (c.kind === "route-order") {
      const stops = c.stops.map(need);
      if (stops.every(Boolean))
        for (let i = 1; i < stops.length; i++)
          if (!(stops[i]!.position.x > stops[i - 1]!.position.x))
            out.push({ kind: c.kind, message: `${stops[i]!.id} does not follow ${stops[i - 1]!.id} along the route` });
    } else {
      const cam = need(c.cameraId);
      if (cam && (cam.kind !== "camera" || Math.abs(cam.position.x) > recipe.bounds.width / 2 || Math.abs(cam.position.z) > recipe.bounds.depth / 2))
        out.push({ kind: c.kind, message: `${c.cameraId} is not a camera inside the footprint` });
    }
  }
  return out;
}

/**
 * Parse and check an example. Returns the parsed example and every problem:
 * schema, permissions, privacy, revisions, edits, measurements, outcomes and
 * reviews. An example with problems must not enter a manifest.
 */
export function checkExample(input: unknown): { example: Example | null; problems: string[] } {
  const parsed = exampleSchema.safeParse(input);
  if (!parsed.success) return { example: null, problems: parsed.error.issues.map((i) => `${i.path.join(".") || "example"}: ${i.message}`) };
  const ex = parsed.data, problems: string[] = [];
  for (const r of ex.references)
    if (r.permission.status !== "granted") problems.push(`Reference ${r.id} permission is ${r.permission.status}`);
  if (ex.privacy.trainingUse === "included" && ex.privacy.client && !ex.privacy.consentRecord)
    problems.push("Client work is excluded from training without a consent record");
  const revisions = new Map(ex.revisions.map((r) => [r.id, r]));
  if (revisions.size !== ex.revisions.length) problems.push("Duplicate revision id");
  for (const r of ex.revisions) {
    if (r.parent !== null && !revisions.has(r.parent)) problems.push(`Revision ${r.id} has a missing parent ${r.parent}`);
    for (const v of validateScene(sceneOf(r.recipe))) problems.push(`Revision ${r.id}: ${v.code} ${v.message}`);
  }
  for (const e of ex.edits) {
    const before = revisions.get(e.before), after = revisions.get(e.after);
    if (!before || !after) {
      problems.push(`Edit ${e.id} refers to a missing revision`);
      continue;
    }
    if (after.parent !== e.before) problems.push(`Edit ${e.id}: revision ${e.after} does not descend from ${e.before}`);
    try {
      const applied = applyRecipeOps(before.recipe, e.ops);
      if (JSON.stringify(applied) !== JSON.stringify(after.recipe)) problems.push(`Edit ${e.id}: its operations do not turn ${e.before} into ${e.after}`);
    } catch (err) {
      problems.push(`Edit ${e.id}: ${err instanceof Error ? err.message : "operations refused"}`);
    }
  }
  const refs = new Set(ex.references.map((r) => r.id));
  const first = ex.revisions[0].recipe, objectIds = new Set(first.objects.map((o) => o.id));
  for (const m of ex.measurements) {
    if (m.referenceId && !refs.has(m.referenceId)) problems.push(`Measurement of ${m.target} cites a missing reference`);
    if (m.span) {
      const where = `Measurement ${m.target} ${m.axis}`;
      const problem =
        m.provenance !== "brief" ? "has a brief span but is not from the brief" : m.span.end <= m.span.start ? "is empty or reversed" : sourceProblem(ex.brief, m.span);
      if (problem) problems.push(`${where} span ${problem}`);
      else if (m.value !== null && !statedMetres(ex.brief.slice(m.span.start, m.span.end)).includes(m.value))
        problems.push(`${where} span does not state ${m.value} m`);
    }
    if (m.target !== "bounds" && !objectIds.has(m.target)) problems.push(`Measurement target ${m.target} is not in the first revision`);
  }
  for (const o of ex.outcomes) if (!revisions.has(o.revision)) problems.push(`Outcome refers to missing revision ${o.revision}`);
  for (const r of ex.reviews) if (!revisions.has(r.revision)) problems.push(`Review refers to missing revision ${r.revision}`);
  for (const c of ex.checks) if (!revisions.has(c.revision)) problems.push(`Machine check refers to missing revision ${c.revision}`);
  for (const t of ex.time) if (t.objectId && !objectIds.has(t.objectId)) problems.push(`Time reference ${t.id} points at a missing object`);
  return { example: ex, problems };
}

/** Numbers followed by a metre unit in a piece of brief text. */
function statedMetres(text: string): number[] {
  return Array.from(text.matchAll(/(\d+(?:\.\d+)?)\s*(?:m|metres?|meters?)\b/gi), (m) => Number(m[1]));
}

/** Does every reference's granted scope cover this purpose? An example with no references needs no permission. */
export function permits(ex: Example, purpose: PermissionScope) {
  return ex.references.every((r) => r.permission.status === "granted" && r.permission.scope.includes(purpose));
}

/** May this example be used for training? Private client work never is by default, and every source must allow it. */
export function trainingEligible(ex: Example) {
  return permits(ex, "training") && (!ex.privacy.client || (ex.privacy.trainingUse === "included" && !!ex.privacy.consentRecord));
}
