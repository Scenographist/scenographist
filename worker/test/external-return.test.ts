import { describe, expect, it } from "vitest";
import { compareExternalReturn, prepareExternalReturn } from "../../shared/export/external-return";
import { publicationManifestSchema, sealPublication, sha256Hex } from "../../shared/export/take-publication";
import { applyOps } from "../../shared/scene";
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
