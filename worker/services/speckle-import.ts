/**
 * Speckle read-only import (#143): version-pinned preview and apply, reached
 * through routes/connections.ts. Off unless SPECKLE_IMPORT_ENABLED is "on".
 * The connector stays "Not available yet" until the owner gates in
 * docs/speckle-import.md are met (an authorised model version, an approved
 * host, a read-only token).
 *
 * What this module fixes:
 *  - Only the exact version the user selected is read. The client interface
 *    has one version lookup and one object-closure read, both by id. There is
 *    no "latest", list or search call, and "latest" is refused as a version.
 *  - Owner, connection and scope are checked before any client call.
 *  - The preview is a connect/v1 ImportPreview plus a server-held plan (the
 *    scene ops). Nothing is written until the owner accepts the preview.
 *  - Re-importing the version the scene already holds is `unchanged`: no ops,
 *    no new revision. A new version gives a deterministic diff keyed by the
 *    elements' host ids.
 *  - Every outcome past validation is a connect/v1 ExchangeReceipt.
 */
import {
  CONNECT_CONTRACT,
  canExchange,
  type Connection,
  type ExchangeErrorCode,
  type ExchangeReceipt,
  type ImportPreview,
  type SourceVersion,
} from "../../shared/connect-contract";
import type { Env } from "../env";
import { applyOps, batchSchema, validateScene, SceneValidationError, type Scene, type SceneOp, type SceneViolation } from "../../shared/scene";
import {
  SPECKLE_SETTING_KEY,
  appliedVersion,
  diffImport,
  importedObjects,
  modelKey,
  readSourceVersion,
  sceneObjectFor,
  speckleSettingSchema,
  type ModelRef,
  type ReadIssue,
  type ReadRefusal,
  type SpeckleObject,
  type SpeckleSetting,
  type Vec3,
} from "../../shared/speckle-mapping";

/** Off until the owner gates in docs/speckle-import.md are met. */
export const speckleImportEnabled = (env: Pick<Env, "SPECKLE_IMPORT_ENABLED">) => env.SPECKLE_IMPORT_ENABLED === "on";
/** How long a preview may be applied. */
export const PREVIEW_TTL_MS = 15 * 60 * 1000;
/** Most scene operations one import may apply (one scene batch). */
export const MAX_IMPORT_OPS = 1000;
/** Speckle project, model and version ids are 10 lowercase hex characters. */
export const SPECKLE_ID = /^[0-9a-f]{10}$/;
/** Host applications whose versions this import reads. */
export const SOURCE_APPLICATIONS = ["Revit", "Rhino"] as const;
/** A host name whose last part is a word, so never an IP address or a port. */
const HOST = /^(?=.{1,253}$)[a-z0-9-]+(\.[a-z0-9-]+)*\.[a-z][a-z0-9-]*$/;
/** The servers the owner approved, by exact name. Empty unless SPECKLE_ALLOWED_HOSTS is set. */
export const speckleHosts = (env: Pick<Env, "SPECKLE_ALLOWED_HOSTS">): string[] =>
  (env.SPECKLE_ALLOWED_HOSTS ?? "").split(/[\s,]+/).filter((host) => HOST.test(host));

/** What Speckle says about one version (GraphQL project.model.version). */
export interface SpeckleVersionInfo {
  id: string;
  projectId: string;
  modelId: string;
  /** Root object id of the version's object tree. */
  referencedObject: string;
  message?: string | null;
  createdAt?: string | null;
  /** e.g. "Revit2025", "Rhino8" (as connectors send it). */
  sourceApplication?: string | null;
}

/** The only Speckle reads the import may make, both by exact id. */
export interface SpeckleReadClient {
  getVersion(ref: ModelRef & { versionId: string }): Promise<SpeckleVersionInfo | null>;
  /** The root object and every object it references (REST /objects/:projectId/:objectId). */
  getObjectClosure(ref: Pick<ModelRef, "host" | "projectId">, objectId: string): Promise<SpeckleObject[]>;
}

