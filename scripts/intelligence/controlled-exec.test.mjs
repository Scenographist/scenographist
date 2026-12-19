// SCENO-INT-36 (#616) controlled local execution and patch verification.
// Every repository here is a temporary git repository built by the test; nothing touches this checkout's history or the network.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { after, test } from 'node:test';
import {
  SCHEMA, createBroker, networkIsolationAvailable, patchOf, submissionRequest, verifyAudit, verifyPatch, worktreeAt,
} from './controlled-exec.mjs';
import { digest } from './sealed-eval.mjs';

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
    net: { argv: [node, '-e', 'require("net").connect(443,"1.1.1.1").on("connect",()=>{console.log("CONNECTED");process.exit(0)}).on("error",e=>{console.log("blocked:"+e.code);process.exit(0)})'], timeoutMs: 10_000 },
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
  const broker = createBroker({ root: wt.dir, policy: policy(), identity: 'agent-local-1', clock });
  try {
    edit(broker, wt.dir);
    return { ...patchOf(wt.dir, START), tree: sh(wt.dir, 'write-tree'), log: broker.log };
  } finally { broker.close(); wt.remove(); }
}

test('broker: reads, writes and commands outside the policy are denied and audited', () => {
  const wt = worktreeAt(repo, START);
  const b = createBroker({ root: wt.dir, policy: policy(), identity: 'agent-local-1', clock });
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
  const b = createBroker({ root: wt.dir, policy: policy({ network: { mode: 'none', require: false } }), identity: 'agent-local-1', clock });
  try {
    const env = b.handle({ tool: 'run', args: { command: 'env' } }).result;
    assert.equal(env.stdout, 'CI,HOME,LANG,NO_COLOR,PATH,TZ');
    const sleep = b.handle({ tool: 'run', args: { command: 'sleep' } }).result;
    assert.equal(sleep.timedOut, true);
    const flood = b.handle({ tool: 'run', args: { command: 'flood' } }).result;
    assert.equal(flood.truncated, true);
    assert.ok(flood.stdout.length <= 262_144);
  } finally { b.close(); wt.remove(); delete process.env.GITHUB_TOKEN; delete process.env.HTTPS_PROXY; }
});

test('network: a command in the sandbox cannot connect out', { skip: NO_NS }, () => {
  const wt = worktreeAt(repo, START);
  const b = createBroker({ root: wt.dir, policy: policy({ network: { mode: 'none', require: true } }), identity: 'agent-local-1', clock });
  try {
    const r = b.handle({ tool: 'run', args: { command: 'net' } }).result;
    assert.equal(r.network, 'isolated');
    assert.match(r.stdout.trim(), /^blocked:(ENETUNREACH|EACCES|EAI_AGAIN)$/);
  } finally { b.close(); wt.remove(); }
});

test('network: when isolation is required but unavailable, commands are refused, not run unisolated', () => {
  const wt = worktreeAt(repo, START);
  const b = createBroker({ root: wt.dir, policy: policy({ network: { mode: 'none', require: true } }), identity: 'agent-local-1', clock, isolation: () => false });
  try {
    assert.deepEqual(b.handle({ tool: 'run', args: { command: 'net' } }), { allowed: false, reason: 'network isolation is required but this host does not allow an unprivileged network namespace' });
    const loose = createBroker({ root: wt.dir, policy: policy({ network: { mode: 'none', require: false } }), identity: 'agent-local-1', clock, isolation: () => false });
    assert.equal(loose.handle({ tool: 'run', args: { command: 'env' } }).result.network, 'not-enforced');
    loose.close();
  } finally { b.close(); wt.remove(); }
});

test('sealed oracle: the fix passes; a patch that only satisfies the visible test fails', () => {
  const good = agentPatch((b) => {
    b.handle({ tool: 'write', args: { path: 'src/add.mjs', content: FIX } });
    assert.equal(b.handle({ tool: 'run', args: { command: 'unit' } }).result.exitCode, 0); // visible tests
  });
  const receipt = verifyPatch({ repo, startSha: START, patch: good.bytes, expectedDigest: good.digest, producedBy: 'agent-local-1', verifiedBy: 'verifier-local-1', oracle: ORACLE, policy: policy() });
  assert.deepEqual([receipt.outcome, receipt.exitCode, receipt.patchFiles, receipt.patchDigest], ['pass', 0, ['src/add.mjs'], good.digest]);
  assert.equal(receipt.resultTree, good.tree); // the verifier's tree is exactly the agent's change
  assert.equal(receipt.oracleDigest, digest(ORACLE));
  const cosmetic = agentPatch((b) => b.handle({ tool: 'write', args: { path: 'src/add.mjs', content: '// tidy\nexport const add = (a, b) => a - b;\n' } }));
  const failed = verifyPatch({ repo, startSha: START, patch: cosmetic.bytes, expectedDigest: cosmetic.digest, producedBy: 'agent-local-1', verifiedBy: 'verifier-local-1', oracle: ORACLE, policy: policy() });
  assert.deepEqual([failed.outcome, failed.exitCode], ['fail', 1]);
});

