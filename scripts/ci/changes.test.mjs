// Routing fixtures for scripts/ci/changes.mjs: run with `node --test scripts/ci/*.test.mjs`.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseRawDiff, classify, route, PROSE_PATH } from './changes.mjs';

const Z = '0'.repeat(40);
const S = 'a'.repeat(40);
const T = 'b'.repeat(40);
const MODES = { A: ['000000', '100644'], D: ['100644', '000000'], M: ['100644', '100644'], R: ['100644', '100644'], C: ['100644', '100644'], T: ['100644', '120000'] };

/** One raw -z record. */
function rec(status, paths, modes = MODES[status[0]]) {
  const [o, n] = modes;
  return `:${o} ${n} ${o === '000000' ? Z : S} ${n === '000000' ? Z : T} ${status}\0${paths.join('\0')}\0`;
}
const routeOf = (...records) => classify(parseRawDiff(records.join(''))).route;

test('prose: Markdown edits, additions and deletions under docs/', () => {
  assert.equal(routeOf(rec('M', ['docs/installer-acceptance-packet.md'])), 'prose'); // PR #320's only file
  assert.equal(routeOf(rec('A', ['docs/new-note.md']), rec('D', ['docs/old-note.md'])), 'prose');
  assert.equal(routeOf(rec('M', ['docs/measurements/route-measurements.md'])), 'prose');
  assert.equal(routeOf(rec('R100', ['docs/a.md', 'docs/b.md'])), 'prose');
});

test('negative: docs/receiving baselines and contract fixtures run everything', () => {
  for (const p of [
    'docs/receiving/2026-12-09-blenderdmx.json', // --expect baseline for receiving-blender
    'docs/receiving/gdtf-modes.md', // Markdown inside a data tree is still data-adjacent
    'docs/receiving/blenderdmx-report-draft.md',
    'docs/contracts/capabilities.v1.json', // imported by worker/test/capabilities.test.ts
    'docs/contracts/notes.md',
    'docs/s08-integration-manifest.json',
    'docs/world-budget-observations-2026-12-08.json',
    'docs/devices/evidence-template.csv',
    'docs/evidence/recovery-drills/2026-12-10-s01-rehearsal-combined.json',
  ]) {
    assert.equal(routeOf(rec('M', [p])), 'full', p);
  }
});

test('negative: unknown or non-docs paths run everything', () => {
  for (const p of [
    'replit.md',
    'README.md',
    'gpu/sam3d/README.md',
    'tests/fixtures/gltf/README.md',
    '.github/workflows/ci.yml',
    '.github/PULL_REQUEST_TEMPLATE.md',
    'scripts/ci/changes.mjs',
    'package-lock.json',
    'docs',
    'docs/UPPER.MD',
    'docs/note.md.json',
    'docs/note.markdown',
    'docsx/note.md',
    'new-top-level/thing.md',
  ]) {
    assert.equal(routeOf(rec('M', [p])), 'full', p);
  }
});

test('negative: a mixed change runs everything', () => {
  assert.equal(routeOf(rec('M', ['docs/deployment.md']), rec('M', ['worker/index.ts'])), 'full');
  assert.equal(routeOf(rec('M', ['docs/receiving-tools.md']), rec('M', ['docs/receiving/2026-12-10-step-templates.json'])), 'full');
  const r = classify(parseRawDiff(rec('M', ['docs/a.md']) + rec('A', ['shared/x.ts'])));
  assert.deepEqual(r.reasons, ['not prose: shared/x.ts']);
});

test('negative: renames are judged on both sides', () => {
  assert.equal(routeOf(rec('R100', ['docs/a.md', 'worker/a.ts'])), 'full');
  assert.equal(routeOf(rec('R100', ['worker/a.ts', 'docs/a.md'])), 'full');
  assert.equal(routeOf(rec('R090', ['docs/receiving/2026-12-09-blender.json', 'docs/blender.md'])), 'full');
  assert.equal(routeOf(rec('C100', ['docs/a.md', 'scripts/a.md'])), 'full');
  // The CLI diffs with --no-renames, so a rename arrives as delete + add.
  assert.equal(routeOf(rec('D', ['docs/receiving/2026-12-09-blender.json']), rec('A', ['docs/blender.md'])), 'full');
  assert.equal(routeOf(rec('D', ['docs/a.md']), rec('A', ['docs/b.md'])), 'prose');
});

