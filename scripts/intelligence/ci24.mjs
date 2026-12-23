/** Offline qualification for the twelve owner-approved checks in #597. */
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';

export const SCHEMA = 'sceno.intelligence.ci24-qualification/v1';
const REPO_ROOT = fileURLToPath(new URL('../..', import.meta.url));
const MAX_OUTPUT = 2 * 1024 * 1024;
const gitEnv = {
  PATH: process.env.PATH,
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_OPTIONAL_LOCKS: '0',
};

const collector = 'scripts/intelligence/collector.test.mjs';
const backfill = 'scripts/intelligence/backfill.test.mjs';
const input = 'scripts/intelligence/bounded-input.test.mjs';
const regression = 'scripts/intelligence/ci24-regressions.test.mjs';
const gate = 'scripts/ci/gate.test.mjs';

// Only checked-in test sources are used. The fixture being qualified cannot
// supply a command, file path, test selector, digest or pass verdict.
export const CASES = [
  { id: 1, groups: [
    [collector, 'CI24-1: a manifest naming another run, job or commit is refused'],
    [regression, 'CI24-1 persistence: an artifact from the wrong producer leaves no artifact record or payload'],
  ] },
  { id: 2, groups: [[collector, 'CI24-2: bytes changed after upload are refused against the recorded digest']] },
  { id: 3, groups: [[collector, 'CI24-3: a self-consistent manifest is refused against the trusted digest']] },
  { id: 4, groups: [[collector, 'CI24-4: pull-request code in an artifact is neither run nor stored']] },
  { id: 5, groups: [[collector,
    'CI24-5: fork and pull_request_target runs are never verified',
    'the token goes to the API only, never to the storage host',
    'the redirect is followed only to https storage hosts',
    'errors never carry the signed download URL',
  ]] },
  { id: 6, groups: [
    [collector, 'CI24-6: traversal, symlinks, executables and bombs in the zip are refused'],
    [input, 'zip: bombs, lying sizes, bad CRCs and overlapping entries are refused before or while inflating',
      'gunzip: ordinary input passes; a small bomb is refused by ratio, a large output by size, and garbage by format'],
  ] },
  { id: 7, groups: [[collector, 'CI24-7: text that tries to steer the collector changes nothing']] },
  { id: 8, groups: [[collector, 'CI24-8: members that cannot be redacted safely are not stored', 'the persisted files are redacted and carry no secret']] },
  { id: 9, groups: [[backfill, 'CI24-9: collecting again is idempotent: same IDs, nothing rewritten']] },
  { id: 10, groups: [[backfill, 'CI24-10: a re-run attempt is stored beside the first and never overwrites it']] },
  { id: 11, groups: [
    [collector, 'CI24-11: expired, gone or unlisted artifacts are missing'],
    [backfill, 'CI24-11: expired artifacts get a missing receipt'],
  ] },
  { id: 12, groups: [
    [collector, 'CI24-12: members must match the manifest exactly'],
    [gate, 'unintended skips fail the gate', 'missing and unknown jobs fail the gate', 'ci.yml: the gate needs every other job, and the table names exactly those jobs'],
    ['scripts/intelligence/controlled-exec.test.mjs',
      'patch verification denials: digest, independence, policy paths, oracle paths, symlinks, wrong base',
      'submission is an inert handoff and requires distinct isolated verification and trusted owner approval'],
  ] },
];

export const SUPPORTING = [
  [backfill, 'an attempt written before a crash, without its checkpoint, is recovered',
    'the walk covers the whole history across invocations, past 1,000 runs',
    'a re-run of the oldest run, long behind page 1, is collected beside its first attempt',
    'a rate limit longer than a minute stops the invocation and keeps the checkpoint'],
  [regression, 'storage rate limit at the retry boundary stops the invocation without advancing the checkpoint',
    'restart does not checkpoint a collection whose artifact record is missing',
    'restart checks the digest of a persisted member before marking the attempt collected',
    'restart still recovers an intact collection written before event IDs were added'],
];

function hash(bytes) {
  return createHash('sha256').update(bytes).digest('hex');
}

