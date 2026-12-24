import { describe, expect, it } from "vitest";
import { compareExternalReturn, prepareExternalReturn } from "../../shared/export/external-return";
import { publicationManifestSchema, sealPublication, sha256Hex } from "../../shared/export/take-publication";
import { assertMountsCarried, isSeated } from "../../shared/lens/stage/mounting";
import { applyOps, type Scene, type SceneObject } from "../../shared/scene";
import { obj } from "./lens-helpers";
import { externalReturnFixture } from "../../tests/fixtures/publication/external-return";
import saved from "../../tests/fixtures/publication/external-return-case.json";

describe("offline external return", () => {
  it("matches the saved case the client tests read", async () => {
    const { publication, current, returned } = await externalReturnFixture();
    // The GLB's own bytes differ slightly between JavaScript runtimes, so its hash and the digest over it do too.
    const manifest = publicationManifestSchema.parse({ ...publication.manifest, files: saved.publication.manifest.files });
    expect(saved.publication.manifest.files.map(f => f.path)).toEqual(publication.manifest.files.map(f => f.path));
    const sealed = await sealPublication(manifest);
    expect(saved).toEqual(JSON.parse(JSON.stringify({ publication: sealed, current, returned: { ...returned, sentDigest: sealed.digest } })));
  });

  it("keeps sibling overrides, prepares a reversible batch and converges on a repeat", async () => {
    const { current, publication, files, returned } = await externalReturnFixture();
    const compare = (scene = current) => compareExternalReturn(publication.manifest, publication.digest, scene, returned);
    const view = await compare();
    expect(view.findings.map(r => [r.occurrenceId, r.state])).toEqual([
      ["obj_chair", "ready"], ["obj_plinth", "ready"], ["obj_plinth", "ready"], ["obj_statue", "hold"],
    ]);
    const approved = { revision: current.revision, returnDigest: view.returnDigest,
      changes: view.changes.filter(c => c.id === "obj_plinth").map(({ id, field }) => ({ id, field })) };
    const batch = await prepareExternalReturn(publication.manifest, publication.digest, current, returned, approved);
    const applied = applyOps(current, batch.ops);
    expect(applied.objects[0]).toEqual(current.objects[0]);
    expect(applied.objects[1]).toMatchObject({ name: "Bench returned", material: "mat_oak" });
    expect(applyOps(applied, batch.compensation)).toEqual(current);
    expect((await compare(applied)).changes.every(c => c.id !== "obj_plinth")).toBe(true);
    expect(await sha256Hex(files["engine/scene.glb"])).toBe(publication.manifest.files.find(f => f.path === "engine/scene.glb")!.sha256);
    expect(batch.baseRevision).toBe(current.revision);
    expect(batch.compensationBaseRevision).toBe(current.revision + 1);
  });

  it("holds duplicated and lost mapping, conflicting poses, visual proxies and explicit deletion separately", async () => {
    const { current, publication, returned } = await externalReturnFixture();
    const { manifest, digest } = publication;
    const observation = (sourceId: string | null, occurrenceId: string | null, properties = {}) =>
      ({ action: "observe", sourceId, occurrenceId, properties });
    const view = await compareExternalReturn(manifest, digest, current, { ...returned, objects: [
      observation("obj_chair", "obj_chair", { position_m: { x: 5, y: 0.45, z: -2 } }),
      observation(null, null, { name: "Bench" }),
      observation("obj_statue", "obj_statue", { name: "Lost proxy" }),
      { action: "delete", sourceId: "obj_plinth", occurrenceId: "obj_plinth", properties: {} },
    ] });
    expect(view.changes).toEqual([]);
    expect(view.findings.map(r => r.reason)).toEqual([
      "both_changed", "missing_identity", "unsupported_identity", "explicit_deletion_requires_separate_review",
    ]);
    const duplicate = await compareExternalReturn(manifest, digest, current, { ...returned, objects: [
      observation("obj_chair", "obj_chair", { name: "Conflict" }),
      observation("obj_chair", "unmapped", { name: "Duplicate source" }),
    ] });
    expect(duplicate.changes).toEqual([]);
    expect(duplicate.findings.filter(r => r.reason === "duplicate_identity")).toHaveLength(2);
    expect((await compareExternalReturn(manifest, digest, current, { ...returned, mode: "visual_reference" })).changes).toEqual([]);
  });

  it("refuses mismatched take, scene or pending approval, and holds a deleted palette entry", async () => {
    const { current, publication, returned } = await externalReturnFixture();
    const { manifest, digest } = publication;
    await expect(compareExternalReturn(manifest, "a".repeat(64), current, returned)).rejects.toThrow("trusted sent take");
    await expect(compareExternalReturn(manifest, digest, { ...current, id: "different" }, returned)).rejects.toThrow("outside");
    const view = await compareExternalReturn(manifest, digest, current, returned);
    const approval = { revision: current.revision + 1, returnDigest: view.returnDigest, changes: [] };
    await expect(prepareExternalReturn(manifest, digest, current, returned, approval)).rejects.toThrow("stale");
    const [plinth] = returned.objects.filter(o => o.occurrenceId === "obj_plinth");
    const missing = await compareExternalReturn(manifest, digest, current,
      { ...returned, objects: [{ ...plinth, properties: { materialId: "removed-id" } }] });
    expect(missing.findings).toContainEqual(expect.objectContaining({ reason: "unresolved_material_or_inheritance" }));
  });

  const row = (id: string | null, properties = {}) => ({ action: "observe", sourceId: id, occurrenceId: id, properties });
  const float32 = (v: { x: number; y: number; z: number }) => ({ x: Math.fround(v.x), y: Math.fround(v.y), z: Math.fround(v.z) });

  // Blender 5.3.1 hands these back for the sent turn on the left: glTF keeps a quaternion, not the triple.
  it.each([
    [{ x: 0, y: 180, z: 0 }, { x: 180, y: 7.0167096047110005e-15, z: 180 }],
    [{ x: 0, y: -120, z: 0 }, { x: 180, y: -60.0000050490214, z: 180 }],
    [{ x: 0, y: 270, z: 0 }, { x: 0, y: -90, z: 0 }],
    [{ x: 66.74563419387937, y: 143.34746375835846, z: 23.278913592583933 }, { x: -113.25436218756555, y: 36.652534201670875, z: -156.72108704000277 }],
  ])("reads one turn written two ways as unchanged, and still sees a real turn (%o)", async (sentTurn, back) => {
    const { publication, original, returned } = await externalReturnFixture();
    const manifest = structuredClone(publication.manifest), scene = structuredClone(original);
    for (const list of [manifest.objects, scene.objects] as { id: string; rotation?: unknown; rotation_deg?: unknown }[][]) {
      const chair = list.find(o => o.id === "obj_chair")!;
      if (list === manifest.objects) chair.rotation_deg = sentTurn; else chair.rotation = sentTurn;
    }
    const sealed = await sealPublication(manifest);
    const compare = async (now: Scene, rotation_deg: { x: number; y: number; z: number }) => (await compareExternalReturn(sealed.manifest, sealed.digest, now,
      { ...returned, sentDigest: sealed.digest, objects: [row("obj_chair", { rotation_deg })] })).findings.find(f => f.occurrenceId === "obj_chair")!.state;
    expect(await compare(scene, back)).toBe("unchanged");
    expect(await compare(scene, { ...back, y: back.y + 0.001 })).toBe("ready");
    // Turned here, untouched there: this scene's turn stays, and it is not a conflict.
    const local = structuredClone(scene);
    local.objects.find(o => o.id === "obj_chair")!.rotation = { x: 0, y: 10, z: 0 };
    expect(await compare(local, back)).toBe("keep_local");
  });

  it("does not read 32-bit float noise as an edit, or as a conflict with a local move", async () => {
    const { current, original, publication, returned } = await externalReturnFixture();
    const chair = original.objects[0];
    expect(float32(chair.position)).not.toEqual(chair.position);
    const delivery = { ...returned, objects: [row("obj_chair", { position_m: float32(chair.position), rotation_deg: float32(chair.rotation) })] };
    const states = async (scene: typeof current) =>
      (await compareExternalReturn(publication.manifest, publication.digest, scene, delivery)).findings.filter(f => f.field).map(f => f.state);
    expect(await states(original)).toEqual(["unchanged", "unchanged"]);
    // `current` moved the chair, so its position is this side's change and not a conflict.
    expect(await states(current)).toEqual(["keep_local", "unchanged"]);
  });

  it("keeps a real 0.01 mm move, and writes only the axis that moved", async () => {
    const { original, publication, returned } = await externalReturnFixture();
    const chair = original.objects[0];
    const x = Math.fround(chair.position.x + 0.00001);
    const delivery = { ...returned, objects: [row("obj_chair", { position_m: { ...float32(chair.position), x } })] };
    const view = await compareExternalReturn(publication.manifest, publication.digest, original, delivery);
    expect(view.changes.map(c => c.field)).toEqual(["position_m"]);
    expect(applyOps(original, [view.changes[0].forward]).objects[0].position).toEqual({ ...chair.position, x });
    expect(applyOps(applyOps(original, [view.changes[0].forward]), [view.changes[0].reverse])).toEqual(original);
  });

  it("takes the fixtures on a returned bar along in the same batch, and back again", async () => {
    const { current: base, publication, returned } = await externalReturnFixture();
    const hung = (id: string, offset: number, over: Partial<SceneObject> = {}) => obj(id, { kind: "fixture", group: "lights", name: id,
      params: { type: "profile", mode: "1ch", channel: 1, universe: 1, address: 1, colour: "#ffffff", purpose: "Front", positionId: "lx1", offset, focus: { x: 1, y: 0, z: 2 }, beamAngle: 26 },
      position: { x: -6 + offset, y: 5.75, z: -2.5 }, size: { width: 0.3, depth: 0.3, height: 0.4 }, ...over });
    const bar = obj("lx1", { kind: "lighting_position", group: "lights", name: "LX 1", params: { type: "bar", label: "LX1", length: 12, height: 6 },
      position: { x: 0, y: 6, z: -2.5 }, size: { width: 12, depth: 0.1, height: 0.1 } });
    const scene = (...fixtures: SceneObject[]): Scene => ({ ...base, objects: [...base.objects, bar, ...fixtures] });
    const [entry] = publication.manifest.objects;
    const sent = await sealPublication(publicationManifestSchema.parse({ ...publication.manifest, objects: [...publication.manifest.objects,
      ...scene(hung("spot", 1), hung("wash", 3)).objects.slice(base.objects.length).map((o, i) => ({ ...entry, id: o.id, name: o.name, kind: o.kind, position_m: o.position,
        rotation_deg: o.rotation, size_m: o.size, materialId: null, layoutNode: publication.manifest.objects.length + i }))] }));
    const observe = (id: string, properties: object) => ({ action: "observe" as const, sourceId: id, occurrenceId: id, properties });
    const prepare = async (current: Scene, objects: ReturnType<typeof observe>[]) => {
      const file = { ...returned, sentDigest: sent.digest, objects };
      const view = await compareExternalReturn(sent.manifest, sent.digest, current, file);
      return prepareExternalReturn(sent.manifest, sent.digest, current, file, { revision: view.revision, returnDigest: view.returnDigest,
        changes: view.changes.map(({ id, field }) => ({ id, field })) });
    };
    const lowered = observe("lx1", { position_m: { x: 1, y: 4, z: -2.5 }, rotation_deg: { x: 0, y: 90, z: 0 } });
    const current = scene(hung("spot", 1), hung("wash", 3));
    const at = (s: Scene, id: string) => s.objects.find(o => o.id === id)!;

    const batch = await prepare(current, [lowered]);
    const after = applyOps(current, batch.ops);
    expect(new Set(batch.follow.map(op => "id" in op && op.id))).toEqual(new Set(["lx1", "spot", "wash"]));
    // The bar's left end is now at z = -2.5 + 6, and the fixtures keep 1 m and 3 m from it.
    for (const [id, z] of [["spot", 2.5], ["wash", 0.5]] as const) {
      expect(at(after, id).position.x).toBeCloseTo(1, 9);
      expect(at(after, id).position.y).toBeCloseTo(3.75, 9);
      expect(at(after, id).position.z).toBeCloseTo(z, 9);
      expect(isSeated(at(after, "lx1"), at(after, id))).toBe(true);
    }
    expect(at(after, "lx1").params).toMatchObject({ height: 4, length: 12 });
    // The server accepts both directions, and the way back is exact.
    expect(() => assertMountsCarried(current, after, batch.ops)).not.toThrow();
    const back = applyOps(after, batch.compensation);
    expect(back).toEqual(current);
    expect(() => assertMountsCarried(after, back, batch.compensation)).not.toThrow();

    // A fixture the return moved itself goes where the return says.
    const own = await prepare(current, [observe("lx1", { position_m: { x: 0, y: 4, z: -2.5 } }), observe("spot", { position_m: { x: -4, y: 3.7, z: -2.5 } })]);
    expect(at(applyOps(current, own.ops), "spot").position).toEqual({ x: -4, y: 3.7, z: -2.5 });
    expect(own.follow.some(op => op.type === "move" && op.id === "spot")).toBe(false);

    await expect(prepare(scene(hung("spot", 1), hung("wash", 3, { locked: true })), [lowered])).rejects.toThrow("wash hangs on it and is locked");
    expect((await prepare(current, [observe("lx1", { name: "LX 1 renamed" })])).follow).toEqual([]);
  });

  it("lets a person match a lost row to a sent object, and nothing else", async () => {
    const { current, publication, returned } = await externalReturnFixture();
    const { manifest, digest } = publication;
    const delivery = { ...returned, objects: [row(null, { name: "Found again" }), row("obj_chair", {})] };
    const compare = (mappings: { row: number; id: string }[]) => compareExternalReturn(manifest, digest, current, delivery, mappings);
    expect((await compare([])).findings[0]).toMatchObject({ row: 0, reason: "missing_identity" });
    const mappings = [{ row: 0, id: "obj_plinth" }];
    const view = await compare(mappings);
    expect(view.changes.map(c => [c.id, c.field])).toEqual([["obj_plinth", "name"]]);
    const approval = { revision: current.revision, returnDigest: view.returnDigest, changes: [{ id: "obj_plinth", field: "name" }] };
    // The approval must carry the match; without it the change is not available.
    await expect(prepareExternalReturn(manifest, digest, current, delivery, approval)).rejects.toThrow("unavailable");
    const batch = await prepareExternalReturn(manifest, digest, current, delivery, { ...approval, mappings });
    const applied = applyOps(current, batch.ops);
    expect(applied.objects[1].name).toBe("Found again");
    expect(applyOps(applied, batch.compensation)).toEqual(current);
    // A row that kept its identity is never moved, and two rows cannot claim one object.
    await expect(compare([{ row: 1, id: "obj_plinth" }])).rejects.toThrow("lost identity");
    await expect(compare([{ row: 0, id: "nowhere" }])).rejects.toThrow("lost identity");
    await expect(compare([...mappings, ...mappings])).rejects.toThrow("mapped once");
    expect((await compare([{ row: 0, id: "obj_chair" }])).changes).toEqual([]);
  });
});
