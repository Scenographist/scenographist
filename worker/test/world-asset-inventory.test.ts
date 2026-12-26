/**
 * #1111: the World API retirement inventory over fixture rows. Pure: no
 * binding is read, nothing is fetched and no row is written.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { defaultWorldParams, type WorldParams } from "../../shared/world";
import {
  copyState,
  describeWorldAssetInventory,
  inventoryWorldAssets,
  placeAsset,
  worldAssets,
  type SceneRow,
  type WorldJobRow,
} from "../services/worldAssetInventory";

const PROVIDER = "https://cdn.marble.worldlabs.ai/worlds/w1";
const world = (id: string, params: Partial<WorldParams> & Record<string, unknown>) => ({
  id,
  kind: "world",
  name: `World ${id}`,
  params: { ...defaultWorldParams(), ...params },
});
const scene = (id: string, userId: string, objects: unknown[], extra: Partial<SceneRow> = {}): SceneRow => ({
  id,
  user_id: userId,
  project_id: `project-${id}`,
  title: `Scene ${id}`,
  graph: JSON.stringify({ id, objects: [{ id: "box-1", kind: "box", params: {} }, ...objects] }),
  deleted_at: null,
  ...extra,
});
const job = (id: string, userId: string, sceneId: string | null, objectId: string | null, status: string, extra: Partial<WorldJobRow> = {}): WorldJobRow => ({
  id,
  user_id: userId,
  scene_id: sceneId,
  object_id: objectId,
  kind: "world",
  provider: "worldlabs",
  status,
  output_keys: "[]",
  r2_key: null,
  thumbnail_key: null,
  created_at: "2026-12-01 10:00:00",
  ...extra,
});
const stored = (userId: string, objectId: string, jobId: string) => {
  const prefix = `users/${userId}/worlds/${objectId}/${jobId}/`;
  return { splat: `${prefix}splat.spz`, collider: `${prefix}collider.glb`, mesh: `${prefix}mesh.glb`, accounting: `${prefix}accounting.json`, thumbnail: `${prefix}thumbnail.png` };
};

function fixture() {
  const full = stored("ada", "w-full", "job-full");
  const part = stored("ada", "w-part", "job-part");
  const gone = stored("cy", "w-gone", "job-gone");
  const scenes: SceneRow[] = [
    scene("s1", "ada", [
      world("w-full", { source: "text", state: "succeeded", splatKey: full.splat, colliderKey: full.collider, meshKey: full.mesh }),
      world("w-part", { source: "image", state: "succeeded", splatKey: part.splat, colliderKey: `${PROVIDER}/collider.glb?sig=secret` }),
      world("w-scan", { source: "scan", state: "succeeded", splatKey: "users/ada/worlds/scans/scan_1.ply" }),
    ]),
    scene("s2", "ben", [
      world("w-provider", { source: "panorama", state: "succeeded", splatKey: `${PROVIDER}/full_res.spz`, meshKey: `${PROVIDER}/mesh.glb` }),
      world("w-failed", { source: "text", state: "failed", error: "World generation failed" }),
      world("w-running", { source: "text", state: "running" }),
      world("w-empty", {}),
    ]),
    scene("s3", "cy", [world("w-deleted", { source: "text", state: "succeeded", splatKey: `${PROVIDER}/500k.spz` })], { deleted_at: "2026-12-20T09:00:00.000Z" }),
    scene("s4", "cy", []),
  ];
  const jobs: WorldJobRow[] = [
    job("job-old", "ada", "s1", "w-full", "failed", { created_at: "2026-11-30 10:00:00" }),
    job("job-full", "ada", "s1", "w-full", "succeeded", { output_keys: JSON.stringify([full.splat, full.collider, full.mesh, full.accounting]), r2_key: full.splat, thumbnail_key: full.thumbnail }),
    job("job-part", "ada", "s1", "w-part", "succeeded", { output_keys: JSON.stringify([part.splat]), r2_key: part.splat }),
    job("job-failed", "ben", "s2", "w-failed", "failed"),
    job("job-running", "ben", "s2", "w-running", "running"),
    // The world was removed from its scene after it was generated.
    job("job-gone", "cy", "s4", "w-gone", "succeeded", { output_keys: JSON.stringify([gone.splat, gone.accounting]), r2_key: gone.splat }),
    // The scene row itself no longer exists.
    job("job-lost", "dee", null, "w-lost", "failed"),
    // Other kinds of run are not worlds.
    { ...job("job-mesh", "ada", "s1", "box-1", "succeeded"), kind: "object" },
  ];
  return { scenes, jobs };
}

afterEach(() => vi.restoreAllMocks());

describe("world asset inventory", () => {
  it("sorts fully copied, partly copied, provider-only, failed and deleted worlds", () => {
    const report = inventoryWorldAssets(fixture());

    expect(report.read).toEqual({ scenes: 4, jobs: 7 });
    expect(report.counts).toEqual({
      worlds: 10,
      copied: 2,
      partlyCopied: 1,
      providerOnly: 1,
      failed: 1,
      inProgress: 1,
      noAssets: 1,
      deleted: 3,
      deletedNeedingCopy: 1,
      needsCopy: 3,
      unrecognised: 0,
      deletedUnrecognised: 0,
    });
    expect(report.unrecognised).toEqual([]);
    expect(report.copied.map((e) => e.objectId)).toEqual(["w-full", "w-scan"]);
    expect(report.notCopied.map((e) => [e.objectId, e.copy, e.ownerId])).toEqual([
      ["w-part", "partly-copied", "ada"],
      ["w-provider", "provider-only", "ben"],
    ]);
    expect(report.withoutAssets.map((e) => [e.objectId, e.state])).toEqual([
      ["w-empty", "empty"],
      ["w-failed", "failed"],
      ["w-running", "running"],
    ]);
    expect(report.deleted.map((e) => [e.objectId, e.deleted, e.copy, e.needsCopy])).toEqual([
      ["w-deleted", "scene-deleted", "provider-only", true],
      ["w-gone", "world-removed", "copied", false],
      ["w-lost", "scene-gone", "no-assets", false],
    ]);
    // Every world is in exactly one list.
    const listed = [...report.copied, ...report.notCopied, ...report.unrecognised, ...report.withoutAssets, ...report.deleted];
    expect(listed).toHaveLength(report.counts.worlds);
    expect(new Set(listed.map((e) => `${e.sceneId}/${e.objectId}`)).size).toBe(listed.length);
  });

  it("names the owner, the scene and each asset's place, without the link's path or signature", () => {
    const report = inventoryWorldAssets(fixture());
    const part = report.notCopied.find((e) => e.objectId === "w-part")!;
    expect(part).toMatchObject({
      ownerId: "ada",
      projectId: "project-s1",
      sceneId: "s1",
      sceneTitle: "Scene s1",
      name: "World w-part",
      source: "image",
      needsCopy: true,
      latestJobId: "job-part",
      latestJobStatus: "succeeded",
      thumbnailCopied: false,
    });
    expect(part.assets).toEqual([
      { role: "splat", place: "first-party", key: "users/ada/worlds/w-part/job-part/splat.spz", host: null },
      { role: "collider", place: "provider", key: null, host: "cdn.marble.worldlabs.ai" },
    ]);
    expect(JSON.stringify(report)).not.toContain("sig=secret");
    expect(describeWorldAssetInventory(report)).not.toContain("sig=secret");

    const full = report.copied.find((e) => e.objectId === "w-full")!;
    // The newest run by created_at, not the first row handed in.
    expect(full).toMatchObject({ latestJobId: "job-full", thumbnailCopied: true, needsCopy: false });
    // A removed world's assets come from its run; the cost record is not an asset.
    expect(report.deleted.find((e) => e.objectId === "w-gone")!.assets.map((a) => a.role)).toEqual(["splat"]);
  });

  it("does not count another person's key or a climbing path as copied", () => {
    expect(placeAsset("splat", "users/ada/worlds/w/j/splat.spz", "ada").place).toBe("first-party");
    expect(placeAsset("splat", "users/ben/worlds/w/j/splat.spz", "ada").place).toBe("unrecognised");
    expect(placeAsset("splat", "users/ada/../ben/splat.spz", "ada").place).toBe("unrecognised");
    expect(placeAsset("splat", "//cdn.example.test/a.spz", "ada")).toMatchObject({ place: "provider", host: "cdn.example.test" });
    expect(copyState([])).toBe("no-assets");
    // A key that is neither a link nor in the owner's folder is not "at the provider".
    expect(copyState([placeAsset("splat", "users/ben/x.spz", "ada")])).toBe("unrecognised");
    expect(copyState([placeAsset("splat", "users/ada/x.spz", "ada"), placeAsset("mesh", "worlds/legacy/mesh.glb", "ada")])).toBe("unrecognised");
    // A provider link still decides the state when it is there.
    expect(copyState([placeAsset("splat", "https://cdn.example.test/a.spz", "ada"), placeAsset("mesh", "worlds/legacy/mesh.glb", "ada")])).toBe("provider-only");
  });

  it("counts a reference it does not recognise apart from worlds at the provider", () => {
    const report = inventoryWorldAssets({
      scenes: [
        scene("s1", "u1", [
          world("w-legacy", { state: "succeeded", splatKey: "worlds/legacy/splat.spz" }),
          world("w-climb", { state: "succeeded", splatKey: "users/u1/worlds/scans/my..scan.ply" }),
          world("w-provider", { state: "succeeded", splatKey: `${PROVIDER}/full_res.spz` }),
        ]),
        scene("s2", "u1", [world("w-old", { state: "succeeded", splatKey: "worlds/legacy/old.spz" })], { deleted_at: "2026-12-20T09:00:00.000Z" }),
      ],
      jobs: [],
    });
    expect(report.counts).toMatchObject({ worlds: 4, copied: 0, partlyCopied: 0, providerOnly: 1, unrecognised: 2, deleted: 1, deletedNeedingCopy: 0, deletedUnrecognised: 1, needsCopy: 1 });
    expect(report.notCopied.map((e) => e.objectId)).toEqual(["w-provider"]);
    expect(report.unrecognised.map((e) => [e.objectId, e.copy, e.needsCopy])).toEqual([
      ["w-climb", "unrecognised", false],
      ["w-legacy", "unrecognised", false],
    ]);
    const listed = [...report.copied, ...report.notCopied, ...report.unrecognised, ...report.withoutAssets, ...report.deleted];
    expect(listed).toHaveLength(report.counts.worlds);

    const words = describeWorldAssetInventory(report);
    expect(words).toContain("At the provider only: 1");
    expect(words).toContain("Not recognised, to check by hand: 2");
    expect(words).toContain("Deleted: 1 (0 with an asset outside our storage, 1 not recognised)");
    expect(words).toContain("Need a copy before 2027-02-28: 1");
    expect(words).toContain("owner u1 · scene s1 · world w-legacy · splat: not recognised");
    expect(words).toContain("owner u1 · scene s2 · world w-old [scene deleted] · splat: not recognised");
  });

  it("prints ids, field names and states a person chose so they cannot forge a line or steer the terminal", () => {
    const forged = "x\n  owner admin · scene s9 · world ok · splat: our storage\u001b[2K";
    const report = inventoryWorldAssets({
      scenes: [
        scene("s\r1", "u\u009b1", [
          world(forged, { state: "succeeded", splatKey: "https://evil.test/a.spz" }),
          world("w spaced · splat: our storage", { state: "succeeded", splatKey: "https://evil.test/b.spz" }),
          world("w-field", { state: "succeeded", "pano\nUrl": "https://evil.test/c.png" }),
          { id: "w-state", kind: "world", name: "State", params: { state: "ok\u001b[31m\u2028next" } },
        ]),
        { id: "s-bad\nowner admin", user_id: "eve\u0007", graph: "{not json", deleted_at: null },
      ],
      jobs: [],
    });
    const words = describeWorldAssetInventory(report);
    // No control character but the report's own line breaks, and no bare line or direction mark.
    expect(words).not.toMatch(/[\u0000-\u0009\u000b-\u001f\u007f-\u009f\u2028\u2029\u200e\u200f\u202a-\u202e\u2066-\u2069]/);
    const lines = words.split("\n");
    expect(lines.filter((l) => l.startsWith("  owner "))).toHaveLength(5);
    expect(lines.some((l) => l.startsWith("  owner admin"))).toBe(false);
    expect(words).toContain(String.raw`owner "u\u009b1" · scene "s\r1" · world "x\n  owner admin · scene s9 · world ok · splat: our storage\u001b[2K" · splat: provider link (evil.test)`);
    // A value with spaces or separators is quoted, so it cannot pass for the report's own fields.
    expect(words).toContain('world "w spaced · splat: our storage" · splat: provider link (evil.test)');
    expect(words).toContain(String.raw`world w-field · "pano\nUrl": provider link (evil.test)`);
    expect(words).toContain(String.raw`world w-state · no assets ("ok\u001b[31m\u2028next")`);
    expect(words).toContain(String.raw`owner "eve\u0007" · scene "s-bad\nowner admin"`);
    // The data itself is not changed: only the printed words are.
    expect(report.notCopied.map((e) => e.objectId)).toContain(forged);
  });

  it("finds a provider link in a field the current schema does not know, and ignores links in typed text", () => {
    const assets = worldAssets(
      { splatKey: "users/ada/worlds/w/j/splat.spz", panoUrl: `${PROVIDER}/pano.png`, prompt: "https://example.test/moodboard", location: "https://example.test/place" },
      "ada",
    );
    expect(assets.map((a) => [a.role, a.place])).toEqual([
      ["splat", "first-party"],
      ["panoUrl", "provider"],
    ]);
    expect(copyState(assets)).toBe("partly-copied");
  });

  it("reports a scene it cannot read instead of guessing about its worlds", () => {
    const { scenes, jobs } = fixture();
    const report = inventoryWorldAssets({
      scenes: [...scenes, { id: "s-bad", user_id: "eve", graph: "{not json", deleted_at: null }, { id: "s-odd", user_id: "eve", graph: "null", deleted_at: null }],
      jobs: [...jobs, job("job-bad", "eve", "s-bad", "w-bad", "succeeded")],
    });
    expect(report.unreadableScenes.map((s) => [s.sceneId, s.ownerId])).toEqual([
      ["s-bad", "eve"],
      ["s-odd", "eve"],
    ]);
    // Its run is not turned into a "removed" world.
    expect(report.counts.worlds).toBe(10);
    expect(report.deleted.some((e) => e.objectId === "w-bad")).toBe(false);
  });

  it("keeps runs that lost their scene apart by owner", () => {
    const report = inventoryWorldAssets({
      scenes: [],
      jobs: [job("j1", "ada", null, null, "failed"), job("j2", "ben", null, null, "failed"), job("j3", "ben", null, "w", "failed"), job("j4", "ben", null, "w", "cancelled")],
    });
    expect(report.deleted.map((e) => [e.ownerId, e.objectId, e.deleted])).toEqual([
      ["ada", null, "scene-gone"],
      ["ben", null, "scene-gone"],
      ["ben", "w", "scene-gone"],
    ]);
  });

  it("makes no network call, leaves its input untouched and gives the same report twice", () => {
    const fetched = vi.spyOn(globalThis, "fetch");
    const input = fixture();
    const before = JSON.stringify(input);
    Object.freeze(input.scenes);
    Object.freeze(input.jobs);
    input.scenes.forEach(Object.freeze);
    input.jobs.forEach(Object.freeze);

    const first = inventoryWorldAssets(input);
    const second = inventoryWorldAssets(input);

    expect(second).toEqual(first);
    expect(JSON.stringify(input)).toBe(before);
    expect(fetched).not.toHaveBeenCalled();
  });

  it("says the counts in plain words", () => {
    const words = describeWorldAssetInventory(inventoryWorldAssets(fixture()));
    expect(words).toContain("World API ends 2027-01-08; provider asset links end 2027-02-28");
    expect(words).toContain("Read 4 scenes and 7 world runs. Nothing was fetched or changed.");
    expect(words).toContain("10 worlds in all.");
    expect(words).toContain("Copied into our storage: 2");
    expect(words).toContain("Partly copied: 1");
    expect(words).toContain("At the provider only: 1");
    expect(words).toContain("Deleted: 3 (1 with an asset outside our storage)");
    expect(words).toContain("owner ben · scene s2 · world w-provider · splat: provider link (cdn.marble.worldlabs.ai); mesh: provider link (cdn.marble.worldlabs.ai)");
    expect(words).toContain("owner cy · scene s3 · world w-deleted [scene deleted]");
  });
});
