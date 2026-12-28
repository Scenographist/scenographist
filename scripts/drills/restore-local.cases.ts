/**
 * The restore drill's cases (#473), each a real run of restore-local.ts on its
 * own disposable local state with synthetic data. Every case takes about a
 * minute, so this file is not part of `scripts/drills/*.test.ts`:
 *
 *   node --import tsx --test scripts/drills/restore-local.cases.ts
 *
 * Each case checks the exit status, the record's status, which steps failed
 * (exactly the expected ones) and the per-store report.
 */
import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

interface DrillRecord {
  status: string;
  exit: number;
  passed: boolean;
  knownSceneReopened: boolean;
  recoverySeconds: number | null;
  storesReopened: boolean;
  oldPackageUnchangedAfterEdit: boolean | null;
  lostStore: string | null;
  failedMigration: null | {
    emptyTarget: { exitStatus: number | null; recorded: boolean; partialTableLeft: boolean; stateAsExpected: boolean; preflightRefused: boolean };
    restoredTarget: { exitStatus: number | null; recorded: boolean; partialTableLeft: boolean; stateAsExpected: boolean };
  };
  stores: { store: string; objects?: number; restored?: number; affected?: number; lastConsistentRevision: number | null; recoverySeconds: number | null }[];
  affected: { owner: string; store?: string; object: string; reason: string }[];
  unreferencedObjects: { source: number; restored: number; byStore: Record<string, number> };
  steps: { step: string; result: string; ok: boolean }[];
}

