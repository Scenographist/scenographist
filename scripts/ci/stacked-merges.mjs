// Finds pull requests that GitHub calls merged but whose change never reached
// the default branch (#487). A stacked pull request merged after its base branch
// had already landed ends up on a branch nobody merges again.
//
//   node scripts/ci/stacked-merges.mjs collect <owner/repo> > pulls.json   (needs `gh`)
//   node scripts/ci/stacked-merges.mjs report pulls.json [--ref origin/main] [--decisions <file>] [--json]
//
// stacked-merges.decisions.json holds what a person found for each loss, and is
// read by default. The report checks each named recovery, so an entry cannot go stale unseen.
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

/** Lines the branch added to or removed from a file in commits the pull request did not start from: an older equal line is not its change. */
function history(cwd, ref, from, path, cache) {
  const key = `${from} ${path}`;
  if (!cache.has(key)) cache.set(key, changedLines(git(cwd, ['log', '-p', '--no-renames', '--no-textconv', '--no-ext-diff', '--first-parent', '-m', '--format=', ref, `^${from}`, '--', `:(literal)${path}`]).out));
  return cache.get(key);
}

const fileLines = (cwd, from, to, path) => changedLines(git(cwd, ['diff', '--no-renames', '--no-textconv', '--no-ext-diff', from, to, '--', `:(literal)${path}`]).out);

/**
 * Files of which nothing of the change is on `ref` today, and whether that is all
 * of them: the file is again as it was before, or holds none of the lines that
 * the change brought to it. A line it already had says nothing.
 */
function gone(cwd, from, merged, ref) {
  const paths = lines(git(cwd, ['diff', '--name-only', '--no-renames', '-z', from, merged]).out.replaceAll('\0', '\n'));
  const entry = (commit, path) => git(cwd, ['ls-tree', commit, '--', `:(literal)${path}`]).out;
  const held = (commit, path) => new Set(/^\d+ blob /.test(entry(commit, path)) ? git(cwd, ['show', `${commit}:${path}`]).out.split('\n').map((line) => line.trim()) : []);
  const files = paths.filter((path) => {
    const now = entry(ref, path);
    if (now === entry(from, path)) return true;
    if (now === entry(merged, path)) return false;
    const old = held(from, path), today = held(ref, path);
    const brought = [...fileLines(cwd, from, merged, path)].filter((line) => line[0] === '+').map((line) => line.slice(1)).filter((line) => !old.has(line));
    return brought.length ? !brought.some((line) => today.has(line)) : !now;
  });
  return { all: paths.length > 0 && files.length === paths.length, files };
}

/** Open pull requests whose own diff makes at least half of the missing changes, such as a cherry-pick with new commit ids. */
function recoveries(cwd, ref, reach, missing) {
  const total = missing.reduce((sum, { wanted }) => sum + wanted.length, 0);
  return reach.open.map(({ number, head }) => {
    const fork = git(cwd, ['merge-base', ref, head], { ok: [0, 1] }).out.trim();
    if (!fork) return { number, lines: 0, of: total };
    const found = missing.reduce((sum, { path, wanted }) => {
      const there = fileLines(cwd, fork, head, path);
      return sum + wanted.filter((line) => there.has(line)).length;
    }, 0);
    return { number, lines: found, of: total };
  }).filter(({ lines: found }) => found && found * 2 >= total);
}

/** Commits of the branch, and of each open pull request beyond it. */
function reachable(cwd, ref, open) {
  const list = (...range) => new Set(lines(git(cwd, ['rev-list', ...range]).out));
  return { branch: list(ref), open: open.filter(({ head }) => has(cwd, head.sha)).map(({ number, head }) => ({ number, head: head.sha, commits: list(head.sha, `^${ref}`) })) };
}

/** A change that got to the branch can have been taken out again; `gone` says so. */
function locate(cwd, pull, context) {
  const row = find(cwd, pull, context);
  if (!SAFE.has(row.state)) return row;
  const from = before(cwd, pull);
  if (!from) return row;
  const { all, files } = gone(cwd, from, pull.merge_commit_sha, context.ref);
  return all ? { ...row, gone: true } : files.length ? { ...row, gone_files: files } : row;
}