test('patch verification denials: digest, independence, policy paths, oracle paths, symlinks, wrong base', () => {
  const v = (patch, more = {}) => verifyPatch({ repo, startSha: START, patch: patch.bytes, expectedDigest: patch.digest, producedBy: 'agent-local-1', verifiedBy: 'verifier-local-1', oracle: ORACLE, policy: policy(), ...more });
  const good = agentPatch((b) => b.handle({ tool: 'write', args: { path: 'src/add.mjs', content: FIX } }));
  const flipped = Buffer.from(good.bytes); flipped[flipped.length - 3] ^= 1;
  assert.equal(v({ bytes: flipped, digest: good.digest }).reason, 'patch bytes do not match the expected digest');
  assert.equal(v(good, { verifiedBy: 'agent-local-1' }).reason, 'the verifier produced this patch; verification must be independent');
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

test('submission: only a passing receipt with an unexpired human approval of the exact digests is ready', () => {
  const good = agentPatch((b) => b.handle({ tool: 'write', args: { path: 'src/add.mjs', content: FIX } }));
  const receipt = verifyPatch({ repo, startSha: START, patch: good.bytes, expectedDigest: good.digest, producedBy: 'agent-local-1', verifiedBy: 'verifier-local-1', oracle: ORACLE, policy: policy() });
  const approval = { schema: SCHEMA, kind: 'approval', approver: 'owner-human', role: 'human', patchDigest: good.digest, receiptDigest: digest(receipt), approvedAt: '2026-12-19T12:00:00Z', expiresAt: '2026-12-20T12:00:00Z' };
  const ask = (over = {}) => submissionRequest({ receipt, approval, branch: 'agent/fix-add', title: 'Fix add', now: '2026-12-19T13:00:00Z', ...over });
  const refs = sh(repo, 'for-each-ref');
  const ok = ask();
  assert.equal(ok.ready, true);
  assert.deepEqual(ok.binding, { patchDigest: good.digest, receiptDigest: digest(receipt), approver: 'owner-human', expiresAt: '2026-12-20T12:00:00Z' });
  assert.match(ok.commands[0], new RegExp(`# must print ${good.digest}$`));
  assert.match(ok.commands[3], new RegExp(`# must print ${receipt.resultTree}$`));
  assert.equal(sh(repo, 'for-each-ref'), refs); // nothing was pushed, committed or branched
  const why = (over) => ask(over).problems;
  assert.ok(why({ approval: { ...approval, approver: 'agent-local-1' } }).includes('the approver must be a person other than the producer and the verifier'));
  assert.ok(why({ approval: { ...approval, approver: 'verifier-local-1' } }).includes('the approver must be a person other than the producer and the verifier'));
  assert.ok(why({ approval: { ...approval, role: 'agent' } }).includes('approval must come from a human'));
  assert.ok(why({ approval: { ...approval, patchDigest: 'a'.repeat(64) } }).includes('the approval names a different patch'));
  assert.ok(why({ receipt: { ...receipt, resultTree: '0'.repeat(40) } }).includes('the approval names a different verification receipt'));
  assert.ok(why({ now: '2026-12-21T00:00:00Z' }).includes('the approval is not valid at this time'));
  assert.ok(why({ now: '2026-12-19T11:00:00Z' }).includes('the approval is not valid at this time'));
  assert.ok(why({ approval: { ...approval, expiresAt: '2027-01-19T12:00:00Z' } }).includes('an approval may last at most 7 days'));
  assert.ok(why({ branch: 'main' }).includes('branch must be agent/<name>, never main or an existing human branch'));
  assert.ok(why({ title: 'x`rm -rf /`' }).includes('title'));
  assert.ok(why({ receipt: { ...receipt, outcome: 'fail' } }).includes('only a passing verification can be submitted'));
  assert.ok(why({ approval: { ...approval, extra: 1 } }).includes('approval: fields are not exactly the approval/v1 fields'));
});