const root = resolve(import.meta.dirname, "../..");
async function drill(...flags: string[]): Promise<{ code: number | null; record: DrillRecord }> {
  const dir = mkdtempSync(join(tmpdir(), "scenographist-drill-case-"));
  try {
    const file = join(dir, "record.json");
    const code = await new Promise<number | null>((done) => {
      const child = spawn(process.execPath, ["--import", "tsx", "scripts/drills/restore-local.ts", ...flags, "--record", file], { cwd: root, stdio: "ignore" });
      child.once("close", done);
    });
    return { code, record: JSON.parse(readFileSync(file, "utf8")) as DrillRecord };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
const failed = (r: DrillRecord) => r.steps.filter((s) => !s.ok).map((s) => s.step).sort();
/** The failed steps in words: without them a red run says only "1 !== 0". */
const why = (r: DrillRecord) => `${r.status}: ${r.steps.filter((s) => !s.ok).map((s) => `${s.step}: ${s.result}`).join("; ") || "no failed step"}`;
const store = (r: DrillRecord, name: string) => r.stores.find((s) => s.store === name)!;
const THREE = ["export-files", "archived-takes", "project-uploads"] as const;
/** Every store was inventoried, and each reports when it was verified. */
function reported(r: DrillRecord) {
  assert.deepEqual(r.stores.map((s) => s.store), ["d1", "scene-assets", "generation-outputs", "export-files", "archived-takes", "project-uploads"]);
  for (const name of THREE) assert(store(r, name).objects! > 0, `${name} has no inventoried object`);
  for (const s of r.stores.filter((x) => x.store === "d1" || x.objects! > 0)) assert.equal(typeof s.recoverySeconds, "number", s.store);
  assert.equal(typeof r.recoverySeconds, "number");
}

describe("restore drill cases", { concurrency: 3, timeout: 15 * 60_000 }, () => {
  test("clean source: complete, all three stores restored, old package unchanged after a scene edit", async () => {
    const { code, record } = await drill();
    assert.equal(code, 0, why(record));
    assert.deepEqual([record.status, record.passed, failed(record)], ["complete", true, []]);
    reported(record);
    for (const s of record.stores.filter((x) => x.store !== "d1")) assert.deepEqual([s.affected, s.restored], [0, s.objects], s.store);
    assert.equal(record.storesReopened, true);
    assert.equal(record.oldPackageUnchangedAfterEdit, true);
    assert.equal(record.failedMigration, null);
    // The seeded take has a thumbnail besides publication.json and the published file.
    assert.match(record.steps.find((s) => s.step === "Seed stores")!.result, /with a thumbnail/);
    assert(store(record, "archived-takes").objects! >= 3);
    for (const name of ["d1", "scene-assets", "export-files", "archived-takes"]) assert.equal(typeof store(record, name).lastConsistentRevision, "number", name);
    assert.equal(store(record, "project-uploads").lastConsistentRevision, null);
    // The take was frozen, exported and published before the scene's last revision.
    assert(store(record, "export-files").lastConsistentRevision! <= store(record, "d1").lastConsistentRevision!);
  });

  for (const lose of THREE)
    test(`--lose ${lose}: a missing object in that store fails the drill and is the only thing named`, async () => {
      const { code, record } = await drill("--lose", lose);
      assert.equal(code, 1, why(record));
      assert.deepEqual([record.status, record.passed, record.lostStore], ["incomplete", false, lose]);
      assert.deepEqual(failed(record), [`Store ${lose}`, "Verify restored objects"].sort());
      assert(record.affected.length > 0);
      for (const a of record.affected) assert.deepEqual([a.store, a.reason], [lose, "not restored"]);
      reported(record);
      for (const s of record.stores.filter((x) => x.store !== "d1")) assert.equal(s.affected! > 0, s.store === lose, s.store);
      assert.equal(store(record, lose).restored, store(record, lose).objects! - 1);
      // The scene itself still reopens; what is lost is named, not hidden.
      assert.equal(record.knownSceneReopened, true);
      assert(record.steps.some((s) => s.step === "Lost object named" && s.ok));
    });

  test("--with-faults on its own: incomplete, exactly the seeded damage in each store, orphans left out", async () => {
    const { code, record } = await drill("--with-faults");
    assert.equal(code, 1, why(record));
    assert.deepEqual([record.status, record.passed], ["incomplete", false]);
    assert(!record.steps.some((s) => s.step === "Interrupted"));
    for (const step of ["Seed faults", "Seed store faults", "Manifest identity", "Orphans by store", "Fault classification", "Reopen stores in restored environment", "Old package after a scene edit", "Repeat refused"])
      assert(record.steps.some((s) => s.step === step && s.ok), step);
    assert.deepEqual(failed(record), ["Store archived-takes", "Store export-files", "Store project-uploads", "Store scene-assets", "Verify restored objects", "Write R2 manifest"]);
    assert.deepEqual(record.affected.map((a) => `${a.store} ${a.reason}`).sort(), ["archived-takes missing in source", "export-files missing in source", "project-uploads bytes differ", "scene-assets missing in source"]);
    reported(record);
    assert.deepEqual([record.unreferencedObjects.byStore["export-files"], record.unreferencedObjects.byStore["archived-takes"], record.unreferencedObjects.byStore["project-uploads"], record.unreferencedObjects.byStore["generation-outputs"]], [1, 1, 1, 1]);
    assert.equal(record.unreferencedObjects.restored, 0);
    assert.equal(record.knownSceneReopened, true);
  });

  test("--interrupt-after-d1 on its own: rerun refused, resumed into a new target, complete", async () => {
    const { code, record } = await drill("--interrupt-after-d1");
    assert.equal(code, 0, why(record));
    assert.deepEqual([record.status, record.passed, failed(record)], ["complete", true, []]);
    assert(!record.steps.some((s) => s.step === "Seed faults"));
    for (const step of ["Interrupted", "Rerun after interruption", "Resume into a new target", "Repeat refused"]) assert(record.steps.some((s) => s.step === step && s.ok), step);
    assert.match(record.steps.find((s) => s.step === "Rerun after interruption")!.result, /interrupted_run/);
    reported(record);
    for (const s of record.stores.filter((x) => x.store !== "d1")) assert.equal(s.affected, 0, s.store);
    assert.equal(record.oldPackageUnchangedAfterEdit, true);
  });

  test("--fail-migration on its own: the migration fails on both disposable targets, nothing changes, the restore still completes", async () => {
    const { code, record } = await drill("--fail-migration");
    assert.equal(code, 0, why(record));
    assert.deepEqual([record.status, record.passed, failed(record)], ["complete", true, []]);
    for (const step of ["Failed migration on an empty target", "Failed migration on the restored target"]) assert(record.steps.some((s) => s.step === step && s.ok), step);
    const { emptyTarget, restoredTarget } = record.failedMigration!;
    for (const attempt of [emptyTarget, restoredTarget]) {
      assert.notEqual(attempt.exitStatus, 0);
      assert.deepEqual([attempt.recorded, attempt.partialTableLeft, attempt.stateAsExpected], [false, false, true]);
    }
    // The half-prepared target holds tables, so a restore into it is refused.
    assert.equal(emptyTarget.preflightRefused, true);
    assert.match(record.steps.find((s) => s.step === "Failed migration on an empty target")!.result, /target_not_empty/);
    // The restored target still serves everything after the failed migration.
    reported(record);
    assert.deepEqual([record.knownSceneReopened, record.storesReopened, record.oldPackageUnchangedAfterEdit], [true, true, true]);
  });

  test("--skip-r2: D1 alone fails every store that holds an object", async () => {
    const { code, record } = await drill("--skip-r2");
    assert.equal(code, 1, why(record));
    assert.deepEqual([record.status, record.passed, record.knownSceneReopened], ["incomplete", false, false]);
    for (const name of ["scene-assets", ...THREE]) assert.deepEqual([store(record, name).restored, store(record, name).lastConsistentRevision], [0, null], name);
    assert(record.affected.every((a) => a.reason === "not restored"));
  });
});
