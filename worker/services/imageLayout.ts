/**
 * #22: turn a layout result into grey primitives. Pure: no I/O.
 *
 * Coordinates from a model are never saved unchecked. Every proposed object is
 * run through applyOps and validateScene against the current scene: objects
 * outside the bounds are refused, overlaps are flagged (Apply of an
 * overlapping pair is refused by the scene's validator as one batch).
 */
import {
  applyOps,
  validateScene,
  SceneValidationError,
  type Scene,
  type SceneOp,
  type SceneViolation,
} from "../../shared/scene";
import {
  layoutResultSchema,
  type LayoutResult,
  type LayoutObject,
} from "../../shared/image-layout";

export interface LayoutJob {
  id: string;
  userId: string;
  sceneId: string;
  status: "queued" | "running" | "succeeded" | "failed";
  error: string | null;
  /** Raw stored result (parsed again on every read). */
  result: unknown;
  scale?: number;
}

export interface ProposedObject {
  sourceId: string;
  objectId: string;
  name: string;
  position: { x: number; y: number; z: number };
  size: { width: number; depth: number; height: number };
  rotation: { x: number; y: number; z: number };
  confidence: number | null;
  /** #31: R2 key of the reconstructed mesh, when the host made one. */
  asset: string | null;
  /** "refused": cannot be applied (outside bounds or invalid). */
  state: "ok" | "flagged" | "refused";
  violations: SceneViolation[];
}

export function parseLayoutResult(raw: unknown):
  | { ok: true; result: LayoutResult }
  | { ok: false; error: string } {
  const parsed = layoutResultSchema.safeParse(raw);
  if (parsed.success) return { ok: true, result: parsed.data };
  const issue = parsed.error.errors[0];
  return {
    ok: false,
    error: `Layout result did not match the schema${issue ? `: ${issue.path.join(".") || "result"} ${issue.message}` : ""}`,
  };
}

const round = (v: number) => Math.round(v * 1000) / 1000;

export function layoutObjectId(jobId: string, sourceId: string) {
  return `img-${jobId.replace(/[^A-Za-z0-9]/g, "").slice(-8)}-${sourceId}`.slice(0, 100);
}

export function layoutAddOp(
  jobId: string,
  o: LayoutObject,
  scale: number,
  index: number,
): SceneOp {
  return {
    type: "add",
    object: {
      id: layoutObjectId(jobId, o.id),
      parentId: null,
      name: o.label ?? `Object ${index + 1}`,
      group: "set",
      role: o.label ?? "",
      kind: "box",
      params: {},
      position: {
        x: round(o.centre.x * scale),
        y: round(o.centre.y * scale),
        z: round(o.centre.z * scale),
      },
      size: {
        width: round(o.size.width * scale),
        depth: round(o.size.depth * scale),
        height: round(o.size.height * scale),
      },
      rotation: { ...o.rotation },
      // #31: a reconstructed object carries its own mesh, as a draft.
      status: o.assetKey ? "draft" : "blockout",
      asset: o.assetKey ?? null,
      material: null,
      notes: o.assetKey
        ? "Reconstructed from an image (SAM 3D); not measured."
        : "Draft from an image; not measured.",
      visible: true,
      locked: false,
    },
  };
}

/** Per-object proposal against the current scene. */
export function proposeLayout(
  scene: Scene,
  jobId: string,
  result: LayoutResult,
  scaleOverride?: number,
): ProposedObject[] {
  const scale = scaleOverride ?? result.scale;
  const ops = result.objects.map((o, i) => layoutAddOp(jobId, o, scale, i));
  const proposals: ProposedObject[] = ops.map((op, i) => {
    const object = (op as Extract<SceneOp, { type: "add" }>).object;
    let violations: SceneViolation[] = [];
    try {
      const next = applyOps(scene, [op]);
      violations = validateScene(next).filter((v) =>
        v.objectIds?.includes(object.id),
      );
    } catch (e) {
      violations =
        e instanceof SceneValidationError
          ? e.violations
          : [{ code: "invalid-operation", message: String(e) }];
    }
    const refused = violations.some((v) => v.code !== "overlap");
    return {
      sourceId: result.objects[i].id,
      objectId: object.id,
      name: object.name,
      position: object.position,
      size: object.size,
      rotation: object.rotation,
      confidence: result.objects[i].confidence ?? null,
      asset: result.objects[i].assetKey ?? null,
      state: refused ? "refused" : violations.length ? "flagged" : "ok",
      violations,
    };
  });
  // Overlaps among the proposed objects themselves are flagged too.
  const all = applyOpsLoose(scene, ops.filter((_, i) => proposals[i].state !== "refused"));
  if (all)
    for (const v of validateScene(all))
      if (v.code === "overlap")
        for (const p of proposals)
          if (v.objectIds?.includes(p.objectId) && p.state === "ok") {
            p.state = "flagged";
            p.violations.push(v);
          }
  return proposals;
}

function applyOpsLoose(scene: Scene, ops: SceneOp[]) {
  if (!ops.length) return null;
  try {
    return applyOps(scene, ops);
  } catch {
    return null;
  }
}

/** Rebuild the add operations for the checked objects from the stored result. */
export function applyLayoutOps(
  jobId: string,
  result: LayoutResult,
  sourceIds: string[],
  scaleOverride?: number,
): SceneOp[] {
  const scale = scaleOverride ?? result.scale;
  const wanted = new Set(sourceIds);
  const unknown = sourceIds.filter(
    (id) => !result.objects.some((o) => o.id === id),
  );
  if (unknown.length)
    throw new Error(`Unknown layout objects: ${unknown.join(", ")}`);
  return result.objects
    .map((o, i) => (wanted.has(o.id) ? layoutAddOp(jobId, o, scale, i) : null))
    .filter((op): op is SceneOp => op !== null);
}