/** Why a read failed, in one word. Never the server's own text, an address or the token. */
export class SpeckleReadError extends Error {
  constructor(
    readonly cause: "host_not_allowed" | "redirected" | "access_refused" | "too_large" | "timeout" | "unreadable" | "unavailable",
    readonly max?: number,
  ) {
    super(`Speckle read failed: ${cause}`);
  }
}

/** What the user picked: one exact version, and where its origin goes in the scene. */
export interface SpeckleSelection extends ModelRef {
  versionId: string;
  /** Scene metres of the source origin. Required: zero must be stated, not assumed. */
  originOffset: Vec3;
}

export type RefusalReason =
  | "connector_disabled"
  | "host_not_allowed"
  | "not_owner"
  | "connection_revoked"
  | "version_not_selected"
  | "version_mismatch"
  | "unsupported_source_application"
  | "source_unavailable"
  | "unknown_units"
  | "duplicate_source_id"
  | "too_large"
  | "malformed_source"
  | "patch_too_large"
  | "scene_violation"
  | "preview_expired"
  | "preview_stale";

export interface Refusal {
  ok: false;
  status: number;
  reason: RefusalReason;
  /** The connect/v1 code, when one fits; null for checks the contract does not name. */
  error: ExchangeErrorCode | null;
  detail?: unknown;
  currentRevision?: number;
}
const refuse = (status: number, reason: RefusalReason, error: ExchangeErrorCode | null, detail?: unknown): Refusal => ({
  ok: false, status, reason, error, ...(detail === undefined ? {} : { detail }),
});

/** Kept server side with the preview; never taken from the client. */
export interface ImportPlan {
  previewId: string;
  ownerId: string;
  connectionId: string;
  sceneId: string;
  projectId: string;
  model: ModelRef;
  source: SourceVersion;
  units: { source: string; toMetres: number };
  originOffset: Vec3;
  baseRevision: number;
  alreadyApplied: boolean;
  /** Scene ops without the version record; apply adds that last. */
  ops: SceneOp[];
  skipped: ReadIssue[];
  expiresAt: string;
}

export interface PreviewContext {
  userId: string;
  /** The user who owns the scene's project, as the database says. */
  projectOwnerId: string;
  scene: Scene;
  connection: Connection;
  client: SpeckleReadClient | null;
  /** Owner-approved Speckle hosts. */
  allowedHosts: readonly string[];
  previewId: string;
  now?: Date;
  /** Off unless the caller says so. */
  enabled?: boolean;
}

function checkAccess(ctx: Pick<PreviewContext, "userId" | "projectOwnerId" | "scene" | "connection" | "now">): Refusal | null {
  const { userId, projectOwnerId, scene, connection } = ctx;
  if (userId !== projectOwnerId) return refuse(404, "not_owner", "not_owner");
  if (connection.connector !== "speckle" || connection.direction !== "in" || connection.access !== "read")
    return refuse(404, "not_owner", "not_owner");
  if (connection.scope.projectId !== null && connection.scope.projectId !== scene.projectId) return refuse(404, "not_owner", "not_owner");
  if (connection.scope.sceneId !== null && connection.scope.sceneId !== scene.id) return refuse(404, "not_owner", "not_owner");
  if (!canExchange(connection, ctx.now ?? new Date())) return refuse(401, "connection_revoked", "connection_revoked");
  return null;
}

const readRefusal = (r: ReadRefusal): Refusal => {
  switch (r.reason) {
    case "unknown_units": return refuse(422, "unknown_units", "unsupported_units", r);
    case "duplicate_source_id": return refuse(422, "duplicate_source_id", null, r);
    case "too_large": return refuse(413, "too_large", "too_large", r);
    case "malformed_source": return refuse(502, "malformed_source", "source_unavailable", r);
  }
};

