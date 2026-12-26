// Offline tests for scripts/ci/stacked-merges.mjs (#487), each on a real throwaway repository.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { lost, report } from './stacked-merges.mjs';

const SCRIPT = fileURLToPath(new URL('./stacked-merges.mjs', import.meta.url));
const base = Array.from({ length: 12 }, (_, i) => `line ${i}\n`).join('');

/** main, plus `first` branched from it and already merged to main: the point where a stack goes wrong. */
function stack(t) {
  const dir = mkdtempSync(join(tmpdir(), 'stacked-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const git = (...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', ...args], { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  const commit = (files, message = 'change') => {
    for (const [path, text] of Object.entries(files)) writeFileSync(join(dir, path), text);
    git('add', '-A'); git('commit', '-qm', message);
    return git('rev-parse', 'HEAD');
  };
  const merge = (branch) => { git('merge', '-q', '--no-ff', '-m', `Merge ${branch}`, branch); return git('rev-parse', 'HEAD'); };
  git('init', '-qb', 'main');
  commit({ 'a.txt': base });
  git('switch', '-qc', 'first'); commit({ 'first.txt': 'first change\n' });
  git('switch', '-qc', 'second'); const head = commit({ 'second.txt': 'second one\nsecond two\n', 'a.txt': base.replace('line 6', 'line six') });
  git('switch', '-q', 'main'); merge('first');
  git('switch', '-q', 'first');
  const pull = (merge_commit_sha, over = {}) => ({ number: 2, title: 'Second', merged_at: '2026-01-01T00:00:00Z', merge_commit_sha, base: { ref: 'first' }, head: { ref: 'second', sha: head }, ...over });
  const state = async (pulls, open = []) => report(dir, { default_branch: 'main', merged: [pulls].flat(), open }, 'main');
  return { dir, git, commit, merge, pull, state, head };
}
const only = async (result) => { const { rows } = await result; assert.equal(rows.length, 1); return rows[0]; };

test('a pull request merged into a branch that had already landed is missing, file by file', async (t) => {
  const { git, merge, pull, state } = stack(t);
  const p = pull(merge('second')); git('switch', '-q', 'main');
  const result = await state(p);
  assert.equal(result.rows[0].state, 'missing');
  assert.deepEqual(result.rows[0].lost, [{ path: 'a.txt', lines: 2, arrived: 0 }, { path: 'second.txt', lines: 2, arrived: 0 }]);
  assert.equal(lost(result).length, 1);
});

test('it is reached once the branch is merged again', async (t) => {
  const { git, merge, pull, state } = stack(t);
  const p = pull(merge('second')); git('switch', '-q', 'main'); merge('first');
  assert.equal((await only(state(p))).state, 'reached');
});

test('a squash and a cherry-pick are recognised by their patch, also after main has undone them', async (t) => {
  for (const way of ['squash', 'cherry-pick']) await t.test(way, async (t) => {
    const { git, merge, commit, pull, state, head } = stack(t);
    const p = pull(merge('second')); git('switch', '-q', 'main');
    if (way === 'squash') { git('merge', '-q', '--squash', 'second'); git('commit', '-qm', 'squashed'); } else git('cherry-pick', head);
    assert.equal((await only(state(p))).state, 'same-patch');
    commit({ 'a.txt': base });
    assert.equal((await only(state(p))).state, 'same-patch', 'a deliberate revert is not a lost change');
  });
});

test('a change that arrived in pieces is present, and one main has rewritten since has arrived', async (t) => {
  const { git, merge, commit, pull, state } = stack(t);
  const p = pull(merge('second')); git('switch', '-q', 'main');
  commit({ 'second.txt': 'second one\nsecond two\n' }); commit({ 'a.txt': base.replace('line 6', 'line six') });
  assert.equal((await only(state(p))).state, 'present');
  commit({ 'a.txt': base.replace('line 6', 'line VI') });
  assert.equal((await only(state(p))).state, 'arrived');
});

test('one line short is partial, never present', async (t) => {
  const { git, merge, commit, pull, state } = stack(t);
  const p = pull(merge('second')); git('switch', '-q', 'main');
  commit({ 'second.txt': 'second one\n', 'a.txt': base.replace('line 6', 'line six') });
  const row = await only(state(p));
  assert.equal(row.state, 'partial');
  assert.deepEqual(row.lost, [{ path: 'second.txt', lines: 2, arrived: 1 }]);
});

test('a lost deletion and a lost image are not overlooked', async (t) => {
  const { git, merge, commit, pull, state } = stack(t);
  git('switch', '-q', 'second'); git('rm', '-q', 'a.txt'); commit({ 'icon.png': Buffer.from([0, 1, 2, 0]) });
  git('switch', '-q', 'first'); const p = pull(merge('second')); git('switch', '-q', 'main');
  commit({ 'second.txt': 'second one\nsecond two\n', 'icon.png': Buffer.from([0, 9, 0]) });
  assert.deepEqual((await only(state(p))).lost.map(({ path }) => path), ['a.txt', 'icon.png']);
});

test('an open pull request that carries the change is named, and is not a loss', async (t) => {
  const { git, merge, pull, state } = stack(t);
  const p = pull(merge('second')); git('switch', '-q', 'main');
  const result = await state(p, [{ number: 9, head: { sha: p.merge_commit_sha } }, { number: 8, head: { sha: git('rev-parse', 'main') } }]);
  assert.deepEqual([result.rows[0].state, result.rows[0].carriers, lost(result).length], ['open', [9], 0]);
});

test('an open pull request that is not in the clone is named, so a false loss is not taken for a real one', async (t) => {
  const { dir, git, merge, pull, state, head } = stack(t);
  const p = pull(merge('second')); git('switch', '-q', 'main');
  const open = [{ number: 7, head: { sha: 'a'.repeat(40) } }, { number: 8, head: { sha: head } }];
  assert.deepEqual((await state(p, open)).unread, [7]);
  const result = await state(p, open.slice(0, 1));
  assert.equal(result.rows[0].state, 'missing');
  assert.equal(lost(result).length, 1, 'not reading a branch never makes a loss safe');
  const file = join(dir, 'pulls.json'); writeFileSync(file, JSON.stringify({ default_branch: 'main', merged: [p], open: open.slice(0, 1) }));
  const none = join(dir, 'none.json'); writeFileSync(none, '[]');
  const run = spawnSync(process.execPath, [SCRIPT, 'report', file, '--ref', 'main', '--decisions', none], { cwd: dir, encoding: 'utf8' });
  assert.match(run.stdout, /look lost: #7\. Run `git fetch origin`/);
  assert.equal(run.status, 1);
});

test('a squash and a rebase into the base branch are measured whole, not by their last commit', async (t) => {
  for (const way of ['squash', 'rebase']) await t.test(way, async (t) => {
    const { git, commit, pull, state } = stack(t);
    git('switch', '-q', 'second'); const head = commit({ 'third.txt': 'third one\n' });
    git('switch', '-q', 'first'); commit({ 'other.txt': 'moved on\n' });
    if (way === 'squash') { git('merge', '-q', '--squash', 'second'); git('commit', '-qm', 'squashed'); } else git('cherry-pick', 'first~1..second');
    const p = pull(git('rev-parse', 'HEAD'), { head: { ref: 'second', sha: head } }); git('switch', '-q', 'main');
    assert.deepEqual((await only(state(p))).lost.map(({ path }) => path), ['a.txt', 'second.txt', 'third.txt']);
  });
});

test('what cannot be checked is reported, not assumed safe', async (t) => {
  const { dir, git, merge, pull, state } = stack(t);
  const merged = merge('second'); git('switch', '-q', 'main');
  assert.equal((await only(state(pull('f'.repeat(40))))).state, 'unavailable');
  assert.equal((await only(state(pull(null)))).state, 'unavailable');
  assert.equal(lost(await state(pull('f'.repeat(40)))).length, 1);
  assert.equal((await state(pull(merged, { base: { ref: 'main' } }))).rows.length, 0, 'only stacked pull requests are listed');
  const shallow = join(dir, 'shallow'); execFileSync('git', ['clone', '-q', '--depth', '1', `file://${dir}`, shallow]);
  await assert.rejects(report(shallow, { default_branch: 'main', merged: [], open: [] }, 'origin/main'), /shallow/);
  await assert.rejects(report(dir, [], 'main'), /collect/);
});

test('the command writes nothing and its exit code separates safe, lost and refused', async (t) => {
  const { dir, git, merge, pull } = stack(t);
  const p = pull(merge('second')); git('switch', '-q', 'main');
  const file = join(dir, '..', `${Date.now()}-pulls.json`); t.after(() => rmSync(file, { force: true }));
  writeFileSync(file, JSON.stringify({ default_branch: 'main', merged: [p], open: [] }));
  writeFileSync(`${file}.none`, '[]'); t.after(() => rmSync(`${file}.none`, { force: true }));
  const run = (...args) => spawnSync(process.execPath, [SCRIPT, 'report', ...args, '--decisions', `${file}.none`], { cwd: dir, encoding: 'utf8' });
  const before = git('for-each-ref') + git('status', '--porcelain');
  const first = run(file, '--ref', 'main');
  assert.equal(first.status, 1); assert.match(first.stdout, /missing +#2 into first: Second/);
  assert.equal(git('for-each-ref') + git('status', '--porcelain'), before);
  assert.equal(run(file, '--ref', 'nowhere').status, 2);
  merge('first');
  assert.equal(run(file, '--ref', 'main').status, 0);
});

test('a change that landed and was then reverted or rewritten is said to be gone, not to be on the branch', async (t) => {
  for (const way of ['merge', 'cherry-pick', 'pieces']) await t.test(way, async (t) => {
    const { git, merge, commit, pull, state, head } = stack(t);
    const p = pull(merge('second')); git('switch', '-q', 'main');
    if (way === 'merge') merge('first'); else if (way === 'cherry-pick') git('cherry-pick', head);
    else { commit({ 'second.txt': 'second one\nsecond two\n' }); commit({ 'a.txt': base.replace('line 6', 'line six') }); }
    assert.equal((await only(state(p))).gone, undefined);
    git('rm', '-q', 'second.txt'); commit({ 'a.txt': base }, 'Take it out');
    const row = await only(state(p));
    assert.deepEqual([row.state, row.gone], [{ merge: 'reached', 'cherry-pick': 'same-patch', pieces: 'arrived' }[way], true]);
  });
});

test('a line the file had before the pull request is not its change', async (t) => {
  const { git, merge, commit, pull, state } = stack(t);
  // main's history holds `+line 3` from before the stack; the pull request adds a second one, and it is lost.
  git('switch', '-q', 'second'); git('rm', '-q', 'second.txt'); const head = commit({ 'a.txt': base.replace('line 9', 'line 3\nline 9') });
  git('switch', '-q', 'first'); const p = pull(merge('second'), { head: { ref: 'second', sha: head } }); git('switch', '-q', 'main');
  assert.equal((await only(state(p))).state, 'missing');
});

test('a replacement in other words stays a question for a person', async (t) => {
  const { git, merge, commit, pull, state } = stack(t);
  const p = pull(merge('second')); git('switch', '-q', 'main');
  commit({ 'second.txt': 'one, second\ntwo, second\n' });
  assert.equal((await only(state(p))).state, 'missing');
});

test('a pull request whose own commits reached the branch is reached, even if they were changed on the way', async (t) => {
  const { git, merge, commit, pull, state } = stack(t);
  const p = pull(merge('second')); git('switch', '-q', 'second');
  git('mv', 'second.txt', 'renamed.txt'); commit({}, 'Rename'); git('switch', '-q', 'main'); merge('second');
  assert.equal((await only(state(p))).state, 'reached');
});

test('an open cherry-pick is named, and an adapted one says how much it makes', async (t) => {
  const { git, merge, commit, pull, state, head } = stack(t);
  const p = pull(merge('second')); git('switch', '-q', 'main');
  git('switch', '-qc', 'copy'); git('cherry-pick', head); const copy = { number: 9, head: { sha: git('rev-parse', 'HEAD') } };
  git('switch', '-q', '-c', 'adapted', 'main'); const adapted = { number: 8, head: { sha: commit({ 'a.txt': base.replace('line 6', 'line six'), 'second.txt': 'second one\n' }) } };
  git('switch', '-q', 'main');
  const row = await only(state(p, [copy, adapted]));
  assert.deepEqual([row.state, row.carriers], ['open', [9]]);
  const partly = await only(state(p, [adapted]));
  assert.deepEqual([partly.state, partly.recovered], ['missing', [{ number: 8, lines: 3, of: 4 }]]);
});

test('a change of which one file was taken out again is on the branch, and names that file', async (t) => {
  for (const way of ['merge', 'squash']) await t.test(way, async (t) => {
    const { git, merge, commit, pull, state } = stack(t);
    const p = pull(merge('second')); git('switch', '-q', 'main');
    if (way === 'merge') merge('first'); else { git('merge', '-q', '--squash', 'second'); commit({}, 'Squash'); }
    assert.equal((await only(state(p))).gone_files, undefined);
    git('rm', '-q', 'second.txt'); commit({}, 'Take one file out');
    const row = await only(state(p));
    assert.deepEqual([row.gone, row.gone_files], [undefined, ['second.txt']]);
  });
});

test('a recovery that targets another branch still needs action', async (t) => {
  const { git, merge, pull, state, head } = stack(t);
  const p = pull(merge('second')); git('switch', '-qc', 'copy', 'main'); git('cherry-pick', head);
  const open = (ref) => [{ number: 9, base: { ref }, head: { sha: git('rev-parse', 'copy') } }];
  const right = await state(p, open('main')), wrong = await state(p, open('first'));
  assert.deepEqual([right.rows[0].state, right.rows[0].elsewhere, lost(right).length], ['open', undefined, 0]);
  assert.deepEqual([wrong.rows[0].state, wrong.rows[0].elsewhere, lost(wrong).length], ['open', true, 1]);
});

test('a decision settles a loss only while the pull request it names is on the branch', async (t) => {
  const { dir, git, merge, commit, pull } = stack(t);
  const p = pull(merge('second')); git('switch', '-q', 'main');
  const fix = commit({ 'second.txt': 'one, second\n' });
  const done = { number: 7, title: 'Fix', merged_at: 'x', merge_commit_sha: fix, base: { ref: 'main' }, head: { ref: 'fix', sha: fix } };
  const run = (decision, { merged = [p, done], open = [] } = {}) => report(dir, { default_branch: 'main', merged, open }, 'main', [{ number: 2, note: 'why', ...decision }]);
  const left = async (...args) => lost(await run(...args)).length;
  assert.equal(await left({ status: 'superseded', by: [7] }), 0);
  assert.equal(await left({ status: 'not-needed' }), 0);
  assert.equal(await left({ status: 'recovery-open', by: [7] }), 1);
  const state = async (...args) => (await run(...args)).rows[0].decision.by[0].state;
  assert.equal(await state({ status: 'recovery-open', by: [7] }), 'landed');
  assert.equal(await state({ status: 'superseded', by: [7] }, { merged: [p], open: [{ ...done, base: { ref: 'main' } }] }), 'open');
  assert.equal(await state({ status: 'superseded', by: [7] }, { merged: [p], open: [{ ...done, base: { ref: 'first' } }] }), 'open-elsewhere');
  assert.equal(await state({ status: 'superseded', by: [7] }, { merged: [p] }), 'closed');
  assert.equal(await left({ status: 'superseded', by: [7] }, { merged: [p] }), 1);
  for (const bad of [{ status: 'fine', by: [7] }, { status: 'superseded' }, { status: 'not-needed', note: '' }, { status: 'not-needed', note: ' ' }, { number: 3, status: 'not-needed' }]) await assert.rejects(run(bad), /decision for #/);
});

test('a recovery that was reverted, or that the checked branch does not hold, settles nothing', async (t) => {
  const { dir, git, merge, commit, pull } = stack(t);
  const p = pull(merge('second')); git('switch', '-q', 'main');
  const behind = git('rev-parse', 'HEAD');
  const sha = commit({ 'second.txt': 'one, second\n' });
  const run = async (ref, over = {}) => {
    const fix = { number: 7, title: 'Fix', merged_at: 'x', merge_commit_sha: sha, base: { ref: 'main' }, head: { ref: 'fix', sha }, ...over };
    const result = await report(dir, { default_branch: 'main', merged: [p, fix], open: [] }, ref, [{ number: 2, status: 'superseded', by: [7], note: 'why' }]);
    return [result.rows.find((r) => r.number === 2).decision.by[0].state, lost(result).some((r) => r.number === 2)];
  };
  assert.deepEqual(await run('main'), ['landed', false]);
  assert.deepEqual(await run(behind), ['merged-elsewhere', true]);
  assert.deepEqual(await run('main', { merge_commit_sha: 'f'.repeat(40), head: { ref: 'fix', sha: 'f'.repeat(40) } }), ['merged-elsewhere', true]);
  git('revert', '--no-edit', sha);
  assert.deepEqual(await run('main'), ['gone', true]);
});

test('a reverted recovery is seen whatever it changed', async (t) => {
  const old = 'function a() {\n  return null;\n}\nfunction c() {\n  return 3;\n}\n';
  const forms = {
    'a line the file already had': { 'code.js': `${old}function b() {\n  return null;\n}\n` },
    'only removed lines': { 'code.js': old.replace('  return 3;\n', '') },
    'only a binary file': { 'image.bin': Buffer.from([0, 1, 2, 255]) },
  };
  for (const [name, files] of Object.entries(forms)) await t.test(name, async (t) => {
    const { dir, git, merge, commit, pull } = stack(t);
    const p = pull(merge('second')); git('switch', '-q', 'main');
    commit({ 'code.js': old });
    const sha = commit(files);
    const run = async (head = sha) => {
      const fix = { number: 7, title: 'Fix', merged_at: 'x', merge_commit_sha: sha, base: { ref: 'main' }, head: { ref: 'fix', sha: head } };
      const result = await report(dir, { default_branch: 'main', merged: [p, fix], open: [] }, 'main', [{ number: 2, status: 'superseded', by: [7], note: 'why' }]);
      return [result.rows.find((r) => r.number === 2).decision.by[0].state, lost(result).length];
    };
    assert.deepEqual(await run(), ['landed', 0]);
    // A squash whose own commits are not in this clone cannot be delimited.
    assert.deepEqual(await run('f'.repeat(40)), ['unknown', 1]);
    commit({ 'code.js': `${files['code.js'] ?? old}// later work\n` });
    assert.equal((await run())[0], 'landed', 'later work on the file');
    git('reset', '-q', '--hard', 'HEAD~1');
    git('revert', '--no-edit', sha);
    assert.deepEqual(await run(), ['gone', 1]);
  });
});
