import test from "node:test";
import assert from "node:assert/strict";
import { FAILING_MIGRATION, classifyRestore, failedMigrationProblems, parseRestoreArgs, r2KeyAbsent, referencedKeys, restoreInventory, storeOfKey, storeReports, uploadDigest, type InventoryInput } from "./restore-local";

test("--with-faults is a local option and cannot be repeated", () => {
  assert.equal(parseRestoreArgs(["--with-faults"]).withFaults, true);
  assert.throws(() => parseRestoreArgs(["--with-faults", "--with-faults"]), /local-only/);
});

test("the manifest names which scene object or job needs each key", () => {
  const graph = JSON.stringify({ objects: [{ id: "obj-a", asset: "users/u/assets/a.png" }, { id: "obj-b", asset: null, material: { map: "users/u/assets/b.png" } }] });
  const refs = referencedKeys([{ id: "scene-1", graph }], [{ id: "job-1", outputKeys: JSON.stringify(["users/u/models/job-1.glb", "users/u/assets/a.png"]) }, { id: "job-2", outputKeys: "not json" }]);
  assert.deepEqual([...refs.keys()].sort(), ["users/u/assets/a.png", "users/u/assets/b.png", "users/u/models/job-1.glb"]);
  assert.equal(refs.get("users/u/assets/a.png")!.length, 2);
  assert.match(refs.get("users/u/assets/b.png")![0], /^scene sha256:\w{12} object sha256:\w{12}$/);
  assert.match(refs.get("users/u/models/job-1.glb")![0], /^job sha256:\w{12}$/);
  for (const owners of refs.values()) for (const o of owners) assert.doesNotMatch(o, /scene-1|obj-|job-1|users\//);
});

test("restore classification: complete only when every object is byte-identical", () => {
  const manifest = [
    { key: "k1", owners: ["scene X object A"], sha256: "aa" },
    { key: "k2", owners: ["scene X object B"], sha256: null },
    { key: "k3", owners: ["job J"], sha256: "cc" },
    { key: "k4", owners: ["job K"], sha256: "dd" },
  ];
  const restored = new Map<string, string | null>([["k1", "aa"], ["k2", null], ["k3", null], ["k4", "ee"]]);
  assert.deepEqual(classifyRestore(manifest, restored).map((x) => [x.owner, x.reason]), [
    ["scene X object B", "missing in source"],
    ["job J", "not restored"],
    ["job K", "bytes differ"],
  ]);
  assert.deepEqual(classifyRestore(manifest.slice(0, 1), new Map([["k1", "aa"]])), []);
});

test("only R2's own 'key does not exist' answer counts as an absent object", () => {
  assert.equal(r2KeyAbsent("Downloading \"users/x\" from \"b\".\n\u001b[31m✘ \u001b[41;31m[\u001b[41;97mERROR\u001b[41;31m]\u001b[0m The specified key does not exist.\n"), true);
  assert.equal(r2KeyAbsent("[Error: EISDIR: illegal operation on a directory, open '/tmp/x/restored-2']"), false);
  assert.equal(r2KeyAbsent("wrangler: command failed, connection refused"), false);
});

// #473: export files, archived takes (publications, thumbnails) and project uploads.
const U = "users/u1";
const UPLOAD = "a".repeat(64);
const fixture = (): InventoryInput => ({
  scenes: [{ id: "scene-1", graph: JSON.stringify({ objects: [{ id: "obj-a", asset: `${U}/assets/a.png` }] }), revision: 7 }],
  jobs: [{ id: "job-1", outputKeys: JSON.stringify([`${U}/models/job-1.glb`]) }],
  exportFiles: [
    { packageId: "exp-1", path: "scene.glb", r2Key: `${U}/exports/exp-1/scene.glb`, status: "succeeded", revision: 5 },
    { packageId: "exp-1", path: "manifest.json", r2Key: `${U}/exports/exp-1/manifest.json`, status: "succeeded", revision: 5 },
    { packageId: "exp-2", path: "scene.glb", r2Key: `${U}/exports/exp-2/scene.glb`, status: "succeeded", revision: 6 },
    { packageId: "exp-3", path: "scene.glb", r2Key: `${U}/exports/exp-3/scene.glb`, status: "failed", revision: 6 },
  ],
  publications: [{ takeId: "take-1", r2Prefix: `${U}/publications/pub-1/`, manifest: JSON.stringify({ files: [{ path: "scene.glb", bytes: 3, sha256: "x" }] }), revision: 5 }],
  thumbnails: [{ takeId: "take-2", key: `${U}/takes/take-2.png`, revision: 6 }],
  projects: [{ id: "proj-1", userId: "u1" }],
  objectKeys: [`${U}/projects/proj-1/files/${UPLOAD}`],
});
const entries = (input: InventoryInput) => [...restoreInventory(input)].map(([key, v]) => ({ key, ...v, sha256: uploadDigest(key) ?? `sha-${key}` }));
const allRestored = (list: { key: string; sha256: string }[]) => new Map<string, string | null>(list.map((m) => [m.key, m.sha256]));

test("--lose names one of the three stores, once, and nothing else", () => {
  for (const store of ["export-files", "archived-takes", "project-uploads"]) assert.equal(parseRestoreArgs(["--lose", store]).lose, store);
  assert.equal(parseRestoreArgs([]).lose, undefined);
  for (const bad of [["--lose"], ["--lose", "scene-assets"], ["--lose", "d1"], ["--lose", "export-files", "--lose", "archived-takes"]])
    assert.throws(() => parseRestoreArgs(bad), /local-only/);
});

test("--with-faults and --interrupt-after-d1 are each accepted on their own", () => {
  assert.deepEqual([parseRestoreArgs(["--with-faults"]).withFaults, parseRestoreArgs(["--with-faults"]).interruptAfterD1], [true, false]);
  assert.deepEqual([parseRestoreArgs(["--interrupt-after-d1"]).withFaults, parseRestoreArgs(["--interrupt-after-d1"]).interruptAfterD1], [false, true]);
});

test("the inventory lists export files, take publications and thumbnails, and project uploads, each in its store", () => {
  const inv = restoreInventory(fixture());
  const store = (key: string) => inv.get(key)?.units.map((u) => u.store);
  assert.deepEqual(store(`${U}/assets/a.png`), ["scene-assets"]);
  assert.deepEqual(store(`${U}/models/job-1.glb`), ["generation-outputs"]);
  assert.deepEqual(store(`${U}/exports/exp-1/scene.glb`), ["export-files"]);
  assert.deepEqual(store(`${U}/exports/exp-2/scene.glb`), ["export-files"]);
  assert.deepEqual(store(`${U}/publications/pub-1/publication.json`), ["archived-takes"]);
  assert.deepEqual(store(`${U}/publications/pub-1/files/scene.glb`), ["archived-takes"]);
  assert.deepEqual(store(`${U}/takes/take-2.png`), ["archived-takes"]);
  assert.deepEqual(store(`${U}/projects/proj-1/files/${UPLOAD}`), ["project-uploads"]);
  // A file that was never written has no object to restore.
  assert.equal(inv.has(`${U}/exports/exp-3/scene.glb`), false);
  assert.equal(inv.size, 9);
  // Owners are redacted: no id, path or key.
  for (const v of inv.values()) for (const o of v.owners) assert.doesNotMatch(o, /exp-|take-|proj-|scene\.glb|users\//);
  assert.match(inv.get(`${U}/exports/exp-1/scene.glb`)!.owners[0], /^export sha256:\w{12} file sha256:\w{12}$/);
  assert.match(inv.get(`${U}/projects/proj-1/files/${UPLOAD}`)!.owners[0], /^project sha256:\w{12} upload sha256:\w{12}$/);
});

test("a package's saved limitations are restored with its files, and only when the bucket holds them (#559)", () => {
  const input = fixture(), saved = `${U}/exports/exp-1/limitations.json`, orphan = `${U}/exports/exp-gone/limitations.json`;
  input.objectKeys.push(saved, orphan);
  const inv = restoreInventory(input);
  assert.deepEqual(inv.get(saved)?.units.map((u) => [u.store, u.revision]), [["export-files", 5]]);
  assert.match(inv.get(saved)!.owners[0], /^export sha256:\w{12} limitations$/);
  // exp-2 has none, as every package written before #559: not a missing object.
  assert.equal(inv.has(`${U}/exports/exp-2/limitations.json`), false);
  assert.equal(inv.has(orphan), false);
  assert.equal(inv.size, 10);
});

for (const [store, key] of [
  ["export-files", `${U}/exports/exp-1/scene.glb`],
  ["archived-takes", `${U}/publications/pub-1/files/scene.glb`],
  ["project-uploads", `${U}/projects/proj-1/files/${UPLOAD}`],
] as const)
  test(`a missing R2 object in ${store} is affected, in that store only`, () => {
    const manifest = entries(fixture());
    assert.deepEqual(classifyRestore(manifest, allRestored(manifest)), []);
    const restored = allRestored(manifest);
    restored.set(key, null);
    const affected = classifyRestore(manifest, restored);
    assert.deepEqual(affected.map((x) => [x.store, x.reason]), [[store, "not restored"]]);
    for (const report of storeReports(manifest, restored)) assert.equal(report.affected, report.store === store ? 1 : 0, report.store);
    // The same object already gone from the source (D1 or the listing still names it).
    const gone = manifest.map((m) => (m.key === key ? { ...m, sha256: null } : m));
    assert.deepEqual(classifyRestore(gone, allRestored(manifest)).map((x) => [x.store, x.reason]), [[store, "missing in source"]]);
  });

test("an upload whose bytes are not what its key promises is reported as bytes differ", () => {
  const manifest = entries(fixture());
  const restored = allRestored(manifest);
  restored.set(`${U}/projects/proj-1/files/${UPLOAD}`, "b".repeat(64));
  assert.deepEqual(classifyRestore(manifest, restored).map((x) => [x.store, x.reason]), [["project-uploads", "bytes differ"]]);
  assert.equal(uploadDigest(`${U}/projects/proj-1/files/${UPLOAD}`), UPLOAD);
  assert.equal(uploadDigest(`${U}/projects/proj-1/brief-draft.json`), null);
});

test("a key shared between owners or stores is one entry with every owner", () => {
  const input = fixture();
  const upload = `${U}/projects/proj-1/files/${UPLOAD}`;
  // The same upload is also a scene object's asset, and two takes share one thumbnail.
  input.scenes.push({ id: "scene-2", graph: JSON.stringify({ objects: [{ id: "obj-b", asset: upload }] }), revision: 2 });
  input.thumbnails.push({ takeId: "take-3", key: `${U}/takes/take-2.png`, revision: 6 });
  const inv = restoreInventory(input);
  assert.equal(inv.size, 9);
  assert.deepEqual(inv.get(upload)!.units.map((u) => u.store), ["scene-assets", "project-uploads"]);
  assert.equal(inv.get(upload)!.owners.length, 2);
  assert.equal(inv.get(`${U}/takes/take-2.png`)!.owners.length, 2);
  // Losing the one object affects both owners, each in its own store.
  const manifest = entries(input);
  const restored = allRestored(manifest);
  restored.set(upload, null);
  assert.deepEqual(classifyRestore(manifest, restored).map((x) => x.store).sort(), ["project-uploads", "scene-assets"]);
  const reports = Object.fromEntries(storeReports(manifest, restored).map((r) => [r.store, r.affected]));
  assert.deepEqual([reports["scene-assets"], reports["project-uploads"], reports["export-files"]], [1, 1, 0]);
});

test("an orphan in any store is not inventoried: no row or project owns it", () => {
  const input = fixture();
  const orphans = [
    `${U}/exports/exp-gone/scene.glb`,
    `${U}/publications/pub-gone/files/scene.glb`,
    `${U}/projects/proj-gone/files/${"c".repeat(64)}`,
    // Another user's key naming this user's project is not this project's upload.
    `users/u2/projects/proj-1/files/${"d".repeat(64)}`,
    `${U}/models/job-gone.glb`,
  ];
  input.objectKeys.push(...orphans);
  const inv = restoreInventory(input);
  assert.equal(inv.size, 9);
  for (const key of orphans) assert.equal(inv.has(key), false, key);
  assert.deepEqual(orphans.map(storeOfKey), ["export-files", "archived-takes", "project-uploads", "project-uploads", "generation-outputs"]);
  assert.equal(storeOfKey(`${U}/assets/a.png`), null);
});

test("each store reports its recovery time and the last revision it is consistent at", () => {
  const manifest = entries(fixture());
  const seconds = { "scene-assets": 1.5, "export-files": 4, "archived-takes": 6.5, "project-uploads": 8 };
  const by = (restored: Map<string, string | null>) => Object.fromEntries(storeReports(manifest, restored, seconds).map((r) => [r.store, r]));
  const clean = by(allRestored(manifest));
  assert.deepEqual(Object.keys(clean), ["scene-assets", "generation-outputs", "export-files", "archived-takes", "project-uploads"]);
  assert.deepEqual([clean["scene-assets"].lastConsistentRevision, clean["export-files"].lastConsistentRevision, clean["archived-takes"].lastConsistentRevision], [7, 6, 6]);
  // Jobs and uploads carry no scene revision, and the report says so instead of inventing one.
  assert.equal(clean["generation-outputs"].lastConsistentRevision, null);
  assert.equal(clean["project-uploads"].lastConsistentRevision, null);
  assert.match(clean["project-uploads"].revisionBasis, /^none: /);
  assert.deepEqual([clean["export-files"].objects, clean["export-files"].restored, clean["export-files"].recoverySeconds], [3, 3, 4]);
  assert.equal(clean["generation-outputs"].recoverySeconds, null);
  // Losing the newest package's file moves the store back to the older package's revision.
  const restored = allRestored(manifest);
  restored.set(`${U}/exports/exp-2/scene.glb`, null);
  assert.deepEqual([by(restored)["export-files"].lastConsistentRevision, by(restored)["export-files"].restored], [5, 2]);
  // One file of a package lost: that package is not consistent, the other still is.
  const partial = allRestored(manifest);
  partial.set(`${U}/exports/exp-1/manifest.json`, null);
  assert.equal(by(partial)["export-files"].lastConsistentRevision, 6);
  // Nothing consistent in a store: no revision.
  const none = allRestored(manifest);
  none.set(`${U}/publications/pub-1/publication.json`, null);
  none.set(`${U}/takes/take-2.png`, null);
  assert.equal(by(none)["archived-takes"].lastConsistentRevision, null);
});

test("a publication whose stored manifest cannot be read fails the inventory instead of dropping its files", () => {
  for (const manifest of ["not json", null, "{}", JSON.stringify({ files: "scene.glb" }), JSON.stringify({ files: [{ bytes: 3 }] }), JSON.stringify({ files: [{ path: "" }] })]) {
    const input = fixture();
    input.publications[0].manifest = manifest;
    assert.throws(() => restoreInventory(input), /^Error: The stored publication manifest of take sha256:\w{12} cannot be read/, String(manifest));
  }
  // A publication with no files is still readable: only publication.json is listed.
  const input = fixture();
  input.publications[0].manifest = JSON.stringify({ files: [] });
  const inv = restoreInventory(input);
  assert.equal(inv.has(`${U}/publications/pub-1/publication.json`), true);
  assert.equal(inv.has(`${U}/publications/pub-1/files/scene.glb`), false);
});

test("--fail-migration is a local option, accepted on its own and once", () => {
  assert.equal(parseRestoreArgs(["--fail-migration"]).failMigration, true);
  assert.equal(parseRestoreArgs([]).failMigration, undefined);
  assert.deepEqual([parseRestoreArgs(["--fail-migration"]).withFaults, parseRestoreArgs(["--fail-migration"]).interruptAfterD1], [false, false]);
  assert.throws(() => parseRestoreArgs(["--fail-migration", "--fail-migration"]), /local-only/);
});

test("a failed migration is safe only when it failed, is not recorded, left nothing behind and changed nothing", () => {
  const safe = { exitStatus: 1, recorded: false, partialTableLeft: false, stateAsExpected: true };
  assert.deepEqual(failedMigrationProblems(safe), []);
  // Negative controls: each way the failure could go unnoticed is named on its own.
  assert.deepEqual(failedMigrationProblems({ ...safe, exitStatus: 0 }), ["the migration command reported success"]);
  assert.deepEqual(failedMigrationProblems({ ...safe, recorded: true }), ["the failed migration is recorded as applied"]);
  assert.deepEqual(failedMigrationProblems({ ...safe, partialTableLeft: true }), ["the failed migration's first statement was left behind"]);
  assert.deepEqual(failedMigrationProblems({ ...safe, stateAsExpected: false }), ["the target is not in the state it had before the failed migration"]);
  assert.equal(failedMigrationProblems({ exitStatus: 0, recorded: true, partialTableLeft: true, stateAsExpected: false }).length, 4);
  // The synthetic migration sorts after every real one and its first statement is valid on its own.
  assert.match(FAILING_MIGRATION.name, /^9999_[a-z_]+\.sql$/);
  assert.match(FAILING_MIGRATION.sql, new RegExp(`^CREATE TABLE ${FAILING_MIGRATION.table} `));
});