function settingWith(scene: Scene, entry: SpeckleSetting["models"][number]): SpeckleSetting {
  const current = speckleSettingSchema.safeParse(scene.settings[SPECKLE_SETTING_KEY]);
  const models = (current.success ? current.data.models : []).filter((m) => m.model !== entry.model);
  return { models: [...models, entry].sort((a, b) => (a.model < b.model ? -1 : 1)) };
}

/**
 * Read the selected version and build its preview. Writes nothing. Refusals
 * come back in the order: capability, ownership and connection, selection,
 * host, then the source itself.
 */
export async function previewSpeckleImport(
  selection: SpeckleSelection,
  ctx: PreviewContext,
): Promise<{ ok: true; preview: ImportPreview; plan: ImportPlan } | Refusal> {
  const now = ctx.now ?? new Date();
  if (!ctx.enabled || !ctx.client) return refuse(503, "connector_disabled", null);
  const denied = checkAccess(ctx);
  if (denied) return denied;
  const { host, projectId, modelId, versionId, originOffset } = selection;
  if (![projectId, modelId, versionId].every((v) => typeof v === "string" && SPECKLE_ID.test(v)))
    return refuse(400, "version_not_selected", "version_not_selected");
  if (!originOffset || ![originOffset.x, originOffset.y, originOffset.z].every((n) => typeof n === "number" && Number.isFinite(n)))
    return refuse(400, "version_not_selected", "version_not_selected", { field: "originOffset" });
  if (typeof host !== "string" || !HOST.test(host) || !ctx.allowedHosts.includes(host)) return refuse(503, "host_not_allowed", null, { host });
  const model: ModelRef = { host, projectId, modelId };

  let info: SpeckleVersionInfo | null;
  let closure: SpeckleObject[];
  try {
    info = await ctx.client.getVersion({ ...model, versionId });
    if (!info) return refuse(404, "version_not_selected", "version_not_selected", { versionId });
    if (info.id !== versionId || info.modelId !== modelId || info.projectId !== projectId)
      return refuse(502, "version_mismatch", "source_unavailable", { asked: { projectId, modelId, versionId }, got: { projectId: info.projectId, modelId: info.modelId, versionId: info.id } });
    const app = info.sourceApplication ?? "";
    if (!SOURCE_APPLICATIONS.some((a) => app.startsWith(a)))
      return refuse(422, "unsupported_source_application", null, { sourceApplication: info.sourceApplication ?? null, accepted: SOURCE_APPLICATIONS });
    closure = await ctx.client.getObjectClosure(model, info.referencedObject);
  } catch (e) {
    if (!(e instanceof SpeckleReadError)) return refuse(502, "source_unavailable", "source_unavailable");
    if (e.cause === "too_large") return refuse(413, "too_large", "too_large", { limit: "download", max: e.max });
    return refuse(502, "source_unavailable", "source_unavailable", { cause: e.cause });
  }
  const read = readSourceVersion(info.referencedObject, closure);
  if (!read.ok) return readRefusal(read.refusal);

  const wanted = await Promise.all(read.read.elements.map(async (e) => ({ sourceId: e.sourceId, object: await sceneObjectFor(model, e, originOffset) })));
  if (new Set(wanted.map((w) => w.object.id)).size !== wanted.length) return refuse(422, "duplicate_source_id", null, { detail: "scene id collision" });
  const diff = diffImport(importedObjects(ctx.scene, model), wanted);
  const held = appliedVersion(ctx.scene, model);
  const sameVersion =
    !!held && held.versionId === versionId && held.units.toMetres === read.read.units.toMetres &&
    held.originOffset.x === originOffset.x && held.originOffset.y === originOffset.y && held.originOffset.z === originOffset.z;
  const alreadyApplied = sameVersion && !diff.added.length && !diff.changed.length && !diff.removed.length;

  const ops: SceneOp[] = [];
  if (!alreadyApplied) {
    // Imported objects are locked; unlock only to replace or remove them.
    for (const o of [...diff.removed, ...diff.changed.map((c) => c.before)]) {
      if (o.locked) ops.push({ type: "set locked", id: o.id, locked: false });
      ops.push({ type: "remove", id: o.id });
    }
    for (const o of [...diff.changed.map((c) => c.after), ...diff.added]) ops.push({ type: "add", object: o });
  }
  if (ops.length + 1 > MAX_IMPORT_OPS) return refuse(413, "patch_too_large", "too_large", { ops: ops.length + 1, max: MAX_IMPORT_OPS });

  const source: SourceVersion = {
    system: "speckle", host, projectId, modelId, versionId,
    ...(info.message ? { label: info.message.slice(0, 200) } : {}),
    ...(info.createdAt && !Number.isNaN(Date.parse(info.createdAt)) ? { createdAt: new Date(info.createdAt).toISOString() } : {}),
  };
  const plan: ImportPlan = {
    previewId: ctx.previewId, ownerId: ctx.userId, connectionId: ctx.connection.connectionId,
    sceneId: ctx.scene.id, projectId: ctx.scene.projectId, model, source,
    units: read.read.units, originOffset: { ...originOffset }, baseRevision: ctx.scene.revision,
    alreadyApplied, ops, skipped: read.read.skipped,
    expiresAt: new Date(now.getTime() + PREVIEW_TTL_MS).toISOString(),
  };
  // Prove the plan applies to this scene now, with the same checks as any edit.
  if (!alreadyApplied) {
    const violations = trial(ctx.scene, finalOps(ctx.scene, plan, { revision: ctx.scene.revision + 1, appliedAt: now.toISOString(), exchangeId: "preview" }));
    if (violations.length) return refuse(422, "scene_violation", null, violations);
  }
  const preview: ImportPreview = {
    contract: CONNECT_CONTRACT,
    previewId: ctx.previewId,
    connector: "speckle",
    source,
    scope: { projectId: ctx.scene.projectId, sceneId: ctx.scene.id },
    baseRevision: ctx.scene.revision,
    units: read.read.units,
    originOffset: { ...originOffset },
    summary: alreadyApplied
      ? { added: 0, changed: 0, removed: 0, unchanged: diff.unchanged.length }
      : { added: diff.added.length, changed: diff.changed.length, removed: diff.removed.length, unchanged: diff.unchanged.length },
    sourceIds: read.read.elements.map((e) => e.sourceId),
    alreadyApplied,
    createdAt: now.toISOString(),
    expiresAt: plan.expiresAt,
  };
  return { ok: true, preview, plan };
}

