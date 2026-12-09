/**
 * Speckle import (#143): the integration seam between the version-pinned
 * adapter (speckle-import.ts) and the Connect v1 exchange rules (#141/#217).
 * Still no route and no live client. A route, once the owner gates are met,
 * only has to supply these three stores and call startPreview/finishPreview.
 *
 *  - PreviewStore: holds the server-side plan. A preview is taken once; the
 *    client only ever names its previewId.
 *  - ReceiptLog: one connect/v1 receipt per exchange past validation, listed
 *    only to its owner. The directory's last exchange comes from it through
 *    the contract's lastSuccessfulExchange.
 *  - SceneWriter: the scene's normal write path (writeScene -> SceneGraph
 *    /ops), which checks baseRevision itself. A write that loses the race is
 *    recorded as preview_stale with the current revision.
 *
 * Interrupted and replayed applies. The batch's last op records the
 * exchangeId in the scene (connect-speckle), in the same commit as the
 * objects. So the scene, not the receipt log, says which exchange applied a
 * version:
 *  - a 409 after a write whose first answer was lost is checked against that
 *    record and reported as this exchange's applied receipt;
 *  - a receipt lost after the scene committed is restored by the next import
 *    of the same version, which is unchanged and writes nothing.
 */
import { CONNECT_CONTRACT, lastSuccessfulExchange, type Connection, type ExchangeReceipt, type ImportPreview } from "../../shared/connect-contract";
import type { Scene, SceneOp } from "../../shared/scene";
import { appliedVersion } from "../../shared/speckle-mapping";
import {
  applySpeckleImport,
  previewSpeckleImport,
  refusalReceipt,
  type ImportPlan,
  type PreviewContext,
  type Refusal,
  type SpeckleSelection,
} from "./speckle-import";

export interface PreviewStore {
  put(plan: ImportPlan): Promise<void>;
  /** Removes and returns the plan, only for its owner; null otherwise. */
  take(previewId: string, ownerId: string): Promise<ImportPlan | null>;
}
export interface ReceiptLog {
  append(receipt: ExchangeReceipt): Promise<void>;
  list(connectionId: string, ownerId: string): Promise<ExchangeReceipt[]>;
}
export interface SceneWriter {
  /** The scene and its project's owner, or null when the caller does not own it. */
  read(sceneId: string, userId: string): Promise<{ scene: Scene; projectOwnerId: string } | null>;
  write(sceneId: string, userId: string, batch: { baseRevision: number; ops: SceneOp[] }, source: string): Promise<{ ok: true; revision: number } | { ok: false; currentRevision: number }>;
}
export interface ExchangeDeps {
  previews: PreviewStore;
  receipts: ReceiptLog;
  scenes: SceneWriter;
  ids: () => string;
  now?: () => Date;
}
/** The scene log source for imported changes. */
export const SPECKLE_SCENE_SOURCE = "connect:speckle";

type Ctx = Omit<PreviewContext, "scene" | "projectOwnerId" | "previewId" | "now">;
const notFound = { ok: false as const, status: 404, reason: "not_owner" as const, error: "not_owner" as const };

export async function startPreview(
  deps: ExchangeDeps,
  sceneId: string,
  selection: SpeckleSelection,
  ctx: Ctx,
): Promise<{ ok: true; preview: ImportPreview } | (Refusal & { receipt: ExchangeReceipt | null })> {
  const now = deps.now?.() ?? new Date();
  const owned = await deps.scenes.read(sceneId, ctx.userId);
  if (!owned) return { ...notFound, receipt: null };
  const r = await previewSpeckleImport(selection, { ...ctx, ...owned, previewId: `prv_${deps.ids()}`, now });
  if (!r.ok) {
    const receipt = refusalReceipt(r, {
      exchangeId: `exc_${deps.ids()}`, connectionId: ctx.connection.connectionId, ownerId: ctx.userId,
      selection, scope: { projectId: owned.scene.projectId, sceneId }, now,
    });
    if (receipt) await deps.receipts.append(receipt);
    return { ...r, receipt };
  }
  await deps.previews.put(r.plan);
  return { ok: true, preview: r.preview };
}

export type FinishResult =
  | { status: "declined" }
  | { status: "unchanged" | "applied"; receipt: ExchangeReceipt; lastSuccessfulExchange: Connection["lastSuccessfulExchange"] }
  | (Refusal & { receipt: ExchangeReceipt | null });

export async function finishPreview(
  deps: ExchangeDeps,
  previewId: string,
  decision: "accept" | "decline",
  ctx: { userId: string; connection: Connection },
): Promise<FinishResult> {
  const now = deps.now?.() ?? new Date();
  const plan = await deps.previews.take(previewId, ctx.userId);
  if (!plan) return { ...notFound, receipt: null };
  if (decision === "decline") return { status: "declined" };
  const owned = await deps.scenes.read(plan.sceneId, ctx.userId);
  if (!owned) return { ...notFound, receipt: null };
  const exchangeId = `exc_${deps.ids()}`;
  const result = applySpeckleImport(plan, { userId: ctx.userId, scene: owned.scene, connection: ctx.connection, decision, exchangeId, now });
  if (result.status === "declined") return result;
  let receipt: ExchangeReceipt | null;
  if (result.status === "applied") {
    let written = await deps.scenes.write(plan.sceneId, ctx.userId, result.batch, SPECKLE_SCENE_SOURCE);
    if (!written.ok) {
      // Did this exchange commit after all (a retried write whose first answer was lost)?
      const latest = await deps.scenes.read(plan.sceneId, ctx.userId);
      const held = latest && appliedVersion(latest.scene, plan.model);
      if (held && held.exchangeId === exchangeId) written = { ok: true, revision: held.revision };
    }
    if (!written.ok) {
      receipt = { ...result.receipt, status: "refused", error: "preview_stale", revision: null, currentRevision: written.currentRevision };
      await deps.receipts.append(receipt);
      return { ok: false, status: 409, reason: "preview_stale", error: "preview_stale", currentRevision: written.currentRevision, receipt };
    }
    receipt = { ...result.receipt, revision: written.revision };
  } else {
    receipt = result.receipt;
    if (result.status === "unchanged") await restoreAppliedReceipt(deps, plan, owned.scene, ctx.userId);
  }
  if (receipt) await deps.receipts.append(receipt);
  if (result.status === "applied" || result.status === "unchanged") {
    const last = lastSuccessfulExchange(await deps.receipts.list(plan.connectionId, ctx.userId));
    return { status: result.status, receipt: receipt!, lastSuccessfulExchange: last };
  }
  return { ...result, receipt };
}

/**
 * The scene holds this version, recorded by an exchange whose receipt is
 * missing (the apply stopped after the scene commit). Write that receipt from
 * the scene's own record, once.
 */
async function restoreAppliedReceipt(deps: ExchangeDeps, plan: ImportPlan, scene: Scene, ownerId: string) {
  const held = appliedVersion(scene, plan.model);
  if (!held || held.versionId !== plan.source.versionId) return;
  const known = await deps.receipts.list(plan.connectionId, ownerId);
  if (known.some((r) => r.exchangeId === held.exchangeId)) return;
  await deps.receipts.append({
    contract: CONNECT_CONTRACT,
    exchangeId: held.exchangeId,
    connectionId: plan.connectionId,
    connector: "speckle",
    direction: "in",
    source: plan.source,
    scope: { projectId: plan.projectId, sceneId: plan.sceneId },
    ownerId,
    status: "applied",
    error: null,
    revision: held.revision,
    target: null,
    at: held.appliedAt,
  });
}
