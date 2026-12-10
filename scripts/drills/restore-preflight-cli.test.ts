import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { BACKUP_CONTRACT } from "./restore-preflight";
import { endpointFromIntent, runPreflightCli } from "./restore-preflight-cli";

const intent = (p: string) => ({
  target: "preview", accountId: "acct", workerName: `${p}-worker`, databaseId: `${p}-d1`, bucketName: `${p}-r2`,
  queueName: `${p}-queue`, deadLetterQueue: `${p}-dlq`, publicOrigin: "https://x.test", newWorker: false,
});
const dump = "-- synthetic export\n";
const files = (over: Record<string, unknown> = {}): Record<string, string> => {
  const base: Record<string, unknown> = {
    "s.json": intent("src"),
    "t.json": intent("dst"),
    "m.json": {
      contract: BACKUP_CONTRACT, source: { environment: "staging-source", databaseId: "src-d1", bucketName: "src-r2" },
      exportSha256: createHash("sha256").update(dump).digest("hex"), createdAt: "2026-12-10T00:00:00Z",
      complete: true, objectCount: 1, objects: [{ key: "k", bytes: 1, sha256: "aa" }],
    },
    "state.json": { d1Tables: 0, r2Objects: 0 },
    ...over,
  };
  return { ...Object.fromEntries(Object.entries(base).map(([k, v]) => [k, JSON.stringify(v)])), "d1.sql": dump };
};
const args = ["--source-intent", "s.json", "--source-environment", "staging-source", "--target-intent", "t.json",
  "--target-environment", "staging-restore", "--manifest", "m.json", "--export", "d1.sql", "--target-state", "state.json"];
const run = (fs: Record<string, string>, extra: string[] = []) =>
  runPreflightCli([...args, ...extra], (f) => { if (!(f in fs)) throw new Error(`no ${f}`); return Buffer.from(fs[f]); }, (f) => f in fs);
const codes = (r: ReturnType<typeof run>) => r.findings.filter((f) => f.level === "error").map((f) => f.code).sort();

test("reviewed intents, a matching export and an empty target pass", () => {
  assert.deepEqual(run(files()), { ok: true, findings: [] });
});

test("the same intent for both sides, a changed export and a non-empty target are refused", () => {
  const fs = files({ "t.json": intent("src"), "state.json": { d1Tables: 3, r2Objects: 0 } });
  fs["d1.sql"] = "-- another export\n";
  assert.deepEqual(codes(run(fs)), ["export_mismatch", "shared_binding", "shared_binding", "shared_binding", "shared_binding", "shared_binding", "target_not_empty"]);
});

test("a started journal is an interrupted run; a missing journal file is no earlier run", () => {
  const fs = files();
  fs["j.json"] = JSON.stringify({ runId: "r1", phase: "started", startedAt: "2026-12-10T00:00:00Z", exportSha256: "x" });
  assert.deepEqual(codes(run(fs, ["--journal", "j.json"])), ["interrupted_run"]);
  assert.equal(run(files(), ["--journal", "absent.json"]).ok, true);
});

test("a stale or mismatched manifest/export pair is refused", () => {
  const stale = files();
  stale["d1.sql"] = "-- a later export\n"; // the manifest was taken with an earlier export
  assert.deepEqual(codes(run(stale)), ["export_mismatch"]);
  const other = files({ "m.json": { ...JSON.parse(files()["m.json"]), source: { environment: "staging-source", databaseId: "other-d1", bucketName: "src-r2" } } });
  assert.deepEqual(codes(run(other)), ["manifest_source_mismatch"]);
  const partial = files({ "m.json": { ...JSON.parse(files()["m.json"]), complete: false } });
  assert.deepEqual(codes(run(partial)), ["backup_incomplete"]);
});

