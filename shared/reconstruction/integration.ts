/**
 * Integration adapters for the native fit (#31), all local:
 * - S05's released input today is the frozen-take publication v1
 *   (shared/export/take-publication.ts). A1's full-fidelity manifest (#374)
 *   and A2's verification (#363) are unpublished, so `takeInputsFromPublication`
 *   is a test adapter: v1 files are pinned by SHA-256, and only files the
 *   caller names as verified count as verified.
 * - S07's job contract (#398, native/agent/protocol.ts) is used only through
 *   a local executor; nothing here talks to a control plane.
 * - Results reach the scene only through the existing layout and operation
 *   paths, and never replace an authored object silently.
 */
import type { Assignment, FinalResult } from "../../native/agent/protocol";
import type { Publication } from "../export/take-publication";
import { applyOps, type Scene, type SceneObject, type SceneOp } from "../scene";
import type { LayoutObject } from "../image-layout";
import { fitAll, FIT_ALGORITHM, type Camera, type Confidence, type FittedBox, type LabelledMask } from "./fit";
import { sha256Hex, type TakeInputsPort } from "./evidence";

// ------------------------------------------------------- S05 released inputs

export interface ReleasedTakeInputs extends TakeInputsPort {
  projectId: string;
  sceneId: string;
  sceneRevision: number;
  publicationId: string;
}
/** Released take inputs from a sealed v1 publication. Unverified until A2 says otherwise. */
export function takeInputsFromPublication(p: Publication, verified: string[] = []): ReleasedTakeInputs {
  const files = new Map(p.manifest.files.map((f) => [f.path, f]));
  const ok = new Set(verified);
  return {
    takeId: p.manifest.source.takeId,
    contentDigest: p.digest,
    source: "stub",
    projectId: p.manifest.source.projectId,
    sceneId: p.manifest.source.sceneId,
    sceneRevision: p.manifest.source.sceneRevision,
    publicationId: p.publicationId,
    asset: (name) => {
      const f = files.get(name);
      return f ? { name, sha256: f.sha256, bytes: f.bytes, verification: ok.has(name) ? "verified" : "quarantined" } : undefined;
    },
  };
}

/** Bytes derived from an admitted input (decoded, cropped, split) keep a link to the source digest. */
export interface DerivedInput {
  name: string;
  transform: string;
  sourceName: string;
  sourceSha256: string;
  sha256: string;
  bytes: number;
}
export async function deriveInput(source: { name: string; digest: string }, transform: string, name: string, bytes: Uint8Array): Promise<DerivedInput> {
  return { name, transform, sourceName: source.name, sourceSha256: source.digest, sha256: await sha256Hex(bytes), bytes: bytes.length };
}

// ------------------------------------------------------- S07 job, local only

/** Mask layout in a packed input: one byte per pixel, concatenated. */
export interface MaskMeta {
  id: string;
  label: string;
  width: number;
  height: number;
  offset: number;
  confidence?: number;
}
export function packMasks(masks: LabelledMask[]) {
  const total = masks.reduce((n, m) => n + m.bits.length, 0);
  const bytes = new Uint8Array(total), meta: MaskMeta[] = [];
  let offset = 0;
  for (const m of masks) {
    bytes.set(m.bits, offset);
    meta.push({ id: m.id, label: m.label, width: m.width, height: m.height, offset, ...(m.confidence === undefined ? {} : { confidence: m.confidence }) });
    offset += m.bits.length;
  }
  return { bytes, meta };
}

/**
 * Run an F3 assignment with a local fetch: verify every input's bytes and
 * digest (as the agent's inputs-verified checkpoint does), fit, and return the
 * agent's FinalResult shape plus the output bytes. A mock of the recipe step,
 * not the agent.
 */
export async function executeLocally(a: Assignment, fetchBytes: (name: string) => Uint8Array | undefined): Promise<{ result: FinalResult; files: Record<string, Uint8Array> }> {
  const fail = (reason: string) => ({ result: { jobId: a.jobId, attemptId: a.attemptId, status: "failed" as const, outputs: [], reason }, files: {} });
  const got: Record<string, Uint8Array> = {};
  for (const ref of a.inputs) {
    const b = fetchBytes(ref.name);
    if (!b) return fail(`${ref.name} could not be fetched`);
    if (b.length !== ref.bytes || (await sha256Hex(b)) !== ref.sha256) return fail(`${ref.name} does not match its digest`);
    got[ref.name] = b;
  }
  const p = a.params as { camera: Camera; masks: MaskMeta[]; maskInput: string; takeId: string; takeDigest: string; projectId?: string; sceneRevision?: number };
  const packed = got[p.maskInput];
  if (!packed) return fail(`mask input ${p.maskInput} is not among the inputs`);
  const masks = p.masks.map((m) => ({ id: m.id, label: m.label, width: m.width, height: m.height, bits: packed.slice(m.offset, m.offset + m.width * m.height), ...(m.confidence === undefined ? {} : { confidence: m.confidence }) }));
  const { fitted, unfitted } = fitAll(p.camera, masks);
  const output = fitOutput({ projectId: p.projectId ?? null, takeId: p.takeId, takeDigest: p.takeDigest, sceneRevision: p.sceneRevision ?? null, inputs: a.inputs.map((i) => ({ name: i.name, sha256: i.sha256 })) }, fitted, unfitted);
  const bytes = new TextEncoder().encode(JSON.stringify(output));
  const slot = a.outputs.find((o) => o.name === "fit.json");
  if (!slot || bytes.length > slot.maxBytes) return fail("fit.json exceeds its output slot");
  return { result: { jobId: a.jobId, attemptId: a.attemptId, status: "succeeded", outputs: [{ name: "fit.json", bytes: bytes.length, sha256: await sha256Hex(bytes) }] }, files: { "fit.json": bytes } };
}

