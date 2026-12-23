import { describe, expect, it } from "vitest";
import { compareExternalReturn, prepareExternalReturn } from "../../shared/export/external-return";
import { sha256Hex } from "../../shared/export/take-publication";
import { applyOps } from "../../shared/scene";
import { externalReturnFixture } from "../../tests/fixtures/publication/external-return";

describe("offline external return", () => {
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
});
