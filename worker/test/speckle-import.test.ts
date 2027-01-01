/**
 * #143: Speckle read-only import, offline. A fake read client serves the
 * authored two-version fixture docs/contracts/speckle-import.v1.fixture.json
 * (speckle-two-versions-synthetic). No network, no Speckle account, no route.
 */
import { describe, expect, it } from "vitest";
import fixture from "../../docs/contracts/speckle-import.v1.fixture.json";
import { exchangeReceiptSchema, importPreviewSchema, type Connection } from "../../shared/connect-contract";
import { sceneSchema, validateScene, type Scene, type SceneObjectInput } from "../../shared/scene";
import {
  DIMENSION_TOLERANCE_M,
  MAX_CLOSURE_OBJECTS,
  MAX_IMPORT_ELEMENTS,
  SOURCE_ELEMENT_KIND,
  appliedVersion,
  importedObjects,
  readSourceVersion,
  sceneToSource,
  sourceToScene,
  speckleUnits,
  type SpeckleObject,
} from "../../shared/speckle-mapping";
import { toZUp } from "../services/export/geometry";
import {
  MAX_IMPORT_OPS,
  speckleHosts,
  speckleImportEnabled,
  applySpeckleImport,
  previewSpeckleImport,
  refusalReceipt,
  type PreviewContext,
  type SpeckleReadClient,
  type SpeckleSelection,
  type SpeckleVersionInfo,
} from "../services/speckle-import";

type Version = { info: SpeckleVersionInfo; closure: SpeckleObject[] };
const V1 = fixture.versions.v1 as unknown as Version;
const V2 = fixture.versions.v2 as unknown as Version;
const NOW = new Date("2026-12-09T10:00:00.000Z");
const OWNER = "usr_owner";

function fakeClient(versions: Version[], opts: { fail?: boolean } = {}) {
  const calls: string[] = [];
  const client: SpeckleReadClient = {
    async getVersion(ref) {
      calls.push(`version ${ref.host} ${ref.projectId} ${ref.modelId} ${ref.versionId}`);
      if (opts.fail) throw new Error("synthetic outage");
      return versions.find((v) => v.info.id === ref.versionId)?.info ?? null;
    },
    async getObjectClosure(ref, objectId) {
      calls.push(`objects ${ref.host} ${ref.projectId} ${objectId}`);
      const v = versions.find((x) => x.info.referencedObject === objectId);
      if (!v) throw new Error("unknown object");
      return structuredClone(v.closure);
    },
  };
  return { client, calls };
}

const userBox: SceneObjectInput = {
  id: "user_riser", parentId: null, name: "Riser", group: "set", role: "", kind: "box", params: {},
  position: { x: -10, y: 0.25, z: 0 }, size: { width: 2, height: 0.5, depth: 2 }, rotation: { x: 0, y: 0, z: 0 },
  status: "blockout", asset: null, material: null, notes: null, visible: true, locked: false,
};
function emptyScene(): Scene {
  return sceneSchema.parse({
    id: "scn_synthetic_stage", projectId: "prj_synthetic_venue", title: "Synthetic venue", discipline: "stage",
    bounds: fixture.scene.bounds, revision: 7, settings: {}, objects: [{ ...userBox, provenance: "exact" }],
  });
}
const connection = (over: Partial<Connection> = {}): Connection => ({
  contract: "scenographist.connect/v1", connectionId: "conn_speckle_1", connector: "speckle", label: "Venue model (Speckle)",
  mode: "versioned", direction: "in", access: "read", scope: { projectId: "prj_synthetic_venue", sceneId: null },
  createdAt: "2026-12-09T09:00:00.000Z", expiresAt: null, revokedAt: null, lastSuccessfulExchange: null, ...over,
});
const select = (versionId: string, over: Partial<SpeckleSelection> = {}): SpeckleSelection => ({
  host: fixture.host, projectId: fixture.projectId, modelId: fixture.modelId, versionId,
  originOffset: fixture.placement.originOffset, ...over,
});
const ctx = (scene: Scene, client: SpeckleReadClient | null, over: Partial<PreviewContext> = {}): PreviewContext => ({
  userId: OWNER, projectOwnerId: OWNER, scene, connection: connection(), client, allowedHosts: [fixture.host],
  previewId: "prv_1", now: NOW, enabled: true, ...over,
});

