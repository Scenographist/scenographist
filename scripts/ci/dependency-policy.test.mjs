import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';
import { bundleFindings, lockFindings, quarantineFindings, scanRuntime, validateRegister, workflowToolFindings } from './dependency-policy.mjs';

const source = 'https://example.test/license';
const entry = (id, license, status = 'verified', extra = {}) => ({
  id, license, status, version: '1', runsIn: 'ci', class: 'SELF-HOST',
  source, checkedOn: '2026-12-15', ...extra,
});
const register = entries => ({ schema: 1, entries, pendingLockEntries: [], workflowRequirements: [] });

test('register requires evidence and a recorded restricted-use decision', () => {
  assert.throws(() => validateRegister(register([entry('custom', 'custom', 'restricted')])), /custom/);
  assert.throws(() => validateRegister(register([entry('missing-date', 'MIT', 'verified', { checkedOn: null })])), /missing-date/);
  assert.throws(() => validateRegister(register([entry('duplicate', 'MIT'), entry('duplicate', 'MIT')])), /duplicate/);
  validateRegister(register([entry('valid', 'MIT')]));
});

test('lock inventory reports exact versions, integrity and unresolved metadata', () => {
  const lock = { lockfileVersion: 3, packages: {
    '': {}, 'node_modules/simple': { license: 'MIT' },
    'node_modules/flagged': { license: 'MIT', version: '3', integrity: 'sha512-synthetic' },
    'node_modules/missing': { version: '2' },
    'node_modules/copyleft': { license: 'MIT OR GPL-3.0-only', version: '1' },
  }};
  assert.deepEqual(lockFindings(lock, register([entry('flagged', 'MIT', 'unverified', { reviewIssue: 'D29' })])), [
    ['node_modules/flagged', '3', 'MIT', 'sha512-synthetic'],
    ['node_modules/missing', '2', null, null],
    ['node_modules/copyleft', '1', 'MIT OR GPL-3.0-only', null],
  ]);
});

test('bundle intake refuses missing, unverified, linked copyleft and unapproved custom entries', () => {
  const rows = [
    entry('ok', 'MIT'), entry('unknown', 'MIT', 'unverified'),
    entry('gpl', 'GPL-3.0-only', 'restricted', { ownerDecision: 'https://example.test/decision' }),
    entry('custom', 'LicenseRef-Custom'),
  ];
  const components = [...rows, entry('missing', 'MIT')].map(({ id, version, license }) => ({ id, version, license, kind: 'linked' }));
  const bundle = { schema: 1, components };
  assert.deepEqual(bundleFindings(bundle, register(rows)).map(message => message.split(/[:@]/)[0]),
    ['unknown', 'gpl', 'custom', 'missing']);
  assert.deepEqual(bundleFindings({schema: 1, components: [{ ...components[2], kind: 'separate-process' }]}, register(rows)), []);
  assert.throws(() => bundleFindings({ schema: 1, components: [] }, register(rows)), /nonempty/);
});

test('candidate compares actual bytes, permits removal and rejects expansion or rewritten hashes', () => {
  const path = 'worker/provider.ts';
  const scan = code => scanRuntime([path], () => Buffer.from(code));
  const observed = scan('https://api.openai.com');
  const baseline = observed.map(row => ({ ...row, reason: 'historical' }));
  assert.deepEqual(quarantineFindings(baseline, observed), []);
  assert.deepEqual(quarantineFindings([], [], baseline), []);
  assert.match(quarantineFindings(baseline, scan('https://api.openai.com/path'))[0], /changed bytes/);
  assert.match(quarantineFindings(baseline, observed, [])[0], /new or changed pinned entry/);
  assert.match(quarantineFindings([], observed, baseline)[0], /new reference/);
});

test('repository check succeeds with Node network permission absent', () => {
  const result = spawnSync(process.execPath, ['--permission', '--allow-fs-read=*', '--allow-child-process',
    'scripts/ci/dependency-policy.mjs', 'ci'], { encoding: 'utf8', env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /0 new or changed/);
});


test('flags undeclared apt and pip tools and requirement files', () => {
  const tools = {
    ...register([entry('blender', 'GPL-3.0-only', 'unverified', { installName: 'blender' })]),
    workflowRequirements: ['scripts/locked.txt'],
  };
  assert.deepEqual(workflowToolFindings('- run: sudo apt-get install -y blender surprise\n'
    + '- run: python -m pip install --require-hashes -r scripts/locked.txt unknown==1 -r other.txt', tools), [
    'undeclared workflow tool: surprise',
    'undeclared workflow tool: unknown==1',
    'undeclared Python requirements: other.txt',
  ]);
});
