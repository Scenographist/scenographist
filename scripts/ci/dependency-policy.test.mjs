import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';
import { bundleFindings, installedFindings, installedLicense, lockFindings, lockReport, quarantineFindings, scanRuntime, validateRegister, workflowToolFindings } from './dependency-policy.mjs';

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

const evidence = (extra = {}) => ({
  path: 'node_modules/quiet', version: '1.0.0', license: 'MIT', integrity: 'sha512-synthetic',
  source: 'https://registry.example.test/quiet-1.0.0.tgz', checkedOn: '2026-12-22', licenseFile: null, licenseFileSha256: null, ...extra,
});
const quiet = (extra = {}) => ({ lockfileVersion: 3, packages: { '': {}, 'node_modules/quiet': {
  version: '1.0.0', resolved: 'https://registry.example.test/quiet-1.0.0.tgz', integrity: 'sha512-synthetic', ...extra,
} } });

test('dated evidence resolves only a missing licence, for exactly the bytes it was read from', () => {
  const rows = { ...register([]), lockEvidence: [evidence()] };
  validateRegister(rows);
  assert.deepEqual(lockReport(quiet(), rows), { lockfile: 0, evidence: 1, accepted: 0, unresolved: [] });
  for (const change of [{ version: '1.0.1' }, { integrity: 'sha512-other' }, { resolved: 'https://elsewhere.example.test/quiet.tgz' }, { license: 'GPL-3.0-only' }]) {
    assert.equal(lockFindings(quiet(change), rows).length, 1, JSON.stringify(change));
  }
  assert.equal(lockFindings(quiet(), { ...rows, lockEvidence: [evidence({ license: 'GPL-3.0-only' })] }).length, 1, 'evidence of an unlisted licence');
  const flagged = [entry('quiet', 'MIT', 'unverified', { reviewIssue: 'D29' })];
  assert.equal(lockFindings(quiet(), { ...rows, entries: flagged }).length, 1, 'evidence does not clear a flagged package');
});

test('evidence needs a source, a date, an integrity hash and one row per package', () => {
  for (const bad of [{ source: null }, { checkedOn: 'today' }, { integrity: null }, { license: null }, { licenseFile: 'LICENSE' }]) {
    assert.throws(() => validateRegister({ ...register([]), lockEvidence: [evidence(bad)] }), /Invalid lock evidence: node_modules\/quiet/, JSON.stringify(bad));
  }
  assert.throws(() => validateRegister({ ...register([]), lockEvidence: [evidence(), evidence()] }), /Invalid lock evidence/);
});

test('an SPDX expression passes only when every licence in it is on the list', () => {
  const passing = license => lockFindings(quiet({ license }), register([])).length === 0;
  for (const license of ['MIT OR Apache-2.0', 'MIT AND ISC', '(MIT OR (ISC AND 0BSD))', '(MIT AND Zlib)', 'Unlicense', 'CC0-1.0', 'BlueOak-1.0.0']) assert.ok(passing(license), license);
  for (const license of ['MIT OR GPL-3.0-only', 'MPL-2.0', 'CC-BY-4.0', 'LGPL-3.0-or-later', 'MIT WITH Exception', 'MIT OR ', '', 'MIT Apache-2.0']) assert.ok(!passing(license), license);
});

test('recorded evidence is compared with what the installed package states', () => {
  const root = mkdtempSync(join(tmpdir(), 'licence-'));
  try {
    const dir = join(root, 'node_modules/quiet');
    mkdirSync(dir, { recursive: true });
    const write = manifest => writeFileSync(join(dir, 'package.json'), JSON.stringify({ version: '1.0.0', ...manifest }));
    const check = () => installedFindings({ lockEvidence: [evidence()] }, path => installedLicense(path, root));
    write({ license: 'MIT' });
    assert.deepEqual(check(), []);
    write({ licenses: [{ type: 'MIT' }] });
    assert.deepEqual(check(), []);
    write({ licenses: [{ type: 'MIT' }, { type: 'GPL-3.0-only' }] });
    assert.match(check()[0], /license is null, recorded as MIT/);
    write({ license: 'ISC' });
    assert.match(check()[0], /license is ISC, recorded as MIT/);
    write({ license: 'MIT' });
    writeFileSync(join(dir, 'LICENSE'), 'synthetic');
    assert.match(check()[0], /licenseFile is LICENSE, recorded as null/);
    rmSync(dir, { recursive: true });
    assert.match(check()[0], /cannot read the installed package \(ENOENT\)/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('a development exception covers one exact package only while it is a development dependency', () => {
  const row = { path: 'node_modules/quiet', version: '1.0.0', license: 'MPL-2.0', integrity: 'sha512-synthetic',
    ownerDecision: 'https://example.test/decision', decidedOn: '2026-12-22' };
  const rows = { ...register([]), devExceptions: [row] };
  validateRegister(rows);
  const locked = { license: 'MPL-2.0', dev: true };
  assert.deepEqual(lockReport(quiet(locked), rows), { lockfile: 0, evidence: 0, accepted: 1, unresolved: [] });
  for (const change of [{ dev: undefined }, { version: '1.0.1' }, { integrity: 'sha512-other' }, { license: 'GPL-3.0-only' }]) {
    assert.equal(lockFindings(quiet({ ...locked, ...change }), rows).length, 1, JSON.stringify(change));
  }
  const flagged = [entry('quiet', 'MPL-2.0', 'unverified', { reviewIssue: 'D29' })];
  assert.equal(lockFindings(quiet(locked), { ...rows, entries: flagged }).length, 1, 'an exception does not clear a flagged package');
  for (const bad of [{ ownerDecision: null }, { decidedOn: 'today' }, { integrity: null }]) {
    assert.throws(() => validateRegister({ ...rows, devExceptions: [{ ...row, ...bad }] }), /Invalid development exception/, JSON.stringify(bad));
  }
  assert.throws(() => validateRegister({ ...rows, devExceptions: [row, row] }), /Invalid development exception/);
});