function git(...args) {
  const result = spawnSync('git', ['-c', 'core.fsmonitor=false', ...args], {
    cwd: REPO_ROOT, env: gitEnv, timeout: 15_000, maxBuffer: 32 * 1024 * 1024,
  });
  if (result.status !== 0 || result.error || result.signal) throw new Error('Git could not verify the requested checkout or patch');
  return result.stdout;
}

function requireCleanHead(testedSha) {
  if (git('rev-parse', 'HEAD').toString().trim() !== testedSha) throw new Error('the checkout does not match the expected tested SHA');
  if (git('status', '--porcelain=v1', '--untracked-files=all').length) throw new Error('qualification requires a clean checkout');
}

function bind({ baseSha, testedSha, patchDigest }) {
  if (!/^[0-9a-f]{40}$/.test(baseSha) || !/^[0-9a-f]{40}$/.test(testedSha) || !/^[0-9a-f]{64}$/.test(patchDigest) || baseSha === testedSha)
    throw new Error('supply full base SHA, tested SHA and expected patch SHA-256');
  requireCleanHead(testedSha);
  git('merge-base', '--is-ancestor', baseSha, testedSha);
  const bytes = git('diff', '--binary', '--full-index', '--no-renames', '--no-ext-diff', '--no-textconv', baseSha, testedSha, '--');
  if (!bytes.length || hash(bytes) !== patchDigest) throw new Error('the patch does not match the expected digest');
  return { baseSha, testedSha, patchDigest };
}

/** Exit zero alone is insufficient: Node accepts filters that select nothing. */
export function inspectTestResult(result, names) {
  if (result.error || result.signal || typeof result.stdout !== 'string') return 'incomplete';
  if (result.status !== 0) return 'failed';
  const summary = [...result.stdout.matchAll(/^# (tests|pass|fail|cancelled|skipped|todo) (\d+)\r?$/gm)];
  const counts = Object.fromEntries(summary.map(([, key, value]) => [key, Number(value)]));
  if (summary.length !== 6 || counts.tests !== names.length || counts.pass !== names.length ||
      counts.fail !== 0 || counts.cancelled !== 0 || counts.skipped !== 0 || counts.todo !== 0) return 'incomplete';
  const actual = [...result.stdout.matchAll(/^ok \d+ - ([^\r\n]+)\r?$/gm)].map(([, name]) => name).sort();
  if (JSON.stringify(actual) !== JSON.stringify([...names].sort())) return 'incomplete';
  return 'passed';
}

function runGroup([file, ...names]) {
  const escaped = names.map((name) => name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  const result = spawnSync(process.execPath, [
    '--test', '--test-reporter=tap', '--test-timeout=30000', `--test-name-pattern=^(?:${escaped.join('|')})$`, file,
  ], {
    cwd: REPO_ROOT,
    // Only the path to local executables and Git's local isolation settings are inherited.
    env: gitEnv,
    timeout: 60_000,
    maxBuffer: MAX_OUTPUT,
    encoding: 'utf8',
  });
  return { file, names, outcome: inspectTestResult(result, names), exitCode: result.status };
}

function runQualification(binding) {
  const results = CASES.map(({ id, groups }) => {
    const tests = groups.map(runGroup);
    return { id, outcome: tests.every((item) => item.outcome === 'passed') ? 'passed' : 'not-passed', tests };
  });
  const supporting = SUPPORTING.map(runGroup);
  requireCleanHead(binding.testedSha);
  return {
    schema: SCHEMA,
    mode: 'offline-fixtures',
    ...binding,
    outcome: results.every((item) => item.outcome === 'passed') && supporting.every((item) => item.outcome === 'passed') ? 'passed' : 'not-passed',
    cases: results,
    supporting,
  };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const [baseSha, testedSha, patchDigest, ...extra] = process.argv.slice(2);
    if (extra.length) throw new Error('expected exactly three arguments');
    const receipt = runQualification(bind({ baseSha, testedSha, patchDigest }));
    console.log(JSON.stringify(receipt, null, 2));
    process.exitCode = receipt.outcome === 'passed' ? 0 : 1;
  } catch (error) {
    console.error(`CI24 qualification refused: ${error.message}`);
    process.exitCode = 2;
  }
}