/**
 * Where one merged pull request's change is now:
 *   reached      its merge commit, or its last commit, is in the branch's history
 *   same-patch   the branch has a commit, or a squash, with the same patch
 *   present      applying the change to the branch would alter nothing
 *   arrived      every line it changed was changed on the branch since: a match of lines, so listed, not proof
 *   open         not there yet, but an open pull request carries its commits or makes all of its missing changes
 *   partial      some of its lines never appeared: a person must look
 *   missing      none of its files' changes arrived
 *   unavailable  a commit is not in this clone, or the change cannot be delimited
 */
function find(cwd, pull, { ref, ids, reach, cache }) {
  const merged = pull.merge_commit_sha;
  if (!SHA.test(merged ?? '') || !has(cwd, merged)) return { state: 'unavailable' };
  if (reach.branch.has(merged) || reach.branch.has(pull.head.sha)) return { state: 'reached' };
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
    const wanted = fileLines(cwd, from, merged, path);
    if (!wanted.size) return { path, lines: 1, arrived: same(path) ? 1 : 0, wanted: [] };
    const there = history(cwd, ref, from, path, cache);
    const absent = [...wanted].filter((line) => !there.has(line));
    return { path, lines: wanted.size, arrived: wanted.size - absent.length, wanted: absent };
  });
  const missing = seen.filter(({ lines: n, arrived }) => arrived < n);
  const lost = missing.map(({ path, lines: n, arrived }) => ({ path, lines: n, arrived }));
  if (!lost.length) return { state: 'arrived' };
  const carriers = reach.open.filter(({ commits }) => commits.has(merged)).map(({ number }) => number);
  if (carriers.length) return { state: 'open', carriers };
  const recovered = recoveries(cwd, ref, reach, missing);
  const whole = missing.every(({ wanted }) => wanted.length) ? recovered.filter((r) => r.lines === r.of).map(({ number }) => number) : [];
  if (whole.length) return { state: 'open', carriers: whole };
  return { state: seen.some(({ arrived }) => arrived) ? 'partial' : 'missing', lost, ...(recovered.length ? { recovered } : {}) };
}

const STATUS = new Set(['recovery-open', 'recovered', 'superseded', 'not-needed']);

/** What a person decided about a loss, with where each named recovery is now. Throws on an entry it cannot read. */
function decided(cwd, decisions, pulls, rows, { ref, reach }) {
  const where = (number) => {
    const open = pulls.open.find((p) => p.number === number), merged = pulls.merged.find((p) => p.number === number), at = (p) => p.base?.ref === pulls.default_branch;
    if (merged) {
      const row = rows.find((r) => r.number === number), sha = merged.merge_commit_sha;
      // `arrived` is a match of lines, not proof that this change is what landed.
      if (row ? !SAFE.has(row.state) || row.state === 'arrived' : !SHA.test(sha ?? '') || !reach.branch.has(sha)) return 'merged-elsewhere';
      if (row) return row.gone ? 'gone' : 'landed';
      const from = before(cwd, merged);
      return !from ? 'unknown' : gone(cwd, from, sha, ref).all ? 'gone' : 'landed';
    }
    return open ? (at(open) ? 'open' : 'open-elsewhere') : 'closed';
  };
  const known = new Map();
  for (const { number, status, by = [], note } of decisions) {
    if (!Number.isInteger(number) || !STATUS.has(status) || !Array.isArray(by) || !by.every(Number.isInteger) || typeof note !== 'string' || !note.trim() || known.has(number)) throw new Error(`decision for #${number} is not valid`);
    if (status !== 'not-needed' && !by.length) throw new Error(`decision for #${number} names no pull request`);
    if (!rows.some((r) => r.number === number)) throw new Error(`decision for #${number}, which is not a stacked merge`);
    known.set(number, { status, by: by.map((n) => ({ number: n, state: where(n) })), note });
  }
  return known;
}

