/**
 * #143: the Speckle exchange seam against the Connect v1 receipt and preview
 * rules, with in-memory stores and a scene writer that checks baseRevision
 * the way SceneGraph /ops does. Synthetic fixture only; no route, no network.
 */
import { describe, expect, it } from "vitest";
import fixture from "../../docs/contracts/speckle-import.v1.fixture.json";
import { exchangeReceiptSchema, type Connection, type ExchangeReceipt } from "../../shared/connect-contract";
import { applyOps, sceneSchema, validateScene, type Scene } from "../../shared/scene";
import { appliedVersion, type SpeckleObject } from "../../shared/speckle-mapping";
import type { ImportPlan, SpeckleReadClient, SpeckleVersionInfo } from "../services/speckle-import";
import { SPECKLE_SCENE_SOURCE, finishPreview, startPreview, type ExchangeDeps } from "../services/speckle-exchange";

type Version = { info: SpeckleVersionInfo; closure: SpeckleObject[] };
const V1 = fixture.versions.v1 as unknown as Version;
const V2 = fixture.versions.v2 as unknown as Version;
const OWNER = "usr_owner";
const MODEL = { host: fixture.host, projectId: fixture.projectId, modelId: fixture.modelId };

function world() {
  let scene: Scene = sceneSchema.parse({
    id: "scn_synthetic_stage", projectId: "prj_synthetic_venue", title: "Synthetic venue", discipline: "stage",
    bounds: fixture.scene.bounds, revision: 7, settings: {}, objects: [],
  });
  const plans = new Map<string, ImportPlan>();
  const receipts: ExchangeReceipt[] = [];
  const writes: { source: string; baseRevision: number }[] = [];
  let n = 0;
  const reads: string[] = [];
  const client: SpeckleReadClient = {
    async getVersion(ref) { reads.push(ref.versionId); return [V1, V2].find((v) => v.info.id === ref.versionId)?.info ?? null; },
    async getObjectClosure(_ref, id) { return structuredClone([V1, V2].find((v) => v.info.referencedObject === id)!.closure); },
  };
  const deps: ExchangeDeps = {
    ids: () => String(++n),
    now: () => new Date("2026-12-09T10:00:00.000Z"),
    previews: {
      async put(plan) { plans.set(plan.previewId, plan); },
      async take(id, ownerId) { const p = plans.get(id); if (!p || p.ownerId !== ownerId) return null; plans.delete(id); return p; },
    },
    receipts: {
      async append(r) { receipts.push(exchangeReceiptSchema.parse(r)); },
      async list(connectionId, ownerId) { return receipts.filter((r) => r.connectionId === connectionId && r.ownerId === ownerId); },
    },
    scenes: {
      async read(sceneId, userId) { return sceneId === scene.id && userId === OWNER ? { scene, projectOwnerId: OWNER } : null; },
      async write(_id, _user, batch, source) {
        if (batch.baseRevision !== scene.revision) return { ok: false, currentRevision: scene.revision };
        const next = applyOps(scene, batch.ops);
        expect(validateScene(next)).toEqual([]);
        scene = { ...next, revision: scene.revision + 1 };
        writes.push({ source, baseRevision: batch.baseRevision });
        return { ok: true, revision: scene.revision };
      },
    },
  };
  const connection: Connection = {
    contract: "scenographist.connect/v1", connectionId: "conn_speckle_1", connector: "speckle", label: "Venue model (Speckle)",
    mode: "versioned", direction: "in", access: "read", scope: { projectId: "prj_synthetic_venue", sceneId: null },
    createdAt: "2026-12-09T09:00:00.000Z", expiresAt: null, revokedAt: null, lastSuccessfulExchange: null,
  };
  const ctx = { userId: OWNER, connection, client, allowedHosts: [fixture.host], enabled: true };
  const select = (v: Version) => ({ ...MODEL, versionId: v.info.id, originOffset: fixture.placement.originOffset });
  return {
    deps, ctx, select, receipts, writes, reads, plans,
    get scene() { return scene; },
    bump() { scene = { ...scene, revision: scene.revision + 1 }; },
  };
}

