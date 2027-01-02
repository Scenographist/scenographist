/**
 * #143: Speckle import durability through the real scene persistence path
 * (writeScene -> SceneGraph /ops -> D1 `scenes.graph`), with the synthetic
 * fixture speckle-two-versions-synthetic and hand-computed expectations.
 * No network, no Speckle host or credential.
 */
import { env } from "cloudflare:test";
import { beforeEach, describe, expect, it } from "vitest";
import fixture from "../../docs/contracts/speckle-import.v1.fixture.json";
import type { Connection, ExchangeReceipt } from "../../shared/connect-contract";
import type { Scene, SceneObject } from "../../shared/scene";
import type { SpeckleObject } from "../../shared/speckle-mapping";
import type { ImportPlan, SpeckleReadClient, SpeckleVersionInfo } from "../services/speckle-import";
import type { ExchangeDeps, SceneWriter } from "../services/speckle-exchange";
import { writeScene } from "../services/scene";
import { json, registerUser, requestAs, resetDatabase, type TestUser } from "./helpers";
import { createScene, edit, getScene } from "./scene-fixtures";

type Version = { info: SpeckleVersionInfo; closure: SpeckleObject[] };
const V1 = fixture.versions.v1 as unknown as Version;
const V2 = fixture.versions.v2 as unknown as Version;
const HOST = fixture.host;
const BOUNDS = fixture.scene.bounds; // 40 x 30 x 12 m

beforeEach(resetDatabase);

const modules = async () => ({
  mapping: await import("../../shared/speckle-mapping"),
  exchange: await import("../services/speckle-exchange"),
  contract: await import("../../shared/connect-contract"),
});

/** A version of another model, or the same content under another version id. */
const as = (v: Version, over: Partial<SpeckleVersionInfo>): Version => ({ info: { ...v.info, ...over }, closure: structuredClone(v.closure) });

/** A one-collection version, authored here; vertices are boxes given as [min, max] in the element's units. */
function authored(id: string, units: string, elements: { appId: string; name: string; units?: string; min: number[]; max: number[] }[]): Version {
  const root = { id: `root${id}`, speckle_type: "Speckle.Core.Models.Collection", units, elements: [] as unknown[] };
  const closure: SpeckleObject[] = [root];
  for (const [i, e] of elements.entries()) {
    const [x0, y0, z0] = e.min, [x1, y1, z1] = e.max;
    closure.push({
      id: `${id}e${i}`, speckle_type: "Objects.BuiltElements.Wall:Objects.BuiltElements.Revit.RevitWall", applicationId: e.appId, name: e.name,
      ...(e.units ? { units: e.units } : {}),
      displayValue: [{ id: `${id}m${i}`, speckle_type: "Objects.Geometry.Mesh", vertices: [x0, y0, z0, x1, y0, z0, x1, y1, z0, x0, y1, z0, x0, y0, z1, x1, y0, z1, x1, y1, z1, x0, y1, z1] }],
    });
    root.elements.push({ referencedId: `${id}e${i}` });
  }
  return { info: { id, projectId: fixture.projectId, modelId: fixture.modelId, referencedObject: root.id, message: `authored ${id}`, createdAt: "2026-12-09T09:00:00.000Z", sourceApplication: "Revit2025" }, closure };
}

const userRiser = {
  id: "user_riser", parentId: null, name: "Riser", group: "set", role: "", kind: "box", params: {},
  position: { x: -10, y: 0.25, z: 0 }, size: { width: 2, height: 0.5, depth: 2 }, rotation: { x: 0, y: 0, z: 0 },
  status: "blockout", asset: null, material: null, notes: null, visible: true, locked: false,
};

/** D1 is the recovery source: read the stored graph directly, not through the Durable Object's cache. */
async function stored(sceneId: string): Promise<Scene> {
  const row = await env.DB.prepare("SELECT graph, revision FROM scenes WHERE id=?").bind(sceneId).first<{ graph: string; revision: number }>();
  return { ...(JSON.parse(row!.graph) as Scene), revision: row!.revision };
}

async function setup() {
  const user = await registerUser("speckle-owner@example.com");
  const created = await createScene(user, { bounds: BOUNDS });
  expect((await edit(user, created.id, [{ type: "add", object: userRiser }])).status).toBe(200);
  return { user, scene: await getScene(user, created.id) };
}

