import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, access } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { startLocalWorker } from "./local-worker";
import { parseRestoreArgs } from "./restore-local";

test("remote, target-changing and malformed arguments fail before any drill or record", async () => {
  const dir = await mkdtemp(join(tmpdir(), "drill-cli-"));
  try {
    for (const args of [["--remote"], ["--env", "production"], ["--record"], ["--persist-to", dir], ["--skip-r2", "--skip-r2"]]) {
      assert.throws(() => parseRestoreArgs(args), /local-only/);
    }
    const record = join(dir, "must-not-exist.json");
    await assert.rejects(promisify(execFile)(process.execPath, ["--import", "tsx", "scripts/drills/restore-local.ts", "--remote", "--record", record]), (error: any) => {
      assert.equal(error.code, 2);
      assert.match(error.stderr, /local-only/);
      assert.doesNotMatch(error.stdout, /Prepare source|RESTORE DRILL/);
      return true;
    });
    await assert.rejects(access(record));
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test("help performs no restore and legitimate local options remain supported", async () => {
  assert.deepEqual(parseRestoreArgs(["--record", "result.json", "--skip-r2"]), { recordPath: "result.json", skipR2: true, help: false, withFaults: false, interruptAfterD1: false, keepBackup: null });
  assert.equal(parseRestoreArgs(["--keep-backup", "dry-run"]).keepBackup, "dry-run");
  assert.throws(() => parseRestoreArgs(["--keep-backup"]), /Unsupported or incomplete/);
  assert.throws(() => parseRestoreArgs(["--keep-backup", "--remote"]), /Unsupported or incomplete/);
  const result = await promisify(execFile)(process.execPath, ["--import", "tsx", "scripts/drills/restore-local.ts", "--help"]);
  assert.match(result.stdout, /Local-only disposable restore drill/);
  assert.doesNotMatch(result.stdout, /Prepare source|RESTORE DRILL/);
});

test("independent children announce distinct OS-assigned ports and serve their own fixture", async () => {
  const servers = [] as Awaited<ReturnType<typeof startLocalWorker>>[];
  try {
    for (const value of ["source", "restored"]) {
      const code = `const s=require('node:http').createServer((q,r)=>r.end(${JSON.stringify(value)}));s.listen(0,'127.0.0.1',()=>{process.stdout.write('Ready on http://127.0.0.1:');setTimeout(()=>console.log(s.address().port),5)});`;
      servers.push(await startLocalWorker({ command: process.execPath, args: ["-e", code] }));
    }
    assert.notEqual(servers[0].origin, servers[1].origin);
    assert.equal(await (await fetch(servers[0].origin)).text(), "source");
    assert.equal(await (await fetch(servers[1].origin)).text(), "restored");
  } finally { await Promise.all(servers.map(s => s.stop())); }
});

test("a child exiting before readiness cannot authorize fixture writes", async () => {
  await assert.rejects(startLocalWorker({ command: process.execPath, args: ["-e", "process.exit(1)"] }), /exited before readiness/);
});

test("failure to spawn settles without waiting forever for a nonexistent child's exit", async () => {
  await assert.rejects(startLocalWorker({ command: "/does-not-exist/scenographist-drill", args: [] }), /could not start/);
});

test("a non-loopback announcement cannot authorize a target; timeouts stop the child", async () => {
  await assert.rejects(startLocalWorker({ command: process.execPath, args: ["-e", "console.log('Ready on http://example.test:8791');setInterval(()=>{},1000)"], timeoutMs: 300 }), /readiness timed out/);
});