describe("Speckle exchange seam", () => {
  it("v1, v1 again, then v2: applied, unchanged, applied, each with one receipt and the right last exchange", async () => {
    const w = world();
    const p1 = await startPreview(w.deps, w.scene.id, w.select(V1), w.ctx);
    if (!p1.ok) throw new Error(p1.reason);
    expect(w.writes).toEqual([]); // a preview writes nothing
    const a1 = await finishPreview(w.deps, p1.preview.previewId, "accept", w.ctx);
    expect(a1).toMatchObject({ status: "applied", receipt: { status: "applied", revision: 8 } });
    expect(w.writes).toEqual([{ source: SPECKLE_SCENE_SOURCE, baseRevision: 7 }]);
    if (a1.status !== "applied") return;
    expect(a1.lastSuccessfulExchange).toMatchObject({ exchangeId: a1.receipt.exchangeId, source: { versionId: V1.info.id } });

    const p2 = await startPreview(w.deps, w.scene.id, w.select(V1), w.ctx);
    if (!p2.ok) throw new Error(p2.reason);
    expect(p2.preview).toMatchObject({ alreadyApplied: true, baseRevision: 8 });
    const a2 = await finishPreview(w.deps, p2.preview.previewId, "accept", w.ctx);
    expect(a2).toMatchObject({ status: "unchanged", receipt: { status: "unchanged", revision: null } });
    expect(w.writes).toHaveLength(1); // re-import wrote nothing
    expect(w.scene.revision).toBe(8);

    const p3 = await startPreview(w.deps, w.scene.id, w.select(V2), w.ctx);
    if (!p3.ok) throw new Error(p3.reason);
    expect(p3.preview.summary).toEqual(fixture.expected.v2AfterV1.summary);
    const a3 = await finishPreview(w.deps, p3.preview.previewId, "accept", w.ctx);
    expect(a3).toMatchObject({ status: "applied", receipt: { revision: 9, source: { versionId: V2.info.id } } });
    expect(appliedVersion(w.scene, MODEL)).toMatchObject({ versionId: V2.info.id, revision: 9 });
    expect(w.receipts.map((r) => r.status)).toEqual(["applied", "unchanged", "applied"]);
  });

  it("a preview is taken once and only by its owner; declining writes nothing", async () => {
    const w = world();
    const p = await startPreview(w.deps, w.scene.id, w.select(V1), w.ctx);
    if (!p.ok) throw new Error(p.reason);
    expect(await finishPreview(w.deps, p.preview.previewId, "accept", { ...w.ctx, userId: "usr_other" })).toMatchObject({ status: 404, error: "not_owner" });
    expect(await finishPreview(w.deps, p.preview.previewId, "decline", w.ctx)).toEqual({ status: "declined" });
    expect(await finishPreview(w.deps, p.preview.previewId, "accept", w.ctx)).toMatchObject({ status: 404 });
    expect(w.writes).toEqual([]);
    expect(w.receipts).toEqual([]);
  });

  it("a scene edit between preview and apply is preview_stale with the current revision", async () => {
    const w = world();
    const p = await startPreview(w.deps, w.scene.id, w.select(V1), w.ctx);
    if (!p.ok) throw new Error(p.reason);
    w.bump();
    expect(await finishPreview(w.deps, p.preview.previewId, "accept", w.ctx)).toMatchObject({
      status: 409, error: "preview_stale", currentRevision: 8, receipt: { status: "refused", error: "preview_stale", currentRevision: 8 },
    });
    expect(w.writes).toEqual([]);
  });

  it("a write that loses the race to the scene is recorded as preview_stale, not applied", async () => {
    const w = world();
    const p = await startPreview(w.deps, w.scene.id, w.select(V1), w.ctx);
    if (!p.ok) throw new Error(p.reason);
    const write = w.deps.scenes.write;
    w.deps.scenes.write = async (...args) => { w.bump(); return write(...args); };
    const r = await finishPreview(w.deps, p.preview.previewId, "accept", w.ctx);
    expect(r).toMatchObject({ status: 409, error: "preview_stale", currentRevision: 8 });
    expect(w.receipts.map((x) => [x.status, x.error])).toEqual([["refused", "preview_stale"]]);
  });

  it("someone else's scene reads as not found, with no read of the source and no receipt", async () => {
    const w = world();
    expect(await startPreview(w.deps, "scn_other", w.select(V1), w.ctx)).toMatchObject({ status: 404, error: "not_owner", receipt: null });
    expect(await startPreview(w.deps, w.scene.id, w.select(V1), { ...w.ctx, userId: "usr_other" })).toMatchObject({ status: 404, receipt: null });
    expect(w.reads).toEqual([]);
    expect(w.receipts).toEqual([]);
  });

  it("refusals with a contract code leave a refused receipt that never counts as the last exchange", async () => {
    const w = world();
    const r = await startPreview(w.deps, w.scene.id, { ...w.select(V1), versionId: "latest" }, w.ctx);
    expect(r).toMatchObject({ status: 400, error: "version_not_selected", receipt: { status: "refused", error: "version_not_selected" } });
    expect(w.receipts).toHaveLength(1);
    expect(w.reads).toEqual([]);
  });
});