/** Exchange deps over the real scene write path, with in-memory preview and receipt stores. */
function realDeps(user: TestUser, versions: Version[]) {
  const plans = new Map<string, ImportPlan>();
  const receipts: ExchangeReceipt[] = [];
  const reads: string[] = [];
  let n = 0;
  const writer: SceneWriter = {
    async read(sceneId, userId) {
      if (userId !== user.id) return null;
      const res = await requestAs(user, `/api/scenes/${sceneId}`);
      return res.status === 200 ? { scene: (await res.json()) as Scene, projectOwnerId: user.id } : null;
    },
    async write(sceneId, userId, batch, source) {
      const res = await writeScene(env, userId, sceneId, batch, source, "drawn");
      const body = (await res.json()) as Scene & { details?: { revision?: number } };
      if (res.status === 200) return { ok: true, revision: body.revision };
      if (res.status === 409) return { ok: false, currentRevision: body.details?.revision ?? -1 };
      throw new Error(`scene write ${res.status}: ${JSON.stringify(body)}`);
    },
  };
  const client: SpeckleReadClient = {
    async getVersion(ref) {
      reads.push(`${ref.modelId}/${ref.versionId}`);
      return versions.find((v) => v.info.id === ref.versionId && v.info.modelId === ref.modelId)?.info ?? null;
    },
    async getObjectClosure(_ref, id) { return structuredClone(versions.find((v) => v.info.referencedObject === id)!.closure); },
  };
  const deps: ExchangeDeps = {
    ids: () => `d${++n}`,
    previews: {
      async put(p) { plans.set(p.previewId, p); },
      async take(id, owner) { const p = plans.get(id); if (!p || p.ownerId !== owner) return null; plans.delete(id); return p; },
    },
    receipts: {
      async append(r) { receipts.push(r); },
      async list(conn, owner) { return receipts.filter((r) => r.connectionId === conn && r.ownerId === owner); },
    },
    scenes: writer,
  };
  const connection: Connection = {
    contract: "scenographist.connect/v1", connectionId: "conn_speckle_1", connector: "speckle", label: "Venue model (Speckle)",
    mode: "versioned", direction: "in", access: "read", scope: { projectId: null, sceneId: null },
    createdAt: "2026-12-09T09:00:00.000Z", expiresAt: null, revokedAt: null, lastSuccessfulExchange: null,
  };
  const ctx = { userId: user.id, connection, client, allowedHosts: [HOST], enabled: true };
  return { deps, ctx, receipts, reads, writer };
}

const sel = (v: Version, originOffset = fixture.placement.originOffset) => ({ host: HOST, projectId: v.info.projectId, modelId: v.info.modelId, versionId: v.info.id, originOffset });

async function importOnce(d: ReturnType<typeof realDeps>, sceneId: string, v: Version, originOffset?: { x: number; y: number; z: number }) {
  const { exchange } = await modules();
  const p = await exchange.startPreview(d.deps, sceneId, sel(v, originOffset), d.ctx);
  if (!p.ok) throw new Error(`preview refused: ${p.reason} ${JSON.stringify(p.detail ?? null)}`);
  return { preview: p.preview, result: await exchange.finishPreview(d.deps, p.preview.previewId, "accept", d.ctx) };
}

const modelOf = (v: Version) => ({ host: HOST, projectId: v.info.projectId, modelId: v.info.modelId });
const near = (a: number, b: number) => expect(Math.abs(a - b), `${a} vs ${b}`).toBeLessThanOrEqual(0.0005);
function expectBox(o: SceneObject | undefined, position: number[], size: number[]) {
  expect(o).toBeDefined();
  near(o!.position.x, position[0]); near(o!.position.y, position[1]); near(o!.position.z, position[2]);
  near(o!.size.width, size[0]); near(o!.size.height, size[1]); near(o!.size.depth, size[2]);
}

