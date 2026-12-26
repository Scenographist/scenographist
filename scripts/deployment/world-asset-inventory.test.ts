/**
 * World asset inventory script (#1111). Fixture-only: temporary files stand in
 * for the database exports. No socket is opened and nothing is written but
 * the fixtures themselves.
 */
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { INVENTORY_QUERIES, inventoryFromExports, main, rowsFrom } from "./world-asset-inventory";

const roots: string[] = [];
after(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const world = (id: string, params: Record<string, unknown>) => ({ id, kind: "world", name: id, params: { source: "text", state: "succeeded", ...params } });
const SCENES = [
  { id: "s1", user_id: "ada", project_id: "p1", title: "Stage", deleted_at: null, graph: JSON.stringify({ objects: [world("w-ours", { splatKey: "users/ada/worlds/w-ours/j1/splat.spz" }), world("w-theirs", { splatKey: "https://cdn.marble.worldlabs.ai/w/full_res.spz?sig=secret" })] }) },
  { id: "s2", user_id: "ben", project_id: "p2", title: "Gone", deleted_at: "2026-12-20T09:00:00.000Z", graph: JSON.stringify({ objects: [world("w-deleted", { state: "failed" })] }) },
];
const JOBS = [
  { id: "j1", user_id: "ada", scene_id: "s1", object_id: "w-ours", kind: "world", provider: "worldlabs", status: "succeeded", output_keys: '["users/ada/worlds/w-ours/j1/splat.spz"]', r2_key: "users/ada/worlds/w-ours/j1/splat.spz", thumbnail_key: null, created_at: "2026-12-01 10:00:00" },
];
function exportsIn(scenes: unknown, jobs: unknown) {
  const root = mkdtempSync(join(tmpdir(), "world-inventory-"));
  roots.push(root);
  writeFileSync(join(root, "scenes.json"), typeof scenes === "string" ? scenes : JSON.stringify(scenes));
  writeFileSync(join(root, "jobs.json"), JSON.stringify(jobs));
  return { scenes: join(root, "scenes.json"), jobs: join(root, "jobs.json") };
}
function run(argv: string[]) {
  const out: string[] = [];
  const errors: string[] = [];
  const original = console.error;
  console.error = (line: string) => void errors.push(line);
  try {
    return { code: main(argv, (line) => void out.push(line)), out: out.join("\n"), errors: errors.join("\n") };
  } finally {
    console.error = original;
  }
}

test("the two queries only read", () => {
  for (const query of Object.values(INVENTORY_QUERIES)) {
    assert.match(query, /^SELECT /);
    assert.doesNotMatch(query, /\b(INSERT|UPDATE|DELETE|DROP|ALTER|CREATE|REPLACE|PRAGMA)\b|;/i);
  }
  const printed = run(["--sql"]);
  assert.equal(printed.code, 0);
  assert.ok(printed.out.includes(INVENTORY_QUERIES.scenes) && printed.out.includes(INVENTORY_QUERIES.jobs));
});

test("rows are read from a plain array and from wrangler's result sets", () => {
  assert.deepEqual(rowsFrom(JSON.stringify(JOBS)), JOBS);
  assert.deepEqual(rowsFrom(JSON.stringify([{ results: JOBS, success: true, meta: {} }])), JOBS);
  assert.throws(() => rowsFrom('{"results":[]}'), /Expected a JSON array/);
  assert.throws(() => rowsFrom("users/ada secret {"), (error: Error) => error.message === "An export is not valid JSON");
});

test("the report counts copied, provider-only and deleted worlds from the exports", () => {
  const report = inventoryFromExports(JSON.stringify([{ results: SCENES, success: true }]), JSON.stringify(JOBS));
  assert.deepEqual(report.read, { scenes: 2, jobs: 1 });
  assert.deepEqual(report.copied.map((e) => e.objectId), ["w-ours"]);
  assert.deepEqual(report.notCopied.map((e) => [e.ownerId, e.objectId, e.copy]), [["ada", "w-theirs", "provider-only"]]);
  assert.deepEqual(report.deleted.map((e) => [e.objectId, e.deleted]), [["w-deleted", "scene-deleted"]]);
  assert.equal(report.counts.needsCopy, 1);
});

test("the script prints the report, opens no connection and leaves the exports as they were", () => {
  const files = exportsIn(SCENES, JOBS);
  const before = [readFileSync(files.scenes, "utf8"), readFileSync(files.jobs, "utf8")];
  const realFetch = globalThis.fetch;
  let fetched = 0;
  globalThis.fetch = (() => {
    fetched++;
    throw new Error("The inventory must not fetch");
  }) as typeof fetch;
  try {
    const words = run(["--scenes", files.scenes, "--jobs", files.jobs]);
    assert.equal(words.code, 0);
    assert.match(words.out, /3 worlds in all\./);
    assert.match(words.out, /At the provider only: 1/);
    assert.match(words.out, /owner ada · scene s1 · world w-theirs · splat: provider link \(cdn\.marble\.worldlabs\.ai\)/);
    assert.doesNotMatch(words.out, /sig=secret/);

    const json = run(["--scenes", files.scenes, "--jobs", files.jobs, "--json"]);
    assert.equal(json.code, 0);
    assert.deepEqual(JSON.parse(json.out).counts, { worlds: 3, copied: 1, partlyCopied: 0, providerOnly: 1, failed: 0, inProgress: 0, noAssets: 0, deleted: 1, deletedNeedingCopy: 0, needsCopy: 1, unrecognised: 0, deletedUnrecognised: 0 });
    assert.doesNotMatch(json.out, /sig=secret/);
  } finally {
    globalThis.fetch = realFetch;
  }
  assert.equal(fetched, 0);
  assert.deepEqual([readFileSync(files.scenes, "utf8"), readFileSync(files.jobs, "utf8")], before);
});

test("bad input stops with a message that does not repeat the rows", () => {
  assert.equal(run([]).code, 1);
  assert.equal(run(["--unknown"]).code, 1);

  const broken = exportsIn('[{"id":"s1","user_id":"ada-private"', JOBS);
  const unreadable = run(["--scenes", broken.scenes, "--jobs", broken.jobs]);
  assert.equal(unreadable.code, 1);
  assert.match(unreadable.errors, /An export is not valid JSON/);
  assert.doesNotMatch(unreadable.errors, /ada-private/);

  const short = exportsIn([{ id: "s1", user_id: "ada-private" }], JOBS);
  const missing = run(["--scenes", short.scenes, "--jobs", short.jobs]);
  assert.equal(missing.code, 1);
  assert.match(missing.errors, /Scene row 1 lacks/);
  assert.doesNotMatch(missing.errors, /ada-private/);
  assert.equal(missing.out, "");
});