function finalOps(scene: Scene, plan: ImportPlan, applied: { revision: number; appliedAt: string; exchangeId: string }): SceneOp[] {
  const setting = settingWith(scene, {
    model: modelKey(plan.model), versionId: plan.source.versionId, units: plan.units,
    originOffset: plan.originOffset, ...applied,
  });
  return [...plan.ops, { type: "set scene setting", key: SPECKLE_SETTING_KEY, value: setting }];
}

function trial(scene: Scene, ops: SceneOp[]): SceneViolation[] {
  try {
    batchSchema.parse({ baseRevision: scene.revision, ops });
    return validateScene(applyOps(scene, ops));
  } catch (e) {
    if (e instanceof SceneValidationError) return e.violations;
    return [{ code: "invalid-operation", message: e instanceof Error ? e.message : String(e), objectIds: [] }];
  }
}

export interface ApplyContext {
  userId: string;
  scene: Scene;
  connection: Connection;
  /** The owner's answer to the preview. */
  decision: "accept" | "decline";
  exchangeId: string;
  now?: Date;
}

export type ApplyResult =
  | { status: "declined" }
  | { status: "unchanged"; receipt: ExchangeReceipt }
  /** batch goes to the scene's normal write path (writeScene), which checks baseRevision again. */
  | { status: "applied"; receipt: ExchangeReceipt; batch: { baseRevision: number; ops: SceneOp[] }; next: Scene }
  | (Refusal & { receipt: ExchangeReceipt | null });