describe("the kind and the version record belong to the importer (#1124)", () => {
  const forged = (sourceId = "rvt-uid-wall-south-000a1f") => ({
    ...userRiser, id: "spk_probe", kind: "source-element", locked: true,
    params: { connector: "speckle", model: `${HOST}/${fixture.projectId}/${fixture.modelId}`, sourceId, speckleType: "Objects.BuiltElements.Wall" },
  });
  const model = { model: `${HOST}/${fixture.projectId}/${fixture.modelId}`, versionId: V2.info.id, units: { source: "mm", toMetres: 0.001 },
    originOffset: { x: 0, y: 0, z: 0 }, revision: 1, appliedAt: "2026-12-09T09:00:00.000Z", exchangeId: "exc_forged" };

  it("no other source can add an imported element, change where one came from, or write the version record", async () => {
    const { user, scene } = await setup();
    await importOnce(realDeps(user, [V1]), scene.id, V1);
    const before = await stored(scene.id);
    const wall = before.objects.find((o) => o.kind === "source-element")!;
    const { kindRegistry } = await import("../../shared/scene");
    expect(kindRegistry.has("source-element")).toBe(true);
    const attempts: [string, unknown[]][] = [
      ["add", [{ type: "add", object: forged() }]],
      ["set params", [{ type: "set locked", id: wall.id, locked: false }, { type: "set params", id: wall.id, params: forged("another-wall").params }]],
      ["swap for the user's own", [{ type: "set locked", id: wall.id, locked: false }, { type: "remove", id: wall.id }, { type: "add", object: { ...userRiser, id: wall.id, position: wall.position } }]],
      ["version record", [{ type: "set scene setting", key: "connect-speckle", value: { models: [model] } }]],
      ["clear version record", [{ type: "set scene setting", key: "connect-speckle", value: { models: [] } }]],
    ];
    for (const [name, ops] of attempts) {
      const http = await edit(user, scene.id, ops);
      expect(http.status, name).toBe(422);
      expect(await http.text(), name).toContain("Only an import can");
      // MCP and the command rail write with source "mcp" and "command"; a take pointer with "takes".
      for (const source of ["mcp", "command", "takes", "client"])
        expect((await writeScene(env, user.id, scene.id, { baseRevision: before.revision, ops } as never, source, "drawn")).status, `${name} ${source}`).toBe(422);
    }
    // Replacing the whole scene is the same: no new element, no other record.
    const objects = before.objects.map(({ provenance: _p, ...o }) => o);
    const put = (body: object) => requestAs(user, `/api/scenes/${scene.id}`, json("PUT", { baseRevision: before.revision, objects, ...body }));
    expect((await put({ objects: [...objects, forged()] })).status).toBe(422);
    expect((await put({ settings: { ...before.settings, "connect-speckle": { models: [model] } } })).status).toBe(422);
    expect(await stored(scene.id)).toEqual(before);
  });

  it("the owner can still unlock, move and delete an imported element, and a take restores it", async () => {
    const { user, scene } = await setup();
    const d = realDeps(user, [V1]);
    await importOnce(d, scene.id, V1);
    const wall = (await stored(scene.id)).objects.find((o) => o.kind === "source-element")!;
    const take = (await (await requestAs(user, `/api/scenes/${scene.id}/takes`, json("POST", { name: "With the venue" }))).json()) as { id: string };
    expect((await edit(user, scene.id, [{ type: "set locked", id: wall.id, locked: false }, { type: "move", id: wall.id, position: { ...wall.position, x: wall.position.x - 1 } }])).status).toBe(200);
    expect((await edit(user, scene.id, [{ type: "remove", id: wall.id }])).status).toBe(200);
    expect((await requestAs(user, `/api/takes/${take.id}/restore`, json("POST", {}))).status).toBe(200);
    expect((await stored(scene.id)).objects.find((o) => o.id === wall.id)).toEqual(wall);
  });
});

describe("rollback must keep the registration", () => {
  it("a scene holding imported objects cannot be edited at all if the kind is unregistered", async () => {
    const { user, scene } = await setup();
    const d = realDeps(user, [V1]);
    expect((await importOnce(d, scene.id, V1)).result).toMatchObject({ status: "applied" });
    const { kindRegistry } = await import("../../shared/scene");
    const definition = kindRegistry.get("source-element")!;
    kindRegistry.delete("source-element"); // what "disable the flag" must not do
    try {
      const move = await edit(user, scene.id, [{ type: "move", id: "user_riser", position: { x: -9, y: 0.25, z: 0 } }]);
      expect(move.status).toBe(400); // even an edit of the user's own object
      expect((await stored(scene.id)).revision).toBe(3);
      expect((await getScene(user, scene.id)).objects).toHaveLength(4); // still readable
    } finally {
      kindRegistry.set("source-element", definition);
    }
    expect((await edit(user, scene.id, [{ type: "move", id: "user_riser", position: { x: -9, y: 0.25, z: 0 } }])).status).toBe(200);
  });
});

