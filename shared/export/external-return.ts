import { z } from "zod";
import { surfaceMaterial } from "../materials";
import { rotate } from "../lens/geometry";
import { carryMounted } from "../lens/stage/mounting";
import { applyOps, paletteOf, vectorSchema, type Scene, type SceneOp } from "../scene";
import { canonicalJson, publicationManifestSchema, sealPublication, sha256Hex, SOURCE_FRAME } from "./take-publication";

const id = z.string().min(1).max(100);
const digest = z.string().regex(/^[a-f0-9]{64}$/);
const properties = z.object({
  name: z.string().min(1).max(200).optional(),
  position_m: vectorSchema.optional(),
  rotation_deg: vectorSchema.optional(),
  materialId: id.nullable().optional(),
}).strict();
const row = z.object({
  sourceId: id.nullable(),
  occurrenceId: id.nullable(),
  action: z.enum(["observe", "delete"]),
  properties,
}).strict().refine(r => r.action !== "delete" || !Object.keys(r.properties).length, "Deletion must be explicit and separate from edits");
const returned = z.object({
  format: z.literal("scenographist.external-return/1"),
  sentDigest: digest,
  mode: z.enum(["editable", "visual_reference"]),
  frame: z.literal("metres-y-up-right-xyz"),
  objects: z.array(row).max(1000),
}).strict();

type Vector = z.infer<typeof vectorSchema>;
type Field = keyof z.infer<typeof properties>;
const fields = ["name", "position_m", "rotation_deg", "materialId"] as const;
const approvalSchema = z.object({
  revision: z.number().int().nonnegative().safe(),
  returnDigest: digest,
  changes: z.array(z.object({ id, field: z.enum(fields) }).strict()).max(4000),
  /** Returned rows whose identity was lost, given to a sent object by a person. `row` is the index in the return. */
  mappings: z.array(z.object({ row: z.number().int().nonnegative(), id }).strict()).max(1000).default([]),
}).strict();
export type ReturnMapping = { row: number; id: string };
export type ExternalReturnField = Field;
type State = "ready" | "unchanged" | "keep_local" | "conflict" | "hold";
export type ExternalReturnFinding = Finding;
type Finding = { /** Index in the return; null for a sent object the return does not mention. */ row: number | null; occurrenceId: string | null; field?: Field; state: State; reason: string; before?: unknown; current?: unknown; returned?: unknown };
type Change = { id: string; field: Field; forward: SceneOp; reverse: SceneOp };

function edit(o: Scene["objects"][number], field: Field, value: NonNullable<z.infer<typeof properties>[Field]> | null): [SceneOp, SceneOp] {
  switch (field) {
    case "name": return [{ type: "rename", id: o.id, name: value as string }, { type: "rename", id: o.id, name: o.name }];
    case "position_m": return [{ type: "move", id: o.id, position: value as Scene["objects"][number]["position"] }, { type: "move", id: o.id, position: o.position }];
    case "rotation_deg": return [{ type: "rotate", id: o.id, rotation: value as Scene["objects"][number]["rotation"] }, { type: "rotate", id: o.id, rotation: o.rotation }];
    case "materialId": return [{ type: "set material", id: o.id, material: value as string | null }, { type: "set material", id: o.id, material: o.material }];
  }
}
const equal = (a: unknown, b: unknown) => canonicalJson(a) === canonicalJson(b);

/** Whether two XYZ triples turn an object the same way, within 0.0001°. */
function sameTurn(a: Vector, b: Vector) {
  const gap = [{ x: 1, y: 0, z: 0 }, { x: 0, y: 1, z: 0 }, { x: 0, y: 0, z: 1 }].map(v => {
    const p = rotate(v, a), q = rotate(v, b);
    return Math.hypot(p.x - q.x, p.y - q.y, p.z - q.z);
  });
  // The three axis tips move by 2√2·sin(half the angle between the turns), all told.
  return 2 * Math.asin(Math.min(1, Math.hypot(...gap) / Math.sqrt(8))) <= 1e-4 * Math.PI / 180;
}

