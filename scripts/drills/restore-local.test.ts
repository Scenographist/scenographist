import test from "node:test";
import assert from "node:assert/strict";
import { classifyRestore, parseRestoreArgs, r2KeyAbsent, referencedKeys } from "./restore-local";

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