export async function report(cwd, pulls, ref, decisions = []) {
  if (git(cwd, ['rev-parse', '--is-shallow-repository']).out.trim() !== 'false') throw new Error('this clone is shallow, so a change that landed long ago would look lost: run `git fetch --unshallow`');
  const branch = pulls.default_branch;
  if (!branch || !Array.isArray(pulls.merged) || !Array.isArray(pulls.open)) throw new Error('not a file written by `collect`');
  const stacked = pulls.merged.filter(({ base }) => base.ref !== branch);
  const ids = stacked.length ? await patchIds(cwd, ref) : new Set();
  const context = { ref, ids, reach: reachable(cwd, ref, pulls.open), cache: new Map() };
  const rows = stacked.map((pull) => ({ number: pull.number, title: pull.title, base: pull.base.ref, merged_at: pull.merged_at, ...locate(cwd, pull, context) }));
  const known = decided(cwd, decisions, pulls, rows, context);
  const into = new Map(pulls.open.map(({ number, base }) => [number, base?.ref]));
  for (const row of rows) {
    // An open pull request into another branch can be lost the same way.
    if (row.state === 'open' && row.carriers.every((n) => into.get(n) && into.get(n) !== branch)) row.elsewhere = true;
    if (known.has(row.number)) row.decision = known.get(row.number);
  }
  // A change carried only by a branch that is not here looks lost, so say which were not read.
  const unread = pulls.open.filter(({ head }) => git(cwd, ['cat-file', '-e', `${head.sha}^{commit}`], { ok: [1, 128] }).code).map(({ number }) => number);
  return { ref, commit: git(cwd, ['rev-parse', ref]).out.trim(), unread, merged: pulls.merged.length, stacked: stacked.length, rows };
}

/** A decision settles a loss only while every pull request it relies on is on the branch. */
const settled = ({ decision }) => decision && decision.status !== 'recovery-open' && decision.by.every(({ state }) => state === 'landed');
export const lost = ({ rows }) => rows.filter((row) => (NEEDS_ACTION.has(row.state) || row.elsewhere) && !settled(row));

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
  if (command !== 'report' || !target || (at >= 0 && !rest[at + 1])) throw new Error('usage: collect <owner/repo> | report <pulls.json> [--ref <ref>] [--decisions <file>] [--json]');
  const from = rest.indexOf('--decisions');
  if (from >= 0 && !rest[from + 1]) throw new Error('--decisions needs a file');
  const pulls = JSON.parse(readFileSync(target, 'utf8'));
  const result = await report(process.cwd(), pulls, at >= 0 ? rest[at + 1] : `origin/${pulls.default_branch}`,
    JSON.parse(readFileSync(from >= 0 ? rest[from + 1] : new URL('./stacked-merges.decisions.json', import.meta.url), 'utf8')));
  const bad = lost(result);
  if (rest.includes('--json')) console.log(JSON.stringify(result, null, 2));
  else {
    const count = {};
    for (const { state } of result.rows) count[state] = (count[state] ?? 0) + 1;
    console.log(`${result.merged} merged, ${result.stacked} of them into another branch, against ${result.commit.slice(0, 8)}: ${Object.entries(count).map(([state, n]) => `${state} ${n}`).join(', ') || 'none'}`);
    if (result.unread.length) console.log(`Not in this clone, so a change they carry can look lost: ${result.unread.map((n) => `#${n}`).join(', ')}. Run \`git fetch origin\` first; for a fork, \`git fetch origin pull/<number>/head\`.`);
    for (const row of result.rows) if (!SAFE.has(row.state) || row.state === 'arrived' || row.gone || row.gone_files) {
      console.log(`${row.state.padEnd(11)} #${row.number} into ${row.base}: ${row.title}${row.carriers ? ` (carried by ${row.carriers.map((n) => `#${n}`).join(', ')})` : ''}${row.gone ? ' (none of its lines is there today: reverted or replaced since)' : ''}${row.elsewhere ? ' (NOT into the default branch: it can be lost again)' : ''}`);
      if (row.gone_files) console.log(`              moved, rewritten or taken out since: ${row.gone_files.join(', ')}`);
      if (row.decision) console.log(`              ${row.decision.status}${row.decision.by.map((r) => ` #${r.number} (${r.state})`).join(',')}: ${row.decision.note}`);
      for (const r of row.recovered ?? []) console.log(`              #${r.number} makes ${r.lines} of the ${r.of} missing changes`);
      for (const file of row.lost ?? []) console.log(`              ${file.path}: ${file.arrived} of ${file.lines} changed lines arrived`);
    }
  }
  process.exitCode = bad.length ? 1 : 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv.slice(2)).catch((error) => { console.error(`stacked-merges: ${error.message}`); process.exitCode = 2; });
}