/**
 * The returned value, with each axis that only carries 32-bit float noise put back to the scene's own number.
 * glTF and Blender store poses in 32 bits: 0.45 m returns as 0.44999998807907104. Reading that as an edit
 * would write noise and hold untouched objects as conflicts. Positions match within 1 µm, or 4 parts in
 * 10 million if larger; angles within 0.0001°.
 * Editors keep a turn as a quaternion or in their own axis order, so (0, 270, 0) can return as (0, -90, 0) and
 * (10, 90, 30) as (-20, 90, 0). The same turn is the scene's own numbers, whichever three angles spell it.
 */
function settle<T>(field: Field, value: T, scene: unknown): T {
  if ((field !== "position_m" && field !== "rotation_deg") || !value || !scene) return value;
  const a = value as unknown as Vector, b = scene as Vector;
  if (field === "rotation_deg" && sameTurn(a, b)) return scene as T;
  const axis = (k: keyof Vector) => Math.abs(a[k] - b[k]) <= (field === "position_m" ? Math.max(1e-6, Math.abs(b[k]) * 4e-7) : 1e-4) ? b[k] : a[k];
  return { x: axis("x"), y: axis("y"), z: axis("z") } as unknown as T;
}

/** Computes a preview against the authenticated sent digest and the current scene. It never writes.
 * `mappings` can only name an object for a row that lost its identity; it never moves a row that has one. */
export async function compareExternalReturn(rawSent: unknown, trustedSentDigest: string, current: Scene, rawReturn: unknown, mappings: ReturnMapping[] = []) {
  const sent = publicationManifestSchema.parse(rawSent);
  const delivery = returned.parse(rawReturn);
  const sealed = await sealPublication(sent);
  if (sealed.digest !== digest.parse(trustedSentDigest) || delivery.sentDigest !== sealed.digest) throw new Error("Return does not match the trusted sent take");
  if (sent.source.projectId !== current.projectId || sent.source.sceneId !== current.id ||
    !equal(sent.frame, SOURCE_FRAME) || current.revision < sent.source.sceneRevision) throw new Error("Return is outside the original scene or frame");

  // Publication v1 has one stable occurrence per source object. Names and layout indexes are not identity.
  const base = new Map(sent.objects.map(o => [o.id, o]));
  if (base.size !== sent.objects.length) throw new Error("Duplicate identity in sent take");
  const live = new Map(current.objects.map(o => [o.id, o]));
  const palette = new Set((paletteOf(current)?.materials ?? []).map(m => m.id));
  const mapped = new Map(mappings.map(m => [m.row, m.id]));
  if (mapped.size !== mappings.length) throw new Error("A returned row can be mapped once");
  const lost = (item: z.infer<typeof row>) => !item.sourceId || !item.occurrenceId || item.sourceId !== item.occurrenceId || !base.has(item.occurrenceId);
  for (const [index, target] of Array.from(mapped)) {
    if (!delivery.objects[index] || !lost(delivery.objects[index]) || !base.has(target)) throw new Error("Only a returned row with a lost identity can be mapped to a sent object");
  }
  const rows = delivery.objects.map((item, index) => mapped.has(index) ? { ...item, sourceId: mapped.get(index)!, occurrenceId: mapped.get(index)! } : item);
  const counts = new Map<string, number>();
  const sourceCounts = new Map<string, number>();
  for (const item of rows) {
    if (item.occurrenceId) counts.set(item.occurrenceId, (counts.get(item.occurrenceId) ?? 0) + 1);
    if (item.sourceId) sourceCounts.set(item.sourceId, (sourceCounts.get(item.sourceId) ?? 0) + 1);
  }
  const findings: Finding[] = [], changes: Change[] = [];
  for (const [index, item] of Array.from(rows.entries())) {
    const occurrenceId = item.occurrenceId;
    const before = occurrenceId && base.get(occurrenceId);
    const now = occurrenceId && live.get(occurrenceId);
    const reason = delivery.mode === "visual_reference" ? "visual_reference"
      : !item.sourceId || !occurrenceId ? "missing_identity"
      : (counts.get(occurrenceId)! > 1 || sourceCounts.get(item.sourceId)! > 1) ? "duplicate_identity"
      : !before || item.sourceId !== occurrenceId ? "unmapped_identity"
      : !now ? "missing_current"
      : before.fidelity !== "exact" || now.provenance !== "exact" || now.kind === "part" || now.kind !== before.kind
        || now.asset !== before.assetRef ? "unsupported_identity"
      : item.action === "delete" ? "explicit_deletion_requires_separate_review" : null;
    if (reason || !before || !now || !occurrenceId) {
      findings.push({ row: index, occurrenceId, state: "hold", reason: reason ?? "unmapped_identity" });
      continue;
    }
    const liveValues = { name: now.name, position_m: now.position, rotation_deg: now.rotation, materialId: surfaceMaterial(current, now)?.id ?? null };
    for (const field of fields) {
      if (item.properties[field] === undefined) continue;
      const original = before[field], currentValue = liveValues[field];
      const value = settle(field, item.properties[field], original);
      const result = { row: index, occurrenceId, field, before: original, current: currentValue, returned: value };
      if (equal(settle(field, value, currentValue), currentValue)) findings.push({ ...result, state: "unchanged", reason: "already_matches" });
      else if (equal(value, original)) findings.push({ ...result, state: "keep_local", reason: "only_current_changed" });
      else if (!equal(original, currentValue)) findings.push({ ...result, state: "conflict", reason: "both_changed" });
      else if (field === "materialId" && (typeof value === "string" ? !palette.has(value) : now.parentId !== null)) {
        findings.push({ ...result, state: "hold", reason: "unresolved_material_or_inheritance" });
      } else {
        const [forward, reverse] = edit(now, field, value);
        try {
          applyOps(current, [forward]);
          findings.push({ ...result, state: "ready", reason: "only_return_changed" });
          changes.push({ id: occurrenceId, field, forward, reverse });
        } catch {
          findings.push({ ...result, state: "hold", reason: "scene_rules_refused" });
        }
      }
    }
  }
  for (const o of sent.objects) {
    if (!counts.has(o.id)) findings.push({ row: null, occurrenceId: o.id, state: "hold", reason: "omitted_from_return" });
  }
  return { sentDigest: sealed.digest, returnDigest: await sha256Hex(canonicalJson(delivery)), sceneId: current.id,
    revision: current.revision, findings, changes };
}