test('negative: anything but a regular file, and unexpected statuses', () => {
  assert.equal(routeOf(rec('A', ['docs/link.md'], ['000000', '120000'])), 'full'); // symlink
  assert.equal(routeOf(rec('M', ['docs/run.md'], ['100644', '100755'])), 'full'); // made executable
  assert.equal(routeOf(rec('A', ['docs/sub.md'], ['000000', '160000'])), 'full'); // submodule
  assert.equal(routeOf(rec('T', ['docs/a.md'])), 'full');
  assert.equal(routeOf(rec('U', ['docs/a.md'], ['100644', '100644'])), 'full');
  assert.equal(routeOf(), 'full'); // empty diff
});

test('malformed diff output is refused, and route() turns errors into full', () => {
  assert.throws(() => parseRawDiff('garbage\0docs/a.md\0'));
  assert.throws(() => parseRawDiff(`:100644 100644 ${S} ${T} R100\0docs/a.md\0`));
  const git = () => 'garbage\0';
  assert.equal(route({ event: 'pull_request', git: (a) => (a[0] === 'rev-list' ? 'h p1 p2\n' : git()) }).route, 'full');
  assert.equal(route({ event: 'pull_request', git: () => { throw new Error('fatal: bad revision'); } }).route, 'full');
});

test('only a pull_request merge commit can be prose', () => {
  const git = (a) => (a[0] === 'rev-list' ? 'h p1 p2\n' : rec('M', ['docs/a.md']));
  assert.equal(route({ event: 'pull_request', git }).route, 'prose');
  for (const event of ['push', 'workflow_dispatch', 'pull_request_target', 'merge_group', undefined]) {
    assert.equal(route({ event, git }).route, 'full', String(event));
  }
  const single = (a) => (a[0] === 'rev-list' ? 'h p1\n' : rec('M', ['docs/a.md']));
  assert.equal(route({ event: 'pull_request', git: single }).route, 'full');
});

test('PROSE_PATH stays narrow', () => {
  assert.ok(PROSE_PATH.test('docs/ci.md'));
  assert.ok(!PROSE_PATH.test('docs/receiving/x.md'));
  assert.ok(!PROSE_PATH.test('./docs/ci.md'));
  assert.ok(!PROSE_PATH.test('/docs/ci.md'));
});

// End to end against real git: a merge commit like the pull_request checkout.
test('real merge commits: prose, mixed, rename out of docs, receiving baseline, symlink', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'ci-route-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const g = (...a) => execFileSync('git', ['-c', 'user.name=ci', '-c', 'user.email=ci@example.invalid', '-c', 'commit.gpgsign=false', ...a], { cwd: dir, encoding: 'utf8' });
  const put = (p, s) => { mkdirSync(join(dir, p, '..'), { recursive: true }); writeFileSync(join(dir, p), s); };
  g('init', '-q', '-b', 'main');
  put('docs/a.md', 'a\n');
  put('docs/receiving/base.json', '{}\n');
  put('worker/x.ts', 'export {};\n');
  g('add', '-A');
  g('commit', '-qm', 'base');
  const run = () => route({ event: 'pull_request', git: (a) => g(...a) });
  const pr = (name, change) => {
    g('checkout', '-q', '-b', name, 'main');
    change();
    g('add', '-A');
    g('commit', '-qm', name);
    g('checkout', '-q', '--detach', 'main');
    g('merge', '-q', '--no-ff', '-m', `merge ${name}`, name);
    const r = run();
    g('checkout', '-q', 'main');
    return r.route;
  };
  assert.equal(pr('prose', () => { put('docs/a.md', 'b\n'); put('docs/new.md', 'n\n'); }), 'prose');
  assert.equal(pr('mixed', () => { put('docs/a.md', 'c\n'); put('worker/x.ts', 'export const y = 1;\n'); }), 'full');
  assert.equal(pr('rename-out', () => g('mv', 'docs/a.md', 'worker/a.md')), 'full');
  assert.equal(pr('rename-in', () => g('mv', 'docs/a.md', 'docs/moved.md')), 'prose');
  assert.equal(pr('baseline', () => put('docs/receiving/base.json', '{"v":2}\n')), 'full');
  assert.equal(pr('symlink', () => symlinkSync('../worker/x.ts', join(dir, 'docs/link.md'))), 'full');
  // A non-merge HEAD (e.g. a push checkout) is never prose.
  g('checkout', '-q', 'prose');
  assert.equal(run().route, 'full');
});