async function importVersion(scene: Scene, v: Version, exchangeId: string) {
  const { client } = fakeClient([V1, V2]);
  const p = await previewSpeckleImport(select(v.info.id), ctx(scene, client));
  if (!p.ok) throw new Error(`preview refused: ${p.reason}`);
  const r = applySpeckleImport(p.plan, { userId: OWNER, scene, connection: connection(), decision: "accept", exchangeId, now: NOW });
  return { preview: p, result: r };
}
const bySource = (scene: Scene) => new Map([...importedObjects(scene, { host: fixture.host, projectId: fixture.projectId, modelId: fixture.modelId })]);
const close = (a: number, b: number) => expect(Math.abs(a - b)).toBeLessThanOrEqual(DIMENSION_TOLERANCE_M);

describe("source reader (speckle-two-versions-synthetic)", () => {
  it("reads units, host ids and skipped elements from version 1", () => {
    const r = readSourceVersion(V1.info.referencedObject, V1.closure);
    if (!r.ok) throw new Error(r.refusal.reason);
    expect(r.read.units).toEqual(fixture.expected.units);
    expect(r.read.elements.map((e) => e.sourceId)).toEqual(Object.keys(fixture.expected.v1.objects).sort());
    expect(r.read.skipped).toMatchObject(fixture.expected.v1.skipped);
  });

  it("maps Speckle unit names to metres and refuses unknown ones", () => {
    expect(speckleUnits("mm")).toEqual({ source: "mm", toMetres: 0.001 });
    expect(speckleUnits("Feet")).toEqual({ source: "ft", toMetres: 0.3048 });
    expect(speckleUnits("us_ft")?.toMetres).toBeCloseTo(0.3048006096, 9);
    for (const u of ["none", "", "furlong", null, undefined, 3]) expect(speckleUnits(u)).toBeNull();
  });

  it("converts Z-up source to Y-up scene and back, and agrees with the export side's toZUp", () => {
    const o = fixture.placement.originOffset;
    const p = { x: 1234, y: -5678, z: 910 };
    const s = sourceToScene(p, 0.001, o);
    expect(s).toEqual({ x: 1.234 + 12, y: 0.91, z: 5.678 + 3 });
    const back = sceneToSource(s, 0.001, o);
    for (const k of ["x", "y", "z"] as const) expect(back[k]).toBeCloseTo(p[k], 9);
    // Removing the offset and scaling, toZUp (scene -> CAD) gives the source point back.
    const zUp = toZUp([s.x - o.x, s.y - o.y, s.z - o.z]).map((n) => n / 0.001);
    zUp.forEach((n, i) => expect(n).toBeCloseTo([p.x, p.y, p.z][i], 9));
  });
});