/** The accepted edits, and what a moved lighting bar takes along (#847). Throws when the bar cannot take it. */
export function returnedOps(current: Scene, accepted: Change[]): { ops: SceneOp[]; follow: SceneOp[] } {
  const asked = accepted.map(c => c.forward), ops = carryMounted(current, asked);
  return { ops, follow: ops.slice(asked.length) };
}
/** Put back what an accepted edit took along. */
function unfollow(current: Scene, follow: SceneOp[]): SceneOp[] {
  return follow.map((op): SceneOp => {
    const was = "id" in op ? current.objects.find(o => o.id === op.id) : undefined;
    if (was && op.type === "move") return { type: "move", id: was.id, position: was.position };
    if (was && op.type === "rotate") return { type: "rotate", id: was.id, rotation: was.rotation };
    if (was && op.type === "set params") return { type: "set params", id: was.id, params: was.params };
    throw new Error("This change cannot be prepared with a way back");
  });
}

export type ExternalReturnPreview = Awaited<ReturnType<typeof compareExternalReturn>>;

/** Recomputes from authoritative inputs, checks the exact approved revision/digest, and prepares one reversible batch. */
export async function prepareExternalReturn(rawSent: unknown, trustedSentDigest: string, current: Scene, rawReturn: unknown,
  rawApproval: unknown) {
  const approval = approvalSchema.parse(rawApproval);
  const view = await compareExternalReturn(rawSent, trustedSentDigest, current, rawReturn, approval.mappings);
  if (view.revision !== approval.revision || view.returnDigest !== approval.returnDigest) throw new Error("External approval is stale");
  const keys = approval.changes.map(k => canonicalJson([k.id, k.field]));
  const selected = view.changes.filter(c => keys.includes(canonicalJson([c.id, c.field])));
  if (keys.length !== selected.length) throw new Error("Approval contains an ambiguous or unavailable change");
  const { ops, follow } = returnedOps(current, selected);
  const compensation = [...unfollow(current, follow), ...selected.map(c => c.reverse).reverse()];
  // Reject interacting edits unless both the forward and compensating batches pass existing scene rules.
  const changed = applyOps(current, ops);
  applyOps(changed, compensation);
  return { baseRevision: view.revision, ops, follow, compensation, compensationBaseRevision: view.revision + Number(ops.length > 0), returnDigest: view.returnDigest, sentDigest: view.sentDigest };
}
