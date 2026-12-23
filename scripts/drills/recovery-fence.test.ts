import { test } from "node:test";
import assert from "node:assert/strict";
import { canResumeAttempt, prepareIsolatedRestore, type RestoreAuthority } from "./recovery-fence";

const authority: RestoreAuthority = {
  projectId: "fixture", generation: 5, historyThrough: 4,
  withdrawals: [
    { sequence: 3, projectId: "fixture", target: "media", id: "deleted-file" },
    { sequence: 4, projectId: "fixture", target: "grant", id: "withdrawn-connector" },
  ],
  preparedBy: "fixture-initiate", verifiedBy: "fixture-validate", approvedBy: "fixture-resume", evidenceFreshUntil: 30,
};

test("blocks stale writes after older or divergent same-number restores without resurrecting media or grants", () => {
  for (const revision of [9, 12]) {
    const backup = {
      projectId: "fixture", historyThrough: 2, revision, sceneDigest: "b".repeat(64),
      media: ["deleted-file", "kept-file"], grants: ["withdrawn-connector", "other-grant"],
    };
    const restored = prepareIsolatedRestore(backup, authority, backup.sceneDigest, 10);
    assert.equal(restored.state, "verified");
    if (restored.state !== "verified") throw new Error("Expected verified fixture");
    assert.deepEqual(restored.media, ["kept-file"]);
    assert.deepEqual(restored.grants, ["other-grant"]);
    assert.equal(restored.generation, 6);
    assert.equal(canResumeAttempt(restored, { projectId: "fixture", sceneDigest: backup.sceneDigest, generation: 5 }), false);
    assert.equal(canResumeAttempt(restored, { projectId: "fixture", sceneDigest: "a".repeat(64), generation: 6 }), false);
    assert.equal(canResumeAttempt(restored, restored), true);
    assert.deepEqual(backup.media, ["deleted-file", "kept-file"]);
  }
});

test("holds reopening on missing withdrawals, stale telemetry, mismatched bytes or combined duties", () => {
  const backup = { projectId: "fixture", historyThrough: 2, revision: 9, sceneDigest: "b".repeat(64), media: [], grants: [] };
  const cases = [
    { ...authority, withdrawals: [authority.withdrawals[1]] },
    { ...authority, evidenceFreshUntil: 10 },
    { ...authority, approvedBy: authority.verifiedBy },
    { ...authority, projectId: "wrong-project" },
  ];
  for (const candidate of cases) assert.deepEqual(prepareIsolatedRestore(backup, candidate, backup.sceneDigest, 10), { state: "held" });
  assert.deepEqual(prepareIsolatedRestore(backup, authority, "a".repeat(64), 10), { state: "held" });
});

test("holds a withdrawn project and names scenes deleted after the backup", () => {
  const backup = { projectId: "fixture", historyThrough: 2, revision: 9, sceneDigest: "b".repeat(64), media: [], grants: [] };
  const withdraw = (target: "scene" | "project", id: string) => prepareIsolatedRestore(backup, {
    ...authority, historyThrough: 3, withdrawals: [{ sequence: 3, projectId: "fixture", target, id }],
  }, backup.sceneDigest, 10);
  assert.deepEqual(withdraw("project", "fixture"), { state: "held" });
  const scene = withdraw("scene", "deleted-scene");
  assert.deepEqual(scene.state === "verified" && scene.deletedScenes, ["deleted-scene"]);
});