test("an unknown target state is refused, never read as empty", () => {
  const phase = files();
  phase["j.json"] = JSON.stringify({ runId: "r1", phase: "copying", startedAt: "2026-12-10T00:00:00Z", exportSha256: "x" });
  assert.deepEqual(codes(run(phase, ["--journal", "j.json"])), ["unknown_target_state"]);
  const unreadable = files();
  unreadable["j.json"] = "{ truncated";
  assert.deepEqual(codes(run(unreadable, ["--journal", "j.json"])), ["unknown_target_state"]);
  assert.deepEqual(codes(run(files({ "state.json": { d1Tables: -1, r2Objects: 0 } }))), ["unknown_target_state"]);
  assert.deepEqual(codes(run(files({ "state.json": { r2Objects: 0 } }))), ["unknown_target_state"]);
  const absent = files();
  delete absent["state.json"];
  assert.deepEqual(codes(run(absent)), ["unknown_target_state"]);
});

test("findings name the cause, not the resource ids", () => {
  const fs = files({ "t.json": intent("src"), "state.json": { d1Tables: 2, r2Objects: 1 } });
  const text = JSON.stringify(run(fs));
  for (const id of ["src-worker", "src-d1", "src-r2", "src-queue", "src-dlq", "acct"]) assert.equal(text.includes(id), false, id);
});

test("placeholder intents, missing labels and unknown flags are usage errors", () => {
  assert.throws(() => endpointFromIntent({ ...intent("a"), databaseId: "REPLACE_WITH_D1_UUID" }, "x"), /databaseId/);
  assert.throws(() => endpointFromIntent(intent("a"), ""), /environment/);
  assert.throws(() => runPreflightCli(["--remote"]), /Unknown option/);
});

test("an unreadable input is a usage error that names its flag and file", () => {
  const notJson = files();
  notJson["s.json"] = "{not json";
  assert.throws(() => run(notJson), /^Error: --source-intent: s\.json is not JSON\.$/);
  const missing = files();
  delete missing["t.json"];
  assert.throws(() => run(missing), /^Error: --target-intent: cannot read t\.json \(missing or not readable\)\.$/);
  const noExport = files();
  delete noExport["d1.sql"];
  assert.throws(() => run(noExport), /^Error: --export: cannot read d1\.sql/);
  const badManifest = files();
  badManifest["m.json"] = "";
  assert.throws(() => run(badManifest), /^Error: --manifest: m\.json is not JSON\.$/);
  // A placeholder in an intent names the side as well as the field.
  assert.throws(() => run(files({ "t.json": { ...intent("dst"), databaseId: "REPLACE_WITH_D1_UUID" } })), /^Error: --target-intent: The intent's databaseId is missing or a placeholder\.$/);
  // An unreadable target state is still an observation problem, refused rather than a usage error.
  const badState = files();
  badState["state.json"] = "{";
  assert.deepEqual(codes(run(badState)), ["unknown_target_state"]);
});

test("each required flag has its own missing-argument message", () => {
  const required = ["source-intent", "source-environment", "target-intent", "target-environment", "manifest", "export", "target-state"];
  const messages = required.map((flag) => {
    const i = args.indexOf(`--${flag}`);
    const without = [...args.slice(0, i), ...args.slice(i + 2)];
    try {
      runPreflightCli(without, () => Buffer.from(""), () => false);
    } catch (error) {
      return (error as Error).message;
    }
    return "no error";
  });
  assert.deepEqual(messages, required.map((flag) => `--${flag} is required.`));
});

test("JSON that is not shaped like a manifest is a usage error naming --manifest, not a crash", () => {
  for (const shape of ["[]", "{}", "null", '"x"', '{"source":{},"objects":[null]}']) {
    const fs = files();
    fs["m.json"] = shape;
    assert.throws(() => run(fs), /^Error: --manifest: m\.json is not a backup manifest/, shape);
  }
});

test("a journal that exists but cannot be read is refused as unknown_target_state", () => {
  const fs = files();
  const result = runPreflightCli([...args, "--journal", "j.json"], (f) => {
    if (f === "j.json") throw new Error("EISDIR: illegal operation on a directory, read");
    if (!(f in fs)) throw new Error(`no ${f}`);
    return Buffer.from(fs[f]);
  }, (f) => f === "j.json" || f in fs);
  assert.equal(result.ok, false);
  assert.deepEqual(codes(result), ["unknown_target_state"]);
  assert.match(result.findings[0].message, /restore journal is unreadable/);
});
