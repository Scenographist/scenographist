import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { buildIndex, LIMITS, rank, SearchError, searchFiles, terms } from './repo-search.mjs';
import { commitTasks, evaluate } from './repo-search-eval.mjs';

const git = (cwd, ...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.test', '-c', 'commit.gpgsign=false', ...args], { cwd, encoding: 'utf8' }).trim();
function repository(t) {
  const repo = mkdtempSync(join(tmpdir(), 'repo-search-'));
  t.after(() => rmSync(repo, { recursive: true, force: true }));
  git(repo, 'init', '-q', '-b', 'main');
  const commit = (message, files) => {
    for (const [path, body] of Object.entries(files)) { mkdirSync(dirname(join(repo, path)), { recursive: true }); writeFileSync(join(repo, path), body); }
    git(repo, 'add', '-A');
    git(repo, 'commit', '-q', '--allow-empty', '-m', message);
    return git(repo, 'rev-parse', 'HEAD');
  };
  return { repo, commit };
}
const paths = (index, question) => rank(index, question).ranked.map(({ path }) => path);

test('words: identifiers are split, common words dropped, simple plurals joined', () => {
  assert.deepEqual(terms('Where is the sceneRevision of HTTPServer?'), ['scenerevision', 'scene', 'revision', 'httpserver', 'http', 'server']);
  assert.deepEqual(terms('routes route class status'), ['route', 'route', 'class', 'status']);
  assert.deepEqual(terms('Éclairage scène'), ['éclairage', 'scène']);
});

test('ranking follows BM25, worked out by hand', (t) => {
  const { repo, commit } = repository(t);
  const sha = commit('base', { 'a.md': 'door door wall', 'b.md': 'door lamp lamp lamp lamp' });
  const { ranked } = rank(buildIndex(repo, sha), 'door', { k1: 1.2, b: 0.75, pathWeight: 0 });
  // idf = ln(1 + 0.5 / 2.5); mean length 4; tf 2 of 3 words, and 1 of 5 words.
  const idf = Math.log(1.2);
  assert.deepEqual(ranked.map(({ path }) => path), ['a.md', 'b.md']);
  assert.ok(Math.abs(ranked[0].score - idf * 2 * 2.2 / (2 + 1.2 * (0.25 + 0.75 * 3 / 4))) < 1e-12);
  assert.ok(Math.abs(ranked[1].score - idf * 2.2 / (1 + 1.2 * (0.25 + 0.75 * 5 / 4))) < 1e-12);
});

test('a word in both the path and the text counts one file, not two', (t) => {
  const { repo, commit } = repository(t);
  const index = buildIndex(repo, commit('base', { 'door.md': 'door', 'b.md': 'wall' }));
  assert.equal(index.seenIn.get('door'), 1);
});

test('only the pinned commit is read, and secrets, links, binaries and large files are left out', (t) => {
  const { repo, commit } = repository(t);
  const files = { 'src/lamp.ts': 'export const lampHeight = 3;\n', '.env': 'LAMP=1', '.github/workflows/lamp.yml': 'lamp: 1', 'package.json': '{"lamp":1}', 'lamp.png': 'lamp', 'big-lamp.md': 'lamp '.repeat(LIMITS.fileBytes / 5 + 1) };
  for (const path of ['src']) mkdirSync(join(repo, path));
  symlinkSync('/etc/hostname', join(repo, 'src/lamp-link.ts'));
  const sha = commit('base', files);
  writeFileSync(join(repo, 'src/planted-lamp.ts'), 'lamp lamp lamp');
  const index = buildIndex(repo, sha);
  assert.deepEqual(paths(index, 'lamp'), ['src/lamp.ts']);
  const later = commit('later', { 'src/other.ts': 'lamp' });
  assert.deepEqual(paths(index, 'lamp'), ['src/lamp.ts'], 'an index stays at its commit');
  assert.ok(paths(buildIndex(repo, later), 'lamp').includes('src/other.ts'));
  for (const wrong of ['main', sha.slice(0, 12), 'f'.repeat(40), `${sha}\n`, null, git(repo, 'rev-parse', `${sha}^{tree}`)]) assert.throws(() => buildIndex(repo, wrong), SearchError);
});

test('a result cites commit, blob and line; no shared word means no result', (t) => {
  const { repo, commit } = repository(t);
  const sha = commit('base', { 'src/door.ts': '// nothing\nexport const doorWidth = 2;\nexport const widthOfDoor = 2;\n', 'src/wall.ts': 'export const wall = 1;\n' });
  const index = buildIndex(repo, sha);
  const found = searchFiles(index, 'How wide is the door width?');
  assert.deepEqual(found, {
    commit: sha, total: 1, notFound: ['wide'],
    results: [{ path: 'src/door.ts', blob: git(repo, 'rev-parse', `${sha}:src/door.ts`), line: 2, text: 'export const doorWidth = 2;', matched: ['door', 'width'] }],
  });
  assert.deepEqual(searchFiles(index, 'zebra crossing'), { commit: sha, results: [], total: 0, notFound: ['zebra', 'crossing'] });
  assert.deepEqual(searchFiles(index, 'the of and').results, []);
  for (const [question, limit] of [['', 1], ['x'.repeat(501), 1], ['door', 0], ['door', 51], [['door'], 1]]) assert.throws(() => searchFiles(index, question, limit), SearchError);
});

test('equal scores are ordered by path, and a shared cache changes nothing', (t) => {
  const { repo, commit } = repository(t);
  const first = commit('base', { 'z.md': 'door', 'm.md': 'door', 'a.md': 'door' });
  const second = commit('next', { 'm.md': 'door wall' });
  const cache = new Map();
  buildIndex(repo, first, cache);
  assert.deepEqual(rank(buildIndex(repo, second, cache), 'door wall'), rank(buildIndex(repo, second), 'door wall'));
  assert.deepEqual(paths(buildIndex(repo, first), 'door'), ['a.md', 'm.md', 'z.md']);
});

test('evaluation tasks: the tree before the change is searched, and only for files that existed', (t) => {
  const { repo, commit } = repository(t);
  commit('Start the whole project', { 'src/door.ts': 'door hinge', 'src/wall.ts': 'wall plaster', 'src/lamp.ts': 'lamp bulb' });
  const fix = commit('Correct hinge swing direction', { 'src/door.ts': 'door hinge fixed', 'src/new.ts': 'hinge swing direction' });
  commit('Tidy up', { 'src/wall.ts': 'wall' });
  commit('Correct hinge swing direction', { 'src/door.ts': 'door hinge again' });
  commit('Paint the lamp bulb red', { 'src/lamp.ts': 'lamp bulb red' });
  commit('Only a new plaster file', { 'src/added.ts': 'plaster' });
  const head = commit('Nothing about any searchable thing', { 'src/wall.ts': 'a searchable thing' });
  const tasks = commitTasks(repo, head, 10);
  assert.deepEqual(tasks.map(({ question, files }) => [question, files]), [
    ['Nothing about any searchable thing', ['src/wall.ts']], ['Paint the lamp bulb red', ['src/lamp.ts']], ['Correct hinge swing direction', ['src/door.ts']],
  ], 'short subjects, repeated subjects and commits that only add files are not tasks');
  assert.ok(tasks.every(({ commit: sha, parent }) => git(repo, 'rev-parse', `${sha}^`) === parent));
  assert.notEqual(tasks[2].commit, fix, 'a repeated subject counts once, at its newest commit');
  const report = evaluate(repo, tasks);
  assert.equal(report.ranked.tasks, 3);
  assert.equal(report.ranked.foundIn10, 2, 'a file that is never found is a miss');
  assert.equal(report.rows[0].ranked, null, 'words the change itself added are not there to be found');
  assert.deepEqual(report.rows.map(({ named }) => named), [false, true, false], 'a subject that names the file is reported apart');
  assert.equal(report.withoutNamedFiles.ranked.tasks, 2);

  commit('Add a package manifest', { 'package.json': '{}' });
  const hidden = commit('Raise the package manifest version', { 'package.json': '{"version":2}' });
  const unsearchable = evaluate(repo, commitTasks(repo, hidden, 1));
  assert.deepEqual([unsearchable.skipped, unsearchable.ranked.tasks], [1, 0], 'a file that is never searched is not a miss');
});