describe("a pinned version through preview, apply, D1, reopen and a second import", () => {
  it("keeps identities, revision, locks, the user's object and dimensions", async () => {
    const { mapping } = await modules();
    const { user, scene } = await setup();
    expect(scene.revision).toBe(2); // created (1), user riser (2)
    const riserBefore = scene.objects.find((o) => o.id === "user_riser")!;
    const d = realDeps(user, [V1, V2]);

    const first = await importOnce(d, scene.id, V1);
    expect(first.preview).toMatchObject({ baseRevision: 2, summary: { added: 3, changed: 0, removed: 0, unchanged: 0 } });
    expect(first.result).toMatchObject({ status: "applied", receipt: { status: "applied", revision: 3 } });

    // Reopen from D1, the recovery source, and through the API.
    const disk = await stored(scene.id);
    const reopened = await getScene(user, scene.id);
    expect(disk.revision).toBe(3);
    expect(reopened.revision).toBe(3);
    expect(reopened.objects).toEqual(disk.objects);
    const v1 = mapping.importedObjects(disk, modelOf(V1));
    expect([...v1.keys()].sort()).toEqual(["rvt-uid-column-1-000a21", "rvt-uid-wall-north-000a20", "rvt-uid-wall-south-000a1f"]);
    for (const o of v1.values()) {
      expect(o).toMatchObject({ kind: "source-element", locked: true, provenance: "exact", group: "set" });
      expect(o.id).toMatch(/^spk_[0-9a-f]{24}$/);
    }
    // Hand-computed: scene = (x, z, -y) * 0.001 + (12, 0, 3).
    // South wall x 0..8000, y 0..200, z 0..4000 mm -> x 12..20, y 0..4, z 2.8..3.
    expectBox(v1.get("rvt-uid-wall-south-000a1f"), [16, 2, 2.9], [8, 4, 0.2]);
    // North wall y 5800..6000 -> z -3..-2.8.
    expectBox(v1.get("rvt-uid-wall-north-000a20"), [16, 2, -2.9], [8, 4, 0.2]);
    // Column mesh in metres: x 3.8..4.2, y 2.8..3.2, z 0..4 -> x 15.8..16.2, z -0.2..0.2.
    expectBox(v1.get("rvt-uid-column-1-000a21"), [16, 2, 0], [0.4, 4, 0.4]);
    expect(disk.objects.find((o) => o.id === "user_riser")).toEqual(riserBefore);
    expect(mapping.appliedVersion(disk, modelOf(V1))).toMatchObject({ versionId: V1.info.id, revision: 3, originOffset: fixture.placement.originOffset });
    // The scene log names the importer.
    const log = (await (await requestAs(user, `/api/scenes/${scene.id}/ops`)).json()) as { revision: number; source: string }[] | { entries: { revision: number; source: string }[] };
    const entries = Array.isArray(log) ? log : log.entries;
    expect(entries.find((e) => e.revision === 3)?.source).toBe("connect:speckle");

    // Second import: v2 removes C1, moves the north wall 1 m north, adds C2.
    const second = await importOnce(d, scene.id, V2);
    expect(second.preview.summary).toEqual({ added: 1, changed: 1, removed: 1, unchanged: 1 });
    expect(second.result).toMatchObject({ status: "applied", receipt: { revision: 4 } });
    const disk2 = await stored(scene.id);
    const v2 = mapping.importedObjects(disk2, modelOf(V1));
    expect([...v2.keys()].sort()).toEqual(["rvt-uid-column-2-000a30", "rvt-uid-wall-north-000a20", "rvt-uid-wall-south-000a1f"]);
    expect(disk2.objects.some((o) => o.id === v1.get("rvt-uid-column-1-000a21")!.id)).toBe(false); // removed, though it was locked
    expect(v2.get("rvt-uid-wall-south-000a1f")).toEqual(v1.get("rvt-uid-wall-south-000a1f")); // untouched
    expect(v2.get("rvt-uid-wall-north-000a20")!.id).toBe(v1.get("rvt-uid-wall-north-000a20")!.id); // same identity
    expect(v2.get("rvt-uid-wall-north-000a20")!.locked).toBe(true); // re-locked after replacement
    // North wall y 6800..7000 -> z -4..-3.8. C2 x 2000..2400 -> x 14..14.4.
    expectBox(v2.get("rvt-uid-wall-north-000a20"), [16, 2, -3.9], [8, 4, 0.2]);
    expectBox(v2.get("rvt-uid-column-2-000a30"), [14.2, 2, 0], [0.4, 4, 0.4]);
    expect(disk2.objects.find((o) => o.id === "user_riser")).toEqual(riserBefore);

    // Re-importing the held version writes nothing.
    const third = await importOnce(d, scene.id, V2);
    expect(third.preview).toMatchObject({ alreadyApplied: true, summary: { unchanged: 3 } });
    expect(third.result).toMatchObject({ status: "unchanged", receipt: { revision: null } });
    expect((await stored(scene.id)).revision).toBe(4);
    expect(d.receipts.map((r) => [r.status, r.revision])).toEqual([["applied", 3], ["applied", 4], ["unchanged", null]]);
  });
});