// ---------------------------------------------------------------- output

export const FIT_OUTPUT_SCHEMA = "scenographist.reconstruction-fit/v1" as const;
/** The fit as delivered: every object referenced through its project and take, units declared, confidence never invented. */
export function fitOutput(
  ctx: { projectId: string | null; takeId: string; takeDigest: string; sceneRevision: number | null; inputs: { name: string; sha256: string }[] },
  fitted: FittedBox[],
  unfitted: string[] = [],
) {
  return {
    schema: FIT_OUTPUT_SCHEMA,
    algorithm: FIT_ALGORITHM,
    units: "metres" as const,
    projectId: ctx.projectId,
    takeId: ctx.takeId,
    takeDigest: ctx.takeDigest,
    sceneRevision: ctx.sceneRevision,
    inputs: ctx.inputs,
    objects: fitted.map((f) => ({ ref: `${ctx.projectId ?? "project?"}/${ctx.takeId}/${f.sourceId}`, ...f, confidence: f.confidence satisfies Confidence })),
    unfitted,
  };
}

// ------------------------------------------------------ applying to a scene

/**
 * The fit as layout objects in the scene's own world frame. The host layout
 * path (hostToLayout) re-centres a result on the origin, which suits a free
 * placement but loses where a calibrated camera put each object; a
 * calibrated fit keeps its world position. Feed these to the existing
 * layoutAddOp so ids and operation shape stay the layout path's.
 */
export function worldLayoutObjects(fit: FittedBox[]): LayoutObject[] {
  return fit.map((f) => ({
    id: f.sourceId,
    label: f.label,
    centre: { x: f.centre.x, y: f.height.value / 2, z: f.centre.z },
    size: { width: f.width.value, depth: f.depth.value, height: f.height.value },
    rotation: { x: 0, y: (f.yawDeg * Math.PI) / 180, z: 0 },
    ...(f.confidence.state === "available" ? { confidence: f.confidence.value } : {}),
  }));
}

/**
 * Decide what a fit may change in the current scene. A fitted object whose
 * layout id already exists, or whose footprint overlaps an authored object
 * by more than half its own area, is a conflict: the authored object is kept
 * and nothing is added. An explicit override (`replace: {fitId: authoredId}`)
 * maps the fit onto the authored object through ordinary move and resize
 * operations, keeping its id, name, material and notes.
 */
export function planFitApplication(scene: Scene, addOps: SceneOp[], overrides: { replace?: Record<string, string> } = {}) {
  const ops: SceneOp[] = [], conflicts: { fitId: string; authoredId: string; reason: string }[] = [], overridden: { fitId: string; authoredId: string }[] = [];
  const byId = new Map(scene.objects.map((o) => [o.id, o]));
  const area = (o: Pick<SceneObject, "size">) => o.size.width * o.size.depth;
  const overlap = (a: Pick<SceneObject, "position" | "size">, b: Pick<SceneObject, "position" | "size">) => {
    const ox = Math.max(0, Math.min(a.position.x + a.size.width / 2, b.position.x + b.size.width / 2) - Math.max(a.position.x - a.size.width / 2, b.position.x - b.size.width / 2));
    const oz = Math.max(0, Math.min(a.position.z + a.size.depth / 2, b.position.z + b.size.depth / 2) - Math.max(a.position.z - a.size.depth / 2, b.position.z - b.size.depth / 2));
    return ox * oz;
  };
  for (const op of addOps) {
    if (op.type !== "add") continue;
    const fitObj = op.object;
    const target = overrides.replace?.[fitObj.id];
    if (target) {
      const authored = byId.get(target);
      if (!authored) {
        conflicts.push({ fitId: fitObj.id, authoredId: target, reason: `override names ${target}, which is not in the scene` });
        continue;
      }
      ops.push({ type: "move", id: target, position: fitObj.position }, { type: "resize", id: target, size: fitObj.size });
      overridden.push({ fitId: fitObj.id, authoredId: target });
      continue;
    }
    if (byId.has(fitObj.id)) {
      conflicts.push({ fitId: fitObj.id, authoredId: fitObj.id, reason: `${fitObj.id} already exists; kept as it is` });
      continue;
    }
    const hit = scene.objects.find((o) => overlap(o, fitObj) > 0.5 * area(fitObj));
    if (hit) {
      conflicts.push({ fitId: fitObj.id, authoredId: hit.id, reason: `overlaps authored ${hit.id}; kept the authored object` });
      continue;
    }
    ops.push(op);
  }
  // The plan must apply as one batch; anything else is a bug here, so fail loudly.
  if (ops.length) applyOps(scene, ops);
  return { ops, conflicts, overridden };
}