function receipt(plan: ImportPlan, ctx: ApplyContext, status: ExchangeReceipt["status"], extra: Partial<ExchangeReceipt> = {}): ExchangeReceipt {
  return {
    contract: CONNECT_CONTRACT,
    exchangeId: ctx.exchangeId,
    connectionId: plan.connectionId,
    connector: "speckle",
    direction: "in",
    source: plan.source,
    scope: { projectId: plan.projectId, sceneId: plan.sceneId },
    ownerId: plan.ownerId,
    status,
    error: null,
    revision: null,
    target: null,
    at: (ctx.now ?? new Date()).toISOString(),
    ...extra,
  };
}

/** Apply (or decline) a preview the server holds. Pure: the caller writes batch and receipt. */
export function applySpeckleImport(plan: ImportPlan, ctx: ApplyContext): ApplyResult {
  const now = ctx.now ?? new Date();
  if (ctx.decision === "decline") return { status: "declined" };
  // Another user's preview, or this preview against another scene: same answer as an unknown id.
  if (ctx.userId !== plan.ownerId || ctx.scene.id !== plan.sceneId || ctx.scene.projectId !== plan.projectId || ctx.connection.connectionId !== plan.connectionId)
    return { ...refuse(404, "not_owner", "not_owner"), receipt: null };
  const refused = (r: Refusal) => ({ ...r, receipt: receipt(plan, ctx, "refused", { error: r.error, ...(r.currentRevision === undefined ? {} : { currentRevision: r.currentRevision }) }) });
  if (!canExchange(ctx.connection, now)) return refused(refuse(401, "connection_revoked", "connection_revoked"));
  if (Date.parse(plan.expiresAt) <= now.getTime())
    return refused({ ...refuse(409, "preview_expired", "preview_stale"), currentRevision: ctx.scene.revision });
  if (ctx.scene.revision !== plan.baseRevision)
    return refused({ ...refuse(409, "preview_stale", "preview_stale"), currentRevision: ctx.scene.revision });
  if (plan.alreadyApplied) return { status: "unchanged", receipt: receipt(plan, ctx, "unchanged") };
  const revision = ctx.scene.revision + 1;
  const ops = finalOps(ctx.scene, plan, { revision, appliedAt: now.toISOString(), exchangeId: ctx.exchangeId });
  const violations = trial(ctx.scene, ops);
  if (violations.length) return { ...refuse(422, "scene_violation", null, violations), receipt: null };
  const next = { ...applyOps(ctx.scene, ops), revision };
  return { status: "applied", receipt: receipt(plan, ctx, "applied", { revision }), batch: { baseRevision: plan.baseRevision, ops }, next };
}

/** A connect/v1 receipt for a preview refusal that has a contract code (null otherwise). */
export function refusalReceipt(
  r: Refusal,
  ctx: { exchangeId: string; connectionId: string; ownerId: string; selection: SpeckleSelection; scope: { projectId: string; sceneId: string }; now?: Date },
): ExchangeReceipt | null {
  if (!r.error || r.error === "not_owner") return null; // not_owner never records anything against a scope the caller does not own
  const { host, projectId, modelId, versionId } = ctx.selection;
  return {
    contract: CONNECT_CONTRACT,
    exchangeId: ctx.exchangeId,
    connectionId: ctx.connectionId,
    connector: "speckle",
    direction: "in",
    source: { system: "speckle", host, projectId, modelId, versionId: versionId || "(none)" },
    scope: ctx.scope,
    ownerId: ctx.ownerId,
    status: "refused",
    error: r.error,
    revision: null,
    target: null,
    at: (ctx.now ?? new Date()).toISOString(),
  };
}