describe("cases #229 did not cover", () => {
  it("two models that share host element ids stay separate, each with its own version", async () => {
    const { mapping } = await modules();
    const { user, scene } = await setup();
    // The same Revit file published as two Speckle models: identical UniqueIds.
    const B1 = as(V1, { id: "3333cccc03", modelId: "1a2b3c4d5e" });
    const d = realDeps(user, [V1, V2, B1]);
    await importOnce(d, scene.id, V1);
    const b = await importOnce(d, scene.id, B1, { x: -12, y: 0, z: 3 });
    expect(b.preview.summary).toEqual({ added: 3, changed: 0, removed: 0, unchanged: 0 });
    const disk = await stored(scene.id);
    const a = mapping.importedObjects(disk, modelOf(V1)), bb = mapping.importedObjects(disk, modelOf(B1));
    expect([...a.keys()].sort()).toEqual([...bb.keys()].sort());
    for (const id of a.keys()) expect(a.get(id)!.id).not.toBe(bb.get(id)!.id);
    // B's origin is 24 m west of A's: south wall x 0..8 m -> -12..-4 (A: 12..20).
    expectBox(bb.get("rvt-uid-wall-south-000a1f"), [-8, 2, 2.9], [8, 4, 0.2]);
    expect(disk.objects).toHaveLength(7);
    // A new version of A changes only A's objects.
    const a2 = await importOnce(d, scene.id, V2);
    expect(a2.preview.summary).toEqual({ added: 1, changed: 1, removed: 1, unchanged: 1 });
    const disk2 = await stored(scene.id);
    expect(mapping.importedObjects(disk2, modelOf(B1))).toEqual(bb);
    expect(mapping.appliedVersion(disk2, modelOf(V1))?.versionId).toBe(V2.info.id);
    expect(mapping.appliedVersion(disk2, modelOf(B1))?.versionId).toBe(B1.info.id);
  });

  it("a nonzero offset with asymmetric geometry and mixed units lands where it was measured", async () => {
    const { mapping } = await modules();
    const { user, scene } = await setup();
    const offset = { x: -5.5, y: 0.25, z: 7.75 };
    const odd = authored("4444dddd04", "mm", [
      // mm: x 1000..3500, y -2000..-500, z 300..2700 -> different extent on every axis.
      { appId: "rvt-uid-odd-mm", name: "Odd block", min: [1000, -2000, 300], max: [3500, -500, 2700] },
      // ft: x 0..10, y 0..2, z 0..1 ft.
      { appId: "rvt-uid-odd-ft", name: "Imperial plank", units: "ft", min: [0, 0, 0], max: [10, 2, 1] },
    ]);
    const d = realDeps(user, [odd]);
    const r = await importOnce(d, scene.id, odd, offset);
    expect(r.result).toMatchObject({ status: "applied" });
    const got = mapping.importedObjects(await stored(scene.id), modelOf(odd));
    // mm block: x 1..3.5 - 5.5 = -4.5..-2; y (from z) 0.3..2.7 + 0.25 = 0.55..2.95; z (from -y) 0.5..2 + 7.75 = 8.25..9.75.
    expectBox(got.get("rvt-uid-odd-mm"), [-3.25, 1.75, 9], [2.5, 2.4, 1.5]);
    // ft plank: x 0..3.048 - 5.5; y 0..0.3048 + 0.25; z -0.6096..0 + 7.75.
    expectBox(got.get("rvt-uid-odd-ft"), [1.524 - 5.5, 0.1524 + 0.25, 7.75 - 0.3048], [3.048, 0.3048, 0.6096]);
    expect(mapping.appliedVersion(await stored(scene.id), modelOf(odd))?.originOffset).toEqual(offset);
  });

  it("a version that removes the last element empties the model but keeps its version record", async () => {
    const { mapping } = await modules();
    const { user, scene } = await setup();
    const one = authored("5555eeee05", "mm", [{ appId: "rvt-uid-only", name: "Only wall", min: [0, 0, 0], max: [1000, 200, 3000] }]);
    const none = authored("6666ffff06", "mm", []);
    const d = realDeps(user, [one, none]);
    await importOnce(d, scene.id, one);
    const r = await importOnce(d, scene.id, none);
    expect(r.preview).toMatchObject({ summary: { added: 0, changed: 0, removed: 1, unchanged: 0 }, sourceIds: [] });
    const disk = await stored(scene.id);
    expect(mapping.importedObjects(disk, modelOf(one)).size).toBe(0);
    expect(disk.objects.map((o) => o.id)).toEqual(["user_riser"]);
    expect(mapping.appliedVersion(disk, modelOf(one))).toMatchObject({ versionId: "6666ffff06", revision: 4 });
  });

  it("a replayed batch never applies twice", async () => {
    const { mapping } = await modules();
    const { user, scene } = await setup();
    const d = realDeps(user, [V1]);
    const p = await (await modules()).exchange.startPreview(d.deps, scene.id, sel(V1), d.ctx);
    if (!p.ok) throw new Error(p.reason);
    // Capture the exact batch the seam writes, then post it again.
    let batch: { baseRevision: number; ops: unknown[] } | null = null;
    const real = d.deps.scenes.write;
    d.deps.scenes.write = async (id, u, b, s) => { batch = structuredClone(b); return real(id, u, b, s); };
    expect(await (await modules()).exchange.finishPreview(d.deps, p.preview.previewId, "accept", d.ctx)).toMatchObject({ status: "applied" });
    const replay = await writeScene(env, user.id, scene.id, batch! as never, "connect:speckle", "drawn");
    expect(replay.status).toBe(409);
    const disk = await stored(scene.id);
    expect(disk.revision).toBe(3);
    expect(mapping.importedObjects(disk, modelOf(V1)).size).toBe(3);
  });

  it("a write whose response was lost is recognised as this exchange, not recorded as stale", async () => {
    const { mapping } = await modules();
    const { user, scene } = await setup();
    const d = realDeps(user, [V1]);
    const { exchange } = await modules();
    const p = await exchange.startPreview(d.deps, scene.id, sel(V1), d.ctx);
    if (!p.ok) throw new Error(p.reason);
    // The first attempt commits but its answer is lost; the transport retries and gets 409.
    const real = d.deps.scenes.write;
    d.deps.scenes.write = async (id, u, b, s) => { await real(id, u, b, s); return real(id, u, b, s); };
    const r = await exchange.finishPreview(d.deps, p.preview.previewId, "accept", d.ctx);
    const held = mapping.appliedVersion(await stored(scene.id), modelOf(V1))!;
    expect(r).toMatchObject({ status: "applied", receipt: { status: "applied", exchangeId: held.exchangeId, revision: 3 } });
    expect(d.receipts.map((x) => x.status)).toEqual(["applied"]);
  });

  it("an apply interrupted after the scene write is completed by the next import of that version", async () => {
    const { mapping, exchange, contract } = await modules();
    const { user, scene } = await setup();
    const d = realDeps(user, [V1]);
    const p = await exchange.startPreview(d.deps, scene.id, sel(V1), d.ctx);
    if (!p.ok) throw new Error(p.reason);
    // The scene write lands; the process stops before the receipt is stored.
    const append = d.deps.receipts.append;
    d.deps.receipts.append = async () => { throw new Error("interrupted"); };
    await expect(exchange.finishPreview(d.deps, p.preview.previewId, "accept", d.ctx)).rejects.toThrow("interrupted");
    d.deps.receipts.append = append;
    // Replaying the same preview is refused: a preview is taken once.
    expect(await exchange.finishPreview(d.deps, p.preview.previewId, "accept", d.ctx)).toMatchObject({ status: 404 });
    const held = mapping.appliedVersion(await stored(scene.id), modelOf(V1))!;
    expect(held).toMatchObject({ versionId: V1.info.id, revision: 3 });
    // Importing the version again changes nothing, and restores the missing receipt.
    const again = await importOnce(d, scene.id, V1);
    expect(again.preview.alreadyApplied).toBe(true);
    expect(again.result).toMatchObject({ status: "unchanged" });
    expect((await stored(scene.id)).revision).toBe(3);
    expect(d.receipts.map((r) => [r.exchangeId, r.status, r.revision])).toEqual([
      [held.exchangeId, "applied", 3],
      [expect.any(String), "unchanged", null],
    ]);
    for (const r of d.receipts) contract.exchangeReceiptSchema.parse(r);
    expect(contract.lastSuccessfulExchange(d.receipts)).toBeTruthy();
  });
});
