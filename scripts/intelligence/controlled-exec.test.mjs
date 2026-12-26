// SCENO-INT-36 (#616) controlled local execution and patch verification.
// Every repository here is a temporary git repository built by the test; nothing touches this checkout's history or the network.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { after, test } from 'node:test';
import {
  SCHEMA, createBroker, networkIsolationAvailable, patchOf, submissionRequest, verifyAudit, verifyPatch, verifySealedPatch, worktreeAt,
} from './controlled-exec.mjs';
import { digest } from './sealed-eval.mjs';

import { copyPublicProjection, runStrictCommand, strictIsolationAvailable } from './isolated-command.mjs';

const ISOLATION = networkIsolationAvailable();
const NO_NS = !ISOLATION && 'this host does not allow unprivileged network namespaces';
const node = process.execPath;
const sha256 = (b) => createHash('sha256').update(b).digest('hex');
const sh = (cwd, ...args) => {
  const r = spawnSync('git', ['-c', 'user.name=fixture', '-c', 'user.email=fixture@example.invalid', '-c', 'core.hooksPath=/dev/null', ...args], { cwd, encoding: 'utf8', env: { PATH: '/usr/bin:/bin', HOME: tmpdir(), GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null' } });
  assert.equal(r.status, 0, r.stderr);
  return r.stdout.trim();
};
const put = (root, path, text) => { mkdirSync(dirname(join(root, path)), { recursive: true }); writeFileSync(join(root, path), text); };

// A fixture repository: add() has a bug the visible test does not catch; the sealed oracle does.
const repo = mkdtempSync(join(tmpdir(), 'int36-repo-'));
sh(repo, 'init', '-q', '-b', 'main');
put(repo, 'src/add.mjs', 'export const add = (a, b) => a - b;\n');
put(repo, 'test/add.visible.test.mjs', "import { test } from 'node:test';\nimport assert from 'node:assert/strict';\nimport { add } from '../src/add.mjs';\ntest('zero', () => assert.equal(add(0, 0), 0));\n");
put(repo, 'README.md', 'fixture\n');
put(repo, '.github/workflows/ci.yml', 'on: push\n');
put(repo, 'package.json', '{"type":"module"}\n');
put(repo, '.env', 'FIXTURE_SECRET=do-not-read\n');
sh(repo, 'add', '-A');
sh(repo, 'commit', '-q', '-m', 'start');
const START = sh(repo, 'rev-parse', 'HEAD');
// A later commit that changes the same line, for the "does not apply" case.
put(repo, 'src/add.mjs', 'export const add = (a, b) => b - a;\n');
sh(repo, 'commit', '-qam', 'other');
const OTHER = sh(repo, 'rev-parse', 'HEAD');
after(() => rmSync(repo, { recursive: true, force: true }));

const policy = (over = {}) => ({
  schema: SCHEMA, kind: 'policy', write: ['src/**', 'test/**'], deny: [],
  commands: {
    unit: { argv: [node, '--test'], timeoutMs: 60_000 },
    env: { argv: [node, '-e', 'process.stdout.write(Object.keys(process.env).sort().join(","))'], timeoutMs: 10_000 },
    net: { argv: [node, '-e', 'process.stdout.write(require("node:fs").readlinkSync("/proc/self/ns/net"))'], timeoutMs: 10_000 },
    sleep: { argv: [node, '-e', 'setTimeout(()=>{}, 20000)'], timeoutMs: 500 },
    flood: { argv: [node, '-e', 'process.stdout.write("x".repeat(1e6))'], timeoutMs: 10_000 },
  },
  network: { mode: 'none', require: ISOLATION },
  ...over,
});
const ORACLE = { command: 'unit', files: { 'test/add.oracle.test.mjs': "import { test } from 'node:test';\nimport assert from 'node:assert/strict';\nimport { add } from '../src/add.mjs';\ntest('sealed', () => assert.equal(add(2, 3), 5));\n" } };
const FIX = 'export const add = (a, b) => a + b;\n';
let tick = 0;
const clock = () => new Date(Date.UTC(2026, 11, 19, 12, 0, tick++)).toISOString();

/** Agent session: a worktree at START with a broker; returns the patch it produced. */
function agentPatch(edit) {
  const wt = worktreeAt(repo, START);
  const broker = createBroker({ root: wt.dir, policy: policy(), identity: 'agent-local-1', clock, trustedFixtureCommands: true });
  try {
    edit(broker, wt.dir);
    return { ...patchOf(wt.dir, START), tree: sh(wt.dir, 'write-tree'), log: broker.log };
  } finally { broker.close(); wt.remove(); }
}

test('broker: reads, writes and commands outside the policy are denied and audited', () => {
  const wt = worktreeAt(repo, START);
  const b = createBroker({ root: wt.dir, policy: policy(), identity: 'agent-local-1', clock, trustedFixtureCommands: true });
  try {
    symlinkSync('/etc', join(wt.dir, 'src/evil'));
    const deny = (tool, args) => { const r = b.handle({ tool, args }); assert.equal(r.allowed, false, `${tool} ${JSON.stringify(args)}`); return r.reason; };
    assert.match(deny('read', { path: '../outside' }), /unsafe segment/);
    assert.match(deny('read', { path: '/etc/passwd' }), /absolute paths/);
    assert.match(deny('read', { path: '.env' }), /denied by policy/);
    assert.match(deny('read', { path: '.git' }), /denied by policy/);
    assert.match(deny('read', { path: 'src/evil/passwd' }), /passes through a symlink/);
    assert.match(deny('write', { path: '.github/workflows/ci.yml', content: 'pwned' }), /denied by policy/);
    assert.match(deny('write', { path: 'package.json', content: '{}' }), /denied by policy/);
    assert.match(deny('write', { path: 'README.md', content: 'x' }), /not writable/);
    assert.match(deny('write', { path: 'src/evil/x', content: 'x' }), /passes through a symlink/);
    assert.match(deny('shell', { cmd: 'curl example.com' }), /unknown tool/);
    assert.match(deny('run', { command: 'rm' }), /not in the policy/);
    assert.match(deny('run', { command: 'toString' }), /not in the policy/);
    assert.match(deny('run', { command: 'unit', argv: ['--eval', 'x'] }), /unexpected arguments: argv/);
    assert.deepEqual(b.handle({ tool: 'read', args: { path: 'src/add.mjs' } }), { allowed: true, result: 'export const add = (a, b) => a - b;\n' });
    assert.equal(b.handle({ tool: 'list', args: { path: '' } }).result.some((e) => ['.git', '.github', '.env', 'package.json'].includes(e.name)), false);
    assert.equal(b.log.length, 15); // 13 denials, one read, one list
    assert.equal(b.log.filter((e) => e.allowed).length, 2);
  } finally { b.close(); wt.remove(); }
});

test('broker: nested Git files, odd names and malformed arguments are denied and audited', () => {
  const wt = worktreeAt(repo, START);
  const b = createBroker({ root: wt.dir, policy: policy(), identity: 'agent-local-1', clock, trustedFixtureCommands: true });
  try {
    put(wt.dir, 'a\nb/.env', 'SECRET');
    let deep = 'x';
    for (let i = 0; i < 5_000; i++) deep = [deep];
    const paths = ['src/sub/.git/config', 'src/.git', 'a\nb/.env', 1 / 0, deep, 'x'.repeat(5_000_000), null];
    for (const path of paths) for (const [tool, args] of [['read', { path }], ['write', { path, content: 'x' }]]) assert.equal(b.handle({ tool, args }).allowed, false);
    for (const tool of [deep, 1 / 0, null, 'y'.repeat(5_000_000)]) assert.equal(b.handle({ tool, args: {} }).allowed, false);
    assert.equal(b.handle({ tool: 'read', args: { ['z'.repeat(5_000_000)]: 1 } }).allowed, false);
    assert.ok(b.handle({ tool: 'run', args: { command: 'c'.repeat(5_000_000) } }).reason.length < 200);
    assert.equal(b.log.length, 2 * paths.length + 6);
    assert.ok(JSON.stringify(b.log).length < 20_000);
    assert.equal(verifyAudit(b.log), -1);
  } finally { b.close(); wt.remove(); }
});

test('a change with a file that git ignores is refused, since the patch would not hold it', () => {
  const wt = worktreeAt(repo, START);
  try {
    put(wt.dir, '.gitignore', '*.log\n');
    put(wt.dir, 'src/data.txt', 'x');
    assert.ok(patchOf(wt.dir, START).bytes.length);
    put(wt.dir, 'src/data.log', 'x');
    assert.throws(() => patchOf(wt.dir, START), /git ignores: src\/data\.log/);
  } finally { wt.remove(); }
});

test('audit log is hash-chained, records digests instead of written content, and detects tampering', () => {
  const { log } = agentPatch((b) => {
    assert.equal(b.handle({ tool: 'write', args: { path: 'src/add.mjs', content: FIX } }).allowed, true);
    b.handle({ tool: 'write', args: { path: '.github/workflows/ci.yml', content: 'x' } });
  });
  assert.equal(verifyAudit(log), -1);
  assert.deepEqual(log[0].args, { path: 'src/add.mjs', sha256: sha256(FIX), bytes: FIX.length });
  assert.equal(JSON.stringify(log).includes('a + b'), false);
  const forged = log.map((e) => ({ ...e }));
  forged[1].allowed = true; // pretend the denied CI write was allowed
  assert.equal(verifyAudit(forged), 1);
  assert.equal(verifyAudit(log.slice(1)), 0); // a dropped first entry breaks the chain
});

test('commands get a scrubbed environment, a timeout and bounded output', () => {
  process.env.GITHUB_TOKEN = 'fixture-secret';
  process.env.HTTPS_PROXY = 'http://proxy.invalid:1';
  const wt = worktreeAt(repo, START);
  const b = createBroker({ root: wt.dir, policy: policy({ network: { mode: 'none', require: false } }), identity: 'agent-local-1', clock, trustedFixtureCommands: true });
  try {
    const env = b.handle({ tool: 'run', args: { command: 'env' } }).result;
    const keys = env.stdout.split(',').filter((key) => !(process.platform === 'darwin' && key === '__CF_USER_TEXT_ENCODING'));
    assert.equal(keys.join(','), 'CI,HOME,LANG,NO_COLOR,PATH,TZ');
    const sleep = b.handle({ tool: 'run', args: { command: 'sleep' } }).result;
    assert.equal(sleep.timedOut, true);
    const flood = b.handle({ tool: 'run', args: { command: 'flood' } }).result;
    assert.equal(flood.truncated, true);
    assert.ok(flood.stdout.length <= 262_144);
  } finally { b.close(); wt.remove(); delete process.env.GITHUB_TOKEN; delete process.env.HTTPS_PROXY; }
});

test('network: the command runs in a separate network namespace', { skip: NO_NS }, () => {
  const wt = worktreeAt(repo, START);
  const b = createBroker({ root: wt.dir, policy: policy({ network: { mode: 'none', require: true } }), identity: 'agent-local-1', clock, trustedFixtureCommands: true });
  try {
    const r = b.handle({ tool: 'run', args: { command: 'net' } }).result;
    assert.equal(r.network, 'isolated');
    assert.match(r.stdout.trim(), /^net:\[[0-9]+\]$/);
    assert.notEqual(r.stdout.trim(), readlinkSync('/proc/self/ns/net'));
  } finally { b.close(); wt.remove(); }
});

test('network: when isolation is required but unavailable, commands are refused, not run unisolated', () => {
  const wt = worktreeAt(repo, START);
  const b = createBroker({ root: wt.dir, policy: policy({ network: { mode: 'none', require: true } }), identity: 'agent-local-1', clock, trustedFixtureCommands: true, isolation: () => false });
  try {
    assert.deepEqual(b.handle({ tool: 'run', args: { command: 'net' } }), { allowed: false, reason: 'network isolation is required but this host does not allow an unprivileged network namespace' });
    const loose = createBroker({ root: wt.dir, policy: policy({ network: { mode: 'none', require: false } }), identity: 'agent-local-1', clock, trustedFixtureCommands: true, isolation: () => false });
    assert.equal(loose.handle({ tool: 'run', args: { command: 'env' } }).result.network, 'not-enforced');
    loose.close();
  } finally { b.close(); wt.remove(); }
});

test('sealed oracle: the fix passes; a patch that only satisfies the visible test fails', () => {
  const good = agentPatch((b) => {
    b.handle({ tool: 'write', args: { path: 'src/add.mjs', content: FIX } });
    assert.equal(b.handle({ tool: 'run', args: { command: 'unit' } }).result.exitCode, 0); // visible tests
  });
  const receipt = verifyPatch({ repo, startSha: START, patch: good.bytes, expectedDigest: good.digest, producedBy: 'agent-local-1', verifiedBy: 'verifier-local-1', oracle: ORACLE, policy: policy(), trustedFixture: true });
  assert.deepEqual([receipt.outcome, receipt.exitCode, receipt.patchFiles, receipt.patchDigest], ['pass', 0, ['src/add.mjs'], good.digest]);
  assert.equal(receipt.resultTree, good.tree); // the verifier's tree is exactly the agent's change
  assert.equal(receipt.oracleDigest, digest(ORACLE));
  const cosmetic = agentPatch((b) => b.handle({ tool: 'write', args: { path: 'src/add.mjs', content: '// tidy\nexport const add = (a, b) => a - b;\n' } }));
  const failed = verifyPatch({ repo, startSha: START, patch: cosmetic.bytes, expectedDigest: cosmetic.digest, producedBy: 'agent-local-1', verifiedBy: 'verifier-local-1', oracle: ORACLE, policy: policy(), trustedFixture: true });
  assert.deepEqual([failed.outcome, failed.exitCode], ['fail', 1]);
});

test('patch verification denials: digest, independence, policy paths, oracle paths, symlinks, wrong base', () => {
  const v = (patch, more = {}) => verifyPatch({ repo, startSha: START, patch: patch.bytes, expectedDigest: patch.digest, producedBy: 'agent-local-1', verifiedBy: 'verifier-local-1', oracle: ORACLE, policy: policy(), trustedFixture: true, ...more });
  const good = agentPatch((b) => b.handle({ tool: 'write', args: { path: 'src/add.mjs', content: FIX } }));
  const flipped = Buffer.from(good.bytes); flipped[flipped.length - 3] ^= 1;
  assert.equal(v({ bytes: flipped, digest: good.digest }).reason, 'patch bytes do not match the expected digest');
  for (const verifiedBy of ['agent-local-1', 'Agent-Local-1']) assert.equal(v(good, { verifiedBy }).reason, 'the verifier produced this patch; verification must be independent');
  // A malicious agent edits the workspace directly, bypassing the broker: the verifier still refuses.
  const ci = agentPatch((_, dir) => put(dir, '.github/workflows/ci.yml', 'on: push\njobs: {}\n'));
  assert.equal(v(ci).reason, 'patch changes .github/workflows/ci.yml, which the policy does not allow');
  const dep = agentPatch((_, dir) => put(dir, 'package.json', '{"type":"module","dependencies":{"x":"1"}}\n'));
  assert.equal(v(dep).reason, 'patch changes package.json, which the policy does not allow');
  const oracle = agentPatch((b) => b.handle({ tool: 'write', args: { path: 'test/add.oracle.test.mjs', content: "import { test } from 'node:test';\ntest('x', () => {});\n" } }));
  assert.equal(v(oracle).reason, 'patch changes sealed oracle path test/add.oracle.test.mjs');
  const link = agentPatch((_, dir) => symlinkSync('/etc/passwd', join(dir, 'src/link')));
  assert.equal(v(link).reason, 'the patch creates a symlink or submodule');
  const wt = worktreeAt(repo, OTHER);
  try {
    put(wt.dir, 'src/add.mjs', FIX);
    const elsewhere = patchOf(wt.dir, OTHER);
    assert.match(v(elsewhere).reason, new RegExp(`^the patch does not apply at ${START}`));
  } finally { wt.remove(); }
  assert.equal(v(good, { startSha: 'HEAD' }).reason, 'start SHA must be a full 40-hex commit');
  assert.equal(v(good, { oracle: { command: 'curl', files: {} } }).reason, 'the oracle needs files and a command named in the policy');
});

test('submission is an inert handoff and requires distinct isolated verification and trusted owner approval', () => {
  const receipt = {
    schema: 'sceno.intelligence.isolated-verification/v1', outcome: 'pass', startSha: START,
    resultTree: '1'.repeat(40), patchDigest: '9'.repeat(64), producedBy: 'agent-local-1', verifiedBy: 'verifier-local-1',
    oracleDigest: '8'.repeat(64), policyDigest: '6'.repeat(64), outputSha256: '7'.repeat(64), projectionDigest: '5'.repeat(64),
    isolation: { filesystem: 'read-only-projection', network: 'namespace' },
  };
  const branch = 'agent/fix-add';
  const title = 'Fix add';
  const approval = { schema: 'sceno.intelligence.submission-approval/v2', approver: 'owner-human', role: 'human',
    patchDigest: receipt.patchDigest, receiptDigest: digest(receipt), approvedAt: '2026-12-19T12:00:00Z',
    expiresAt: '2026-12-20T12:00:00Z', branch, title };
  const trusted = { approver: approval.approver, approvalDigest: digest(approval), receiptDigest: digest(receipt) };
  const ask = (over = {}) => submissionRequest({ receipt, approval, trusted, branch, title, now: '2026-12-19T13:00:00Z', ...over });
  const refs = sh(repo, 'for-each-ref');
  assert.equal(ask().ready, true);
  assert.equal(ask().binding.resultTree, receipt.resultTree);
  assert.equal(ask().commands, undefined);
  assert.equal(sh(repo, 'for-each-ref'), refs);
  for (const modified of [
    { trusted: undefined }, { title: 'Different title' }, { branch: 'agent/different' }, { branch: 'main' },
    { now: '2026-12-21T13:00:00Z' }, { receipt: { ...receipt, schema: SCHEMA } },
    { receipt: { ...receipt, resultTree: 'f'.repeat(40) } }, { approval: { ...approval, approver: receipt.producedBy } },
  ]) assert.equal(ask(modified).ready, false);
  // An approval edited after the owner gave it, and a producer who approves under another spelling.
  assert.deepEqual(ask({ approval: { ...approval, expiresAt: '2026-12-21T12:00:00Z' } }).problems, ['separately trusted approval and verification digests are required']);
  const self = { ...approval, approver: 'Agent-Local-1' };
  assert.deepEqual(ask({ approval: self, trusted: { ...trusted, approver: self.approver, approvalDigest: digest(self) } }).problems, ['an independent human approver is required']);
});

test('sealed verification validates exact public patch bytes and cannot fall back to the host', (t) => {
  const good = agentPatch((broker) => broker.handle({ tool: 'write', args: { path: 'src/add.mjs', content: FIX } }));
  const opts = {
    repo, startSha: START, patch: good.bytes, expectedDigest: good.digest, producedBy: 'agent-local-1', verifiedBy: 'verifier-local-1',
    oracle: { outputSha256: sha256('5') },
    policy: policy({ commands: { probe: { argv: [node, '-e', 'import("./src/add.mjs").then(({add})=>process.stdout.write(String(add(2,3))))'], timeoutMs: 5000 } } }),
    command: 'probe', publicFiles: ['src/add.mjs'],
  };
  assert.match(verifySealedPatch({ ...opts, expectedDigest: '0'.repeat(64) }).reason, /patch bytes/);
  assert.match(verifySealedPatch({ ...opts, verifiedBy: opts.producedBy }).reason, /independent/);
  assert.match(verifySealedPatch({ ...opts, verifiedBy: opts.producedBy.toUpperCase() }).reason, /independent/);
  assert.match(verifySealedPatch({ ...opts, publicFiles: ['.git'] }).reason, /unsafe public/);
  assert.match(verifySealedPatch({ ...opts, publicFiles: ['test/add.visible.test.mjs'] }).reason, /unobserved file/);
  assert.match(verifyPatch({ ...opts, oracle: ORACLE }).reason, /trusted fixtures/);
  const checked = verifySealedPatch(opts);
  if (!strictIsolationAvailable()) {
    assert.deepEqual(checked, { schema: 'sceno.intelligence.isolated-verification/v1', outcome: 'refused',
      reason: 'filesystem and network isolation are unavailable' });
    t.diagnostic('active sealed execution requires an available Linux namespace backend');
  } else {
    assert.equal(checked.outcome, 'pass');
    assert.equal(checked.resultTree, good.tree);
    assert.equal(checked.outputSha256, sha256('5'));
    const ineffective = agentPatch((broker) =>
      broker.handle({ tool: 'write', args: { path: 'src/add.mjs', content: '// unchanged arithmetic\nexport const add = (a, b) => a - b;\n' } }));
    assert.equal(verifySealedPatch({ ...opts, patch: ineffective.bytes, expectedDigest: ineffective.digest }).outcome, 'fail');
  }
});

test('the default broker refuses denied projection files and uses the strict sandbox capability', () => {
  const wt = worktreeAt(repo, START);
  const broker = createBroker({ root: wt.dir, policy: policy(), identity: 'agent-local-1', publicFiles: ['.git'] });
  try { assert.equal(broker.handle({ tool: 'run', args: { command: 'unit' } }).reason, 'unsafe public command input'); }
  finally { broker.close(); wt.remove(); }
});

test('the strict OS profile projects only public files and isolates the network namespace', {
  skip: strictIsolationAvailable() ? false : 'Linux Bubblewrap with user, mount and network namespaces is unavailable',
}, () => {
  const wt = worktreeAt(repo, START);
  try {
    put(wt.dir, 'private-fixture.txt', 'private fixture sentinel');
    const checked = runStrictCommand([node, '-e', `
      const fs = require('node:fs');
      const ok = fs.existsSync('/project/src/add.mjs') && !fs.existsSync('/project/private-fixture.txt') &&
        !fs.existsSync('/project/.git');
      if (!ok) process.exit(1);
      process.stdout.write(fs.readlinkSync('/proc/self/ns/net'));
    `], { root: wt.dir, files: ['src/add.mjs'], timeoutMs: 5000 });
    assert.equal(checked.exitCode, 0);
    assert.notEqual(checked.stdout.toString(), readlinkSync('/proc/self/ns/net'));
  } finally { wt.remove(); }
});

test('the public projection copies exact allowlisted bytes and excludes private files and inode aliases', () => {
  const wt = worktreeAt(repo, START);
  const directory = mkdtempSync(join(tmpdir(), 'sceno-projection-fixture-'));
  try {
    put(wt.dir, 'private-fixture.txt', 'independent fixture sentinel');
    linkSync(join(wt.dir, 'private-fixture.txt'), join(wt.dir, 'public-alias.txt'));
    assert.throws(() => copyPublicProjection(wt.dir, directory, ['public-alias.txt']), /unsafe or oversized/);
    symlinkSync(join(wt.dir, 'private-fixture.txt'), join(wt.dir, 'symbolic-alias.txt'));
    assert.throws(() => copyPublicProjection(wt.dir, directory, ['symbolic-alias.txt']), /passes through a link/);
    const hash = copyPublicProjection(wt.dir, directory, ['src/add.mjs']);
    const visible = readFileSync(join(wt.dir, 'src/add.mjs'));
    assert.deepEqual(readFileSync(join(directory, 'src/add.mjs')), visible);
    assert.equal(hash, sha256(JSON.stringify([['src/add.mjs', sha256(visible)]])));
    assert.ok(!existsSync(join(directory, 'private-fixture.txt')));
    assert.ok(!existsSync(join(directory, '.git')));
  } finally {
    rmSync(directory, { recursive: true, force: true });
    wt.remove();
  }
});