describe("preview and apply", () => {
  it("previews version 1 without writing, keeping units, origin offset and source ids", async () => {
    const scene = emptyScene();
    const { client, calls } = fakeClient([V1, V2]);
    const p = await previewSpeckleImport(select(V1.info.id), ctx(scene, client));
    if (!p.ok) throw new Error(p.reason);
    importPreviewSchema.parse(p.preview);
    expect(p.preview).toMatchObject({
      connector: "speckle", baseRevision: 7, alreadyApplied: false,
      units: fixture.expected.units, originOffset: fixture.placement.originOffset, summary: fixture.expected.v1.summary,
      source: { system: "speckle", host: fixture.host, projectId: fixture.projectId, modelId: fixture.modelId, versionId: V1.info.id, label: V1.info.message },
      scope: { projectId: scene.projectId, sceneId: scene.id },
    });
    expect(p.preview.sourceIds).toEqual(Object.keys(fixture.expected.v1.objects).sort());
    expect(p.plan.skipped).toHaveLength(2);
    expect(calls).toEqual([
      `version ${fixture.host} ${fixture.projectId} ${fixture.modelId} ${V1.info.id}`,
      `objects ${fixture.host} ${fixture.projectId} ${V1.info.referencedObject}`,
    ]);
    expect(scene.revision).toBe(7);
    expect(scene.objects).toHaveLength(1);
  });

  it("applies version 1: dimensions match the source within tolerance, objects are locked and carry source ids", async () => {
    const scene = emptyScene();
    const { result } = await importVersion(scene, V1, "exc_1");
    if (result.status !== "applied") throw new Error(String(result.status));
    exchangeReceiptSchema.parse(result.receipt);
    expect(result.receipt).toMatchObject({ status: "applied", revision: 8, error: null, direction: "in", ownerId: OWNER });
    expect(result.batch.baseRevision).toBe(7);
    expect(validateScene(result.next)).toEqual([]);
    const objects = bySource(result.next);
    for (const [sourceId, want] of Object.entries(fixture.expected.v1.objects)) {
      const o = objects.get(sourceId)!;
      expect(o.kind).toBe(SOURCE_ELEMENT_KIND);
      expect(o.locked).toBe(true);
      expect(o.params).toMatchObject({ connector: "speckle", sourceId });
      for (const k of ["x", "y", "z"] as const) close(o.position[k], want.position[k]);
      for (const k of ["width", "height", "depth"] as const) close(o.size[k], want.size[k]);
    }
    // The user's own object is untouched.
    expect(result.next.objects.find((o) => o.id === "user_riser")).toEqual(scene.objects[0]);
    // Reopening shows the same version and revision.
    expect(appliedVersion(result.next, { host: fixture.host, projectId: fixture.projectId, modelId: fixture.modelId })).toMatchObject({
      versionId: V1.info.id, revision: 8, exchangeId: "exc_1", units: fixture.expected.units, originOffset: fixture.placement.originOffset,
    });
  });

  it("re-importing the same version changes nothing", async () => {
    const first = await importVersion(emptyScene(), V1, "exc_1");
    if (first.result.status !== "applied") throw new Error("setup");
    const again = await importVersion(first.result.next, V1, "exc_2");
    expect(again.preview.preview).toMatchObject(fixture.expected.v1Again);
    expect(again.preview.plan.ops).toEqual([]);
    expect(again.result.status).toBe("unchanged");
    if (again.result.status !== "unchanged") return;
    expect(again.result.receipt).toMatchObject({ status: "unchanged", revision: null });
    exchangeReceiptSchema.parse(again.result.receipt);
  });

  it("version 2 after version 1 gives a deterministic diff keyed by host ids", async () => {
    const first = await importVersion(emptyScene(), V1, "exc_1");
    if (first.result.status !== "applied") throw new Error("setup");
    const a = await importVersion(first.result.next, V2, "exc_2");
    const b = await importVersion(first.result.next, V2, "exc_2");
    expect(a.preview.preview.summary).toEqual(fixture.expected.v2AfterV1.summary);
    expect(JSON.stringify(a.preview.plan.ops)).toBe(JSON.stringify(b.preview.plan.ops));
    if (a.result.status !== "applied") throw new Error(String(a.result.status));
    const before = bySource(first.result.next), after = bySource(a.result.next);
    expect([...after.keys()].sort()).toEqual(["rvt-uid-column-2-000a30", "rvt-uid-wall-north-000a20", "rvt-uid-wall-south-000a1f"]);
    // Unchanged elements keep the same scene object, untouched.
    expect(after.get("rvt-uid-wall-south-000a1f")).toEqual(before.get("rvt-uid-wall-south-000a1f"));
    // A changed element keeps its scene id; only its geometry moved.
    expect(after.get("rvt-uid-wall-north-000a20")!.id).toBe(before.get("rvt-uid-wall-north-000a20")!.id);
    for (const [id, want] of Object.entries(fixture.expected.v2AfterV1.objects))
      for (const k of ["x", "y", "z"] as const) close(after.get(id)!.position[k], want.position[k]);
    expect(validateScene(a.result.next)).toEqual([]);
    expect(a.result.receipt.revision).toBe(9);
  });

  it("a declined preview writes nothing and leaves no receipt", async () => {
    const scene = emptyScene();
    const { client } = fakeClient([V1]);
    const p = await previewSpeckleImport(select(V1.info.id), ctx(scene, client));
    if (!p.ok) throw new Error(p.reason);
    expect(applySpeckleImport(p.plan, { userId: OWNER, scene, connection: connection(), decision: "decline", exchangeId: "exc_x", now: NOW })).toEqual({ status: "declined" });
  });
});

