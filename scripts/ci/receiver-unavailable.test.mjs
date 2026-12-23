// #475: a receiving application that cannot run is reported as not run (exit 2),
// apart from one that ran and failed. Offline: git, python and npx are stubs.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

const pass = 'exit 0';
const wrongCommit = 'case "$*" in *rev-parse*) echo 0000000000000000000000000000000000000000;; esac; exit 0';

function run(script, stubs, args = []) {
  const dir = mkdtempSync(join(tmpdir(), 'receiver-'));
  try {
    for (const [name, body] of Object.entries({ git: pass, python: pass, npx: 'exit 9', ...stubs })) {
      writeFileSync(join(dir, name), `#!/bin/sh\n${body}\n`);
      chmodSync(join(dir, name), 0o755);
    }
    return spawnSync('bash', [`scripts/receiving/${script}`, join(dir, 'out'), ...args],
      { encoding: 'utf8', env: { ...process.env, GODOT: join(dir, 'no-godot'), PATH: `${dir}:${process.env.PATH}` } });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

for (const script of ['run_gdtf_modes.sh', 'run_blenderdmx.sh']) {
  test(`${script}: an application that cannot be fetched is not run`, () => {
    const result = run(script, { git: 'exit 128' });
    assert.equal(result.status, 2, result.stderr);
    assert.match(result.stderr, /not run \(could not fetch v2\.3\.2\)\. This is not a pass\./);
  });

  test(`${script}: a missing Blender module is not run`, () => {
    const result = run(script, { python: 'exit 1' });
    assert.equal(result.status, 2, result.stderr);
    assert.match(result.stderr, /not run \(python cannot import bpy\)\. This is not a pass\./);
  });

  test(`${script}: the wrong application commit is a failure, not unavailable`, () => {
    const result = run(script, { git: wrongCommit });
    assert.equal(result.status, 1, result.stderr);
    assert.match(result.stderr, /expected 0928495a/);
  });
}

test('run_godot.sh: a missing binary is not run', () => {
  const result = run('run_godot.sh', {});
  assert.equal(result.status, 2, result.stderr);
  assert.match(result.stderr, /not run .*This is not a pass\./);
});

test('both scheduled jobs report unavailable, failed and passed apart, and keep the exit code', () => {
  const workflow = readFileSync('.github/workflows/receiver-compatibility.yml', 'utf8');
  for (const name of ['Godot', 'BlenderDMX']) {
    for (const line of ['receiver unavailable: the pinned application could not run', 'receiver ran and failed the readback', 'receiver passed at']) {
      assert.ok(workflow.includes(`${name} ${line}`), `${name}: ${line}`);
    }
  }
  assert.equal(workflow.match(/exit "\$result"/g).length, 2);
});
