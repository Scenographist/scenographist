// Finds pull requests that GitHub calls merged but whose change never reached
// the default branch (#487). A stacked pull request merged after its base branch
// had already landed ends up on a branch nobody merges again.
//
//   node scripts/ci/stacked-merges.mjs collect <owner/repo> > pulls.json   (needs `gh`)
//   node scripts/ci/stacked-merges.mjs report pulls.json [--ref origin/main] [--json]
//
// Read only: it never fetches, writes a ref or calls GitHub in `report`. Run it
// in a full clone after `git fetch origin`. Exit 0: nothing is lost. 1: something
// is missing or needs a person to look. 2: refused.
import { execFile, execFileSync, spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';

const SHA = /^[0-9a-f]{40}$/;
/** States in which the change is on the default branch. */
const SAFE = new Set(['reached', 'same-patch', 'present', 'arrived']);
const NEEDS_ACTION = new Set(['missing', 'partial', 'unavailable']);

function git(cwd, args, { input, ok = [0] } = {}) {
  try {
    return { code: 0, out: execFileSync('git', args, { cwd, input, encoding: 'utf8', maxBuffer: 2 ** 30, stdio: ['pipe', 'pipe', 'pipe'] }) };
  } catch (error) {
    if (ok.includes(error.status)) return { code: error.status, out: error.stdout };
    throw error;
  }
}
const lines = (text) => text.split('\n').filter(Boolean);

/** Patch ids of everything on `ref`: each commit, and each merge against its first parent (a squash equals the latter). */
async function patchIds(cwd, ref) {
  const ids = new Set();
  for (const mode of [['--no-merges'], ['--first-parent', '-m']]) {
    const log = spawn('git', ['log', '-p', '--no-textconv', '--no-ext-diff', ...mode, ref], { cwd, stdio: ['ignore', 'pipe', 'inherit'] });
    const id = spawn('git', ['patch-id', '--stable'], { cwd, stdio: [log.stdout, 'pipe', 'inherit'] });
    let out = '';
    for await (const chunk of id.stdout) out += chunk;
    for (const line of lines(out)) ids.add(line.split(' ')[0]);
  }
  return ids;
}

const patchId = (cwd, from, to) => git(cwd, ['patch-id', '--stable'], { input: git(cwd, ['diff', '--no-textconv', '--no-ext-diff', from, to]).out }).out.split(' ')[0];

/**
 * The commit before the pull request's change. A merge or squash commit is one
 * step after it; a rebase merge is as many steps as the pull request had
 * commits, so the size is checked against the pull request's own diff.
 */
function before(cwd, pull) {
  const merged = pull.merge_commit_sha;
  const parents = git(cwd, ['rev-list', '--parents', '-1', merged]).out.trim().split(' ').slice(1);
  if (parents.length > 1) return parents[0];
  if (!parents.length || !has(cwd, pull.head.sha)) return null;
  const fork = git(cwd, ['merge-base', pull.head.sha, parents[0]], { ok: [0, 1] }).out.trim();
  if (!fork) return null;
  const own = patchId(cwd, fork, pull.head.sha);
  const steps = lines(git(cwd, ['rev-list', '--no-merges', `${fork}..${pull.head.sha}`]).out).length;
  for (const from of [parents[0], `${merged}~${steps}`]) {
    if (has(cwd, from) && patchId(cwd, from, merged) === own) return git(cwd, ['rev-parse', from]).out.trim();
  }
  return null;
}

const has = (cwd, commit) => {
  try { git(cwd, ['cat-file', '-e', `${commit}^{commit}`]); return true; } catch { return false; }
};

/** Lines a diff adds and removes in one file. Blank lines and lone brackets say nothing. */
function changedLines(diff) {
  const changed = new Set();
  let body = false;
  for (const line of diff.split('\n')) {
    if (line.startsWith('diff --git ')) body = false;
    else if (line.startsWith('@@')) body = true;
    else if (body && /^[+-]/.test(line) && /[\p{L}\p{N}]/u.test(line)) changed.add(line[0] + line.slice(1).trim());
  }
  return changed;
}

/** Every line the branch's own history added to or removed from a file, at any time. */
function history(cwd, ref, path, cache) {
  if (!cache.has(path)) cache.set(path, changedLines(git(cwd, ['log', '-p', '--no-renames', '--no-textconv', '--no-ext-diff', '--first-parent', '-m', '--format=', ref, '--', `:(literal)${path}`]).out));
  return cache.get(path);
}

/** Commits of the branch, and of each open pull request beyond it. */
function reachable(cwd, ref, open) {
  const list = (...range) => new Set(lines(git(cwd, ['rev-list', ...range]).out));
  return { branch: list(ref), open: open.filter(({ head }) => has(cwd, head.sha)).map(({ number, head }) => ({ number, commits: list(head.sha, `^${ref}`) })) };
}

/**
 * Where one merged pull request's change is now:
 *   reached      its merge commit is in the branch's history
 *   same-patch   the branch has a commit, or a squash, with the same patch
 *   present      applying the change to the branch would alter nothing
 *   arrived      every line it changed was also changed on the branch, which has moved on since
 *   open         not there yet, but an open pull request carries it
 *   partial      some of its lines never appeared: a person must look
 *   missing      none of its files' changes arrived
 *   unavailable  a commit is not in this clone, or the change cannot be delimited
 */
function locate(cwd, pull, { ref, ids, reach, cache }) {
  const merged = pull.merge_commit_sha;
  if (!SHA.test(merged ?? '') || !has(cwd, merged)) return { state: 'unavailable' };
  if (reach.branch.has(merged)) return { state: 'reached' };
  const from = before(cwd, pull);
  if (!from) return { state: 'unavailable' };
  const files = git(cwd, ['diff', '--name-only', '--no-renames', '-z', from, merged]).out.split('\0').filter(Boolean);
  if (!files.length) return { state: 'present' };
  if (ids.has(patchId(cwd, from, merged))) return { state: 'same-patch' };
  const applied = git(cwd, ['merge-tree', '--write-tree', '--no-messages', `--merge-base=${from}`, ref, merged], { ok: [0, 1] });
  if (applied.code === 0 && applied.out.trim() === git(cwd, ['rev-parse', `${ref}^{tree}`]).out.trim()) return { state: 'present' };

  // A file with no comparable line, such as an image, counts only if the branch holds the very same version.
  const same = (path) => {
    const blob = (commit) => git(cwd, ['ls-tree', commit, '--', `:(literal)${path}`]).out;
    return blob(ref) === blob(merged);
  };
  const seen = files.map((path) => {
    const wanted = changedLines(git(cwd, ['diff', '--no-renames', '--no-textconv', '--no-ext-diff', from, merged, '--', `:(literal)${path}`]).out);
    if (!wanted.size) return { path, lines: 1, arrived: same(path) ? 1 : 0 };
    const there = history(cwd, ref, path, cache);
    return { path, lines: wanted.size, arrived: [...wanted].filter((line) => there.has(line)).length };
  });
  const lost = seen.filter(({ lines: n, arrived }) => arrived < n);
  if (!lost.length) return { state: 'arrived' };
  const carriers = reach.open.filter(({ commits }) => commits.has(merged)).map(({ number }) => number);
  if (carriers.length) return { state: 'open', carriers };
  return { state: seen.some(({ arrived }) => arrived) ? 'partial' : 'missing', lost };
}

export async function report(cwd, pulls, ref) {
  if (git(cwd, ['rev-parse', '--is-shallow-repository']).out.trim() !== 'false') throw new Error('this clone is shallow, so a change that landed long ago would look lost: run `git fetch --unshallow`');
  const branch = pulls.default_branch;
  if (!branch || !Array.isArray(pulls.merged) || !Array.isArray(pulls.open)) throw new Error('not a file written by `collect`');
  const stacked = pulls.merged.filter(({ base }) => base.ref !== branch);
  const ids = stacked.length ? await patchIds(cwd, ref) : new Set();
  const context = { ref, ids, reach: reachable(cwd, ref, pulls.open), cache: new Map() };
  const rows = stacked.map((pull) => ({ number: pull.number, title: pull.title, base: pull.base.ref, merged_at: pull.merged_at, ...locate(cwd, pull, context) }));
  return { ref, commit: git(cwd, ['rev-parse', ref]).out.trim(), merged: pulls.merged.length, stacked: stacked.length, rows };
}

export const lost = ({ rows }) => rows.filter(({ state }) => NEEDS_ACTION.has(state));

async function collect(repository) {
  if (!/^[\w.-]+\/[\w.-]+$/.test(repository ?? '')) throw new Error('usage: collect <owner/repo>');
  const api = async (path) => JSON.parse((await promisify(execFile)('gh', ['api', path], { maxBuffer: 2 ** 28 })).stdout);
  const slim = ({ number, title, merged_at, merge_commit_sha, base, head }) => ({ number, title, merged_at, merge_commit_sha, base: { ref: base.ref }, head: { ref: head.ref, sha: head.sha } });
  const all = async (state) => {
    const found = new Map();
    for (let page = 1; ; page++) {
      const rows = await api(`repos/${repository}/pulls?state=${state}&sort=created&direction=asc&per_page=100&page=${page}`);
      for (const row of rows) found.set(row.number, row);
      if (rows.length < 100) return [...found.values()];
    }
  };
  const [repo, closed, open] = await Promise.all([api(`repos/${repository}`), all('closed'), all('open')]);
  return { default_branch: repo.default_branch, merged: closed.filter((p) => p.merged_at).map(slim), open: open.map(slim) };
}

async function main([command, target, ...rest]) {
  if (command === 'collect') return void console.log(JSON.stringify(await collect(target)));
  const at = rest.indexOf('--ref');
  if (command !== 'report' || !target || (at >= 0 && !rest[at + 1])) throw new Error('usage: collect <owner/repo> | report <pulls.json> [--ref <ref>] [--json]');
  const pulls = JSON.parse(readFileSync(target, 'utf8'));
  const result = await report(process.cwd(), pulls, at >= 0 ? rest[at + 1] : `origin/${pulls.default_branch}`);
  const bad = lost(result);
  if (rest.includes('--json')) console.log(JSON.stringify(result, null, 2));
  else {
    const count = {};
    for (const { state } of result.rows) count[state] = (count[state] ?? 0) + 1;
    console.log(`${result.merged} merged, ${result.stacked} of them into another branch, against ${result.commit.slice(0, 8)}: ${Object.entries(count).map(([state, n]) => `${state} ${n}`).join(', ') || 'none'}`);
    for (const row of result.rows) if (!SAFE.has(row.state)) {
      console.log(`${row.state.padEnd(11)} #${row.number} into ${row.base}: ${row.title}${row.carriers ? ` (carried by ${row.carriers.map((n) => `#${n}`).join(', ')})` : ''}`);
      for (const file of row.lost ?? []) console.log(`              ${file.path}: ${file.arrived} of ${file.lines} changed lines arrived`);
    }
  }
  process.exitCode = bad.length ? 1 : 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv.slice(2)).catch((error) => { console.error(`stacked-merges: ${error.message}`); process.exitCode = 2; });
}