describe("refusals", () => {
  it("is off unless switched on, approves no host by itself, and no client means no read", async () => {
    for (const value of [undefined, "", "true", "1", "ON"]) expect(speckleImportEnabled({ SPECKLE_IMPORT_ENABLED: value })).toBe(false);
    expect(speckleImportEnabled({ SPECKLE_IMPORT_ENABLED: "on" })).toBe(true);
    expect(speckleHosts({})).toEqual([]);
    expect(speckleHosts({ SPECKLE_ALLOWED_HOSTS: "speckle.example.test, *.example.test 127.0.0.1 a.example.test:8443 https://b.example.test" })).toEqual(["speckle.example.test"]);
    const { client, calls } = fakeClient([V1]);
    expect(await previewSpeckleImport(select(V1.info.id), ctx(emptyScene(), client, { enabled: undefined }))).toMatchObject({ status: 503, reason: "connector_disabled" });
    expect(await previewSpeckleImport(select(V1.info.id), ctx(emptyScene(), null))).toMatchObject({ status: 503, reason: "connector_disabled" });
    expect(calls).toEqual([]);
  });

  it("refuses another user, another project and a revoked connection before any read", async () => {
    const { client, calls } = fakeClient([V1]);
    const s = emptyScene();
    expect(await previewSpeckleImport(select(V1.info.id), ctx(s, client, { userId: "usr_other" }))).toMatchObject({ status: 404, error: "not_owner" });
    expect(await previewSpeckleImport(select(V1.info.id), ctx(s, client, { connection: connection({ scope: { projectId: "prj_other", sceneId: null } }) }))).toMatchObject({ status: 404, error: "not_owner" });
    expect(await previewSpeckleImport(select(V1.info.id), ctx(s, client, { connection: connection({ scope: { projectId: s.projectId, sceneId: "scn_other" } }) }))).toMatchObject({ status: 404, error: "not_owner" });
    expect(await previewSpeckleImport(select(V1.info.id), ctx(s, client, { connection: connection({ connector: "google-drive" }) }))).toMatchObject({ status: 404, error: "not_owner" });
    expect(await previewSpeckleImport(select(V1.info.id), ctx(s, client, { connection: connection({ revokedAt: "2026-12-09T09:30:00.000Z" }) }))).toMatchObject({ status: 401, error: "connection_revoked" });
    expect(calls).toEqual([]);
  });

  it("needs an exact version id: latest, empty and malformed ids are refused before any read", async () => {
    const { client, calls } = fakeClient([V1]);
    for (const v of ["latest", "", "1111AAAA01", "1111aaaa0", "../objects", "1111aaaa01?x"])
      expect(await previewSpeckleImport(select(v), ctx(emptyScene(), client))).toMatchObject({ status: 400, error: "version_not_selected" });
    expect(await previewSpeckleImport(select(V1.info.id, { originOffset: undefined as never }), ctx(emptyScene(), client))).toMatchObject({ error: "version_not_selected" });
    expect(await previewSpeckleImport(select(V1.info.id, { originOffset: { x: NaN, y: 0, z: 0 } }), ctx(emptyScene(), client))).toMatchObject({ error: "version_not_selected" });
    expect(calls).toEqual([]);
  });

  it("reads only owner-approved hosts", async () => {
    const { client, calls } = fakeClient([V1]);
    expect(await previewSpeckleImport(select(V1.info.id), ctx(emptyScene(), client, { allowedHosts: [] }))).toMatchObject({ status: 503, reason: "host_not_allowed" });
    expect(await previewSpeckleImport(select(V1.info.id, { host: "app.speckle.systems" }), ctx(emptyScene(), client))).toMatchObject({ reason: "host_not_allowed" });
    expect(calls).toEqual([]);
  });

  it("refuses a version that is missing, belongs to another model or comes from another application", async () => {
    const { client } = fakeClient([V1]);
    expect(await previewSpeckleImport(select("abcdef0123"), ctx(emptyScene(), client))).toMatchObject({ status: 404, error: "version_not_selected" });
    const other = { ...V1, info: { ...V1.info, modelId: "ffffffffff" } };
    expect(await previewSpeckleImport(select(V1.info.id), ctx(emptyScene(), fakeClient([other]).client))).toMatchObject({ status: 502, reason: "version_mismatch", error: "source_unavailable" });
    const archicad = { ...V1, info: { ...V1.info, sourceApplication: "ArchiCAD27" } };
    expect(await previewSpeckleImport(select(V1.info.id), ctx(emptyScene(), fakeClient([archicad]).client))).toMatchObject({ status: 422, reason: "unsupported_source_application" });
  });

  it("reports a source failure as source_unavailable with a contract receipt", async () => {
    const r = await previewSpeckleImport(select(V1.info.id), ctx(emptyScene(), fakeClient([V1], { fail: true }).client));
    expect(r).toMatchObject({ ok: false, status: 502, error: "source_unavailable" });
    if (r.ok) return;
    const receipt = refusalReceipt(r, { exchangeId: "exc_f", connectionId: "conn_speckle_1", ownerId: OWNER, selection: select(V1.info.id), scope: { projectId: "prj_synthetic_venue", sceneId: "scn_synthetic_stage" }, now: NOW });
    exchangeReceiptSchema.parse(receipt);
    expect(receipt).toMatchObject({ status: "refused", error: "source_unavailable", revision: null });
  });

  it("refuses unknown units at the root or on any mesh", async () => {
    const none = structuredClone(V1);
    none.closure[0].units = "none";
    expect(await previewSpeckleImport(select(V1.info.id), ctx(emptyScene(), fakeClient([none]).client))).toMatchObject({ status: 422, error: "unsupported_units" });
    const furlong = structuredClone(V1);
    furlong.closure.find((o) => o.speckle_type === "Objects.Geometry.Mesh")!.units = "furlong";
    expect(await previewSpeckleImport(select(V1.info.id), ctx(emptyScene(), fakeClient([furlong]).client))).toMatchObject({ status: 422, error: "unsupported_units", detail: { units: "furlong" } });
  });

  it("refuses duplicate host ids", async () => {
    const dup = structuredClone(V1);
    for (const o of dup.closure) if (o.applicationId === "rvt-uid-column-1-000a21") o.applicationId = "rvt-uid-wall-north-000a20";
    expect(await previewSpeckleImport(select(V1.info.id), ctx(emptyScene(), fakeClient([dup]).client))).toMatchObject({
      status: 422, reason: "duplicate_source_id", detail: { sourceIds: ["rvt-uid-wall-north-000a20"] },
    });
  });

  it("refuses oversized sources and patches", async () => {
    const huge = { ...V1, closure: [...V1.closure, ...Array.from({ length: MAX_CLOSURE_OBJECTS }, (_, i) => ({ id: `pad${i}`, speckle_type: "Base" }))] };
    expect(await previewSpeckleImport(select(V1.info.id), ctx(emptyScene(), fakeClient([huge]).client))).toMatchObject({ status: 413, reason: "too_large", error: "too_large", detail: { limit: "closure_objects" } });

    const grid = (id: string, shift: number, count: number): Version => {
      const root = { id: `root${id}`, speckle_type: "Speckle.Core.Models.Collection", units: "mm", elements: [] as unknown[] };
      const closure: SpeckleObject[] = [root];
      for (let i = 0; i < count; i++) {
        const x = (i % 20) * 1000 + shift, y = Math.floor(i / 20) * 1000;
        closure.push({ id: `${id}e${i}`, speckle_type: "Objects.BuiltElements.Column", applicationId: `col-${i}`, units: "mm", displayValue: [{ id: `${id}m${i}`, speckle_type: "Objects.Geometry.Mesh", vertices: [x, y, 0, x + 100, y + 100, 100] }] });
        root.elements.push({ referencedId: `${id}e${i}` });
      }
      return { info: { ...V1.info, id, referencedObject: root.id }, closure };
    };
    const tooMany = grid("aaaaaaaaaa", 0, MAX_IMPORT_ELEMENTS + 1);
    expect(await previewSpeckleImport(select(tooMany.info.id), ctx(emptyScene(), fakeClient([tooMany]).client))).toMatchObject({ status: 413, reason: "too_large", detail: { limit: "elements" } });

    const offset = { x: -10, y: 0, z: 10 };
    const a = grid("aaaaaaaaaa", 0, MAX_IMPORT_ELEMENTS), b = grid("bbbbbbbbbb", 10, MAX_IMPORT_ELEMENTS);
    const pa = await previewSpeckleImport(select(a.info.id, { originOffset: offset }), ctx(emptyScene(), fakeClient([a]).client));
    if (!pa.ok) throw new Error(pa.reason);
    const ra = applySpeckleImport(pa.plan, { userId: OWNER, scene: emptyScene(), connection: connection(), decision: "accept", exchangeId: "exc_a", now: NOW });
    if (ra.status !== "applied") throw new Error(String(ra.status));
    // Every element moved: unlock + remove + add each is over one scene batch.
    expect(await previewSpeckleImport(select(b.info.id, { originOffset: offset }), ctx(ra.next, fakeClient([b]).client))).toMatchObject({
      status: 413, reason: "patch_too_large", error: "too_large", detail: { max: MAX_IMPORT_OPS },
    });
  });

  it("refuses a placement that puts the venue outside the scene", async () => {
    const r = await previewSpeckleImport(select(V1.info.id, { originOffset: { x: 30, y: 0, z: 0 } }), ctx(emptyScene(), fakeClient([V1]).client));
    expect(r).toMatchObject({ status: 422, reason: "scene_violation" });
    if (!r.ok) expect((r.detail as { code: string }[]).every((v) => v.code === "out-of-bounds")).toBe(true);
  });

  it("refuses to apply a stale, expired, foreign or revoked preview", async () => {
    const scene = emptyScene();
    const p = await previewSpeckleImport(select(V1.info.id), ctx(scene, fakeClient([V1]).client));
    if (!p.ok) throw new Error(p.reason);
    const base = { userId: OWNER, scene, connection: connection(), decision: "accept" as const, exchangeId: "exc_r", now: NOW };
    const stale = applySpeckleImport(p.plan, { ...base, scene: { ...scene, revision: 9 } });
    expect(stale).toMatchObject({ status: 409, error: "preview_stale", currentRevision: 9, receipt: { status: "refused", error: "preview_stale", currentRevision: 9 } });
    exchangeReceiptSchema.parse((stale as { receipt: unknown }).receipt);
    expect(applySpeckleImport(p.plan, { ...base, now: new Date(NOW.getTime() + 16 * 60_000) })).toMatchObject({ reason: "preview_expired", error: "preview_stale" });
    expect(applySpeckleImport(p.plan, { ...base, userId: "usr_other" })).toMatchObject({ status: 404, error: "not_owner", receipt: null });
    expect(applySpeckleImport(p.plan, { ...base, scene: { ...scene, id: "scn_other" } })).toMatchObject({ status: 404, error: "not_owner", receipt: null });
    expect(applySpeckleImport(p.plan, { ...base, connection: connection({ revokedAt: NOW.toISOString() }) })).toMatchObject({ status: 401, error: "connection_revoked", receipt: { status: "refused" } });
  });
});
