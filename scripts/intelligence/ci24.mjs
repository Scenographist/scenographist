/**
 * Offline qualification for #597: the twelve mandatory security cases, each
 * with a negative control, and the twelve scenarios approved on 19 December 2026.
 */
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { lstatSync, mkdtempSync, readFileSync, readlinkSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { join, resolve } from 'node:path';

export const SCHEMA = 'sceno.intelligence.ci24-qualification/v2';
const REPO_ROOT = fileURLToPath(new URL('../..', import.meta.url));
const MAX_OUTPUT = 2 * 1024 * 1024;
const gitEnv = {
  PATH: process.env.PATH,
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_OPTIONAL_LOCKS: '0',
  // A replace ref would show other content under the real commit IDs.
  GIT_NO_REPLACE_OBJECTS: '1',
};

const collector = 'scripts/intelligence/collector.test.mjs';
const backfill = 'scripts/intelligence/backfill.test.mjs';
const input = 'scripts/intelligence/bounded-input.test.mjs';
const regression = 'scripts/intelligence/ci24-regressions.test.mjs';
const gate = 'scripts/ci/gate.test.mjs';
const manifest = 'scripts/intelligence/manifest.test.mjs';
const browser = 'scripts/intelligence/browser-receipt.test.mjs';
const events = 'scripts/intelligence/test-events.test.mjs';
const schemas = 'scripts/intelligence/schemas.test.mjs';
const redact = 'scripts/intelligence/redact.test.mjs';
const evidence = 'scripts/intelligence/evidence-input.test.mjs';
const sidecar = 'scripts/intelligence/sidecar.test.mjs';
const exec = 'scripts/intelligence/controlled-exec.test.mjs';
const runner = 'scripts/intelligence/ci24.test.mjs';

// Only checked-in test sources are used. The fixture being qualified cannot
// supply a command, file path, test selector, digest or pass verdict.
//
// A control takes one guard out of a scratch copy of the tested commit:
// [source file, exact text, replacement, test file, the case's test that must fail].
export const CASES = [
  { id: 1, title: 'redirect credential isolation', groups: [[collector,
    'the token goes to the API only, never to the storage host',
    'the redirect is followed only to https storage hosts',
    'errors never carry the signed download URL',
  ]], controls: [
    ['scripts/intelligence/collector.mjs', "fetch(target, { method: 'GET', headers: {}, redirect: 'error' })", "fetch(target, { method: 'GET', headers: apiHeaders, redirect: 'error' })",
      collector, 'the token goes to the API only, never to the storage host'],
    ['scripts/intelligence/collector.mjs', "url.protocol !== 'https:' || url.username", 'url.username', collector, 'the redirect is followed only to https storage hosts'],
  ] },
  { id: 2, title: 'trusted expected digest', groups: [
    [collector, 'CI24-2: bytes changed after upload are refused against the recorded digest',
      'CI24-3: a self-consistent manifest is refused against the trusted digest',
      'an artifact without a recorded digest is refused',
      'an artifact without a trusted manifest digest is unbound, never verified'],
    [manifest, 'the expected digest comes from trusted metadata: a self-consistent forged manifest is refused'],
  ], controls: [
    ['scripts/intelligence/collector.mjs', 'if (digest !== expected.manifestDigest)', 'if (false)', collector, 'CI24-3: a self-consistent manifest is refused against the trusted digest'],
    ['scripts/intelligence/collector.mjs', 'if (sha256(zip) !== artifact.zipSha256)', 'if (false)', collector, 'CI24-2: bytes changed after upload are refused against the recorded digest'],
  ] },
  { id: 3, title: 'bounded streaming', groups: [
    [input, 'readBounded stops at the cap without reading the rest of the source', 'readBounded reads web streams and cancels one that runs over'],
    [collector, 'a download longer than the listed size is cut off and refused', 'an oversized API response is cut off while streaming'],
  ], controls: [
    ['scripts/intelligence/bounded-input.mjs', "if (total > max) fail('too-large', { offset: max });", '', input, 'readBounded stops at the cap without reading the rest of the source'],
  ] },
  { id: 4, title: 'bounded decompression', groups: [
    [input, 'gunzip: ordinary input passes; a small bomb is refused by ratio, a large output by size, and garbage by format',
      'zip: bombs, lying sizes, bad CRCs and overlapping entries are refused before or while inflating'],
    [collector, 'CI24-6: traversal, symlinks, executables and bombs in the zip are refused'],
  ], controls: [
    ['scripts/intelligence/bounded-input.mjs', 'const cap = Math.min(lim.gzipBytes, byRatio);', 'const cap = lim.gzipBytes;', input, 'gunzip: ordinary input passes; a small bomb is refused by ratio, a large output by size, and garbage by format'],
    ['scripts/intelligence/bounded-input.mjs', 'if (usize > 0 && (csize === 0 || usize / csize > lim.ratio))', 'if (false)', input, 'zip: bombs, lying sizes, bad CRCs and overlapping entries are refused before or while inflating'],
  ] },
  { id: 5, title: 'secret redaction before persistence', groups: [
    [collector, 'the persisted files are redacted and carry no secret', 'CI24-8: members that cannot be redacted safely are not stored'],
    [redact, 'writeRedactedJsonl writes only redacted text, atomically, mode 0600, and writes nothing when the check fails',
      'assertNoSecrets fails closed with the kind and JSON path, never the secret'],
    [evidence, 'the Vitest evidence writer redacts a credential in a title before persisting or computing its identity'],
  ], controls: [
    ['scripts/intelligence/redact.mjs', 'return { text: out, redactions };', 'return { text, redactions: {} };', collector, 'the persisted files are redacted and carry no secret'],
  ] },
  { id: 6, title: 'transactional checkpoints', groups: [
    [backfill, 'an attempt written before a crash, without its checkpoint, is recovered',
      'a partly restored attempt is not recovered: each listed record and stored file is checked',
      'a checkpoint that cannot be renamed into place leaves no temporary file',
      'CI24-9: collecting again is idempotent: same IDs, nothing rewritten'],
    [collector, 'a run attempt is written whole or not at all, and never overwritten'],
    [regression, 'storage rate limit at the retry boundary stops the invocation without advancing the checkpoint',
      'restart does not checkpoint a collection whose artifact record is missing',
      'restart checks the digest of a persisted member before marking the attempt collected'],
  ], controls: [
    ['scripts/intelligence/backfill.mjs', "if (createHash('sha256').update(bytes).digest('hex') !== m.storedSha256) return null;", '', regression, 'restart checks the digest of a persisted member before marking the attempt collected'],
    ['scripts/intelligence/backfill.mjs', 'if (i >= retries && pending.some((a) => a.downloadRateLimited)) throw new RateLimitStop();', '', regression, 'storage rate limit at the retry boundary stops the invocation without advancing the checkpoint'],
  ] },
  { id: 7, title: 'strict bounded UTF-8 JSONL and schemas', groups: [
    [input, 'JSON.parse would accept the duplicate-key and __proto__ fixtures that parseJsonl refuses',
      'counts and sizes: lines, line bytes, keys, items and string length each have a refusal',
      'depth: 32 levels parse, 33 are refused, and a 100 000-deep input fails fast without overflowing the stack',
      'limits can be tightened but never loosened',
      'decodeUtf8 reports the offset of the first invalid byte'],
    [evidence, 'the Vitest evidence reader refuses invalid UTF-8 instead of replacing bytes in a test title'],
    [schemas, 'every schema is closed, enforceable by json-schema.mjs, and carries its id and discriminator',
      'an unknown field is refused at every object level of every golden'],
  ], controls: [
    ['scripts/intelligence/bounded-input.mjs', "if (seen.has(key)) fail('duplicate-key', at);", '', input, 'JSON.parse would accept the duplicate-key and __proto__ fixtures that parseJsonl refuses'],
    ['scripts/intelligence/bounded-input.mjs', "new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })", "new TextDecoder('utf-8', { ignoreBOM: true })", evidence, 'the Vitest evidence reader refuses invalid UTF-8 instead of replacing bytes in a test title'],
  ] },
  { id: 8, title: 'run, attempt, job and artifact identity', groups: [
    [collector, 'CI24-1: a manifest naming another run, job or commit is refused',
      'an artifact listed for another run or commit is refused',
      'an artifact whose attempt cannot be told is refused under every attempt, unless a trusted manifest names it',
      'two artifacts with one name are both refused, and neither is downloaded'],
    [backfill, 'CI24-10: a re-run attempt is stored beside the first and never overwrites it'],
    [manifest, 'negative: a valid manifest of another run, attempt, job, commit, repository, workflow or artifact is refused'],
    [browser, 'negative: receipts from another commit, run, attempt, job or repository are refused'],
  ], controls: [
    ['scripts/intelligence/collector.mjs', ' || w.runAttempt !== run.attempt', '', collector, 'CI24-1: a manifest naming another run, job or commit is refused'],
    ['scripts/intelligence/collector.mjs', 'others.some((w) => inAttempt(raw, w))', 'false', collector, 'an artifact whose attempt cannot be told is refused under every attempt, unless a trusted manifest names it'],
  ] },
  { id: 9, title: 'sidecar failure isolation', groups: [
    [sidecar, 'vitest: a failing suite is content, not a sidecar failure (exit 0); a missing report is exit 1 and the rest still ships',
      'the CLI signals publish readiness only after a manifest is built, including advisory failures',
      'ci.yml: every sidecar step is always(), continue-on-error and time-bounded, in validate and studio-e2e-shard only',
      'ci.yml: both uploads need a built manifest and a clean mandatory guard, and transport failures are advisory'],
    [gate, 'ci.yml: the gate needs every other job, and the table names exactly those jobs'],
  ], controls: [
    ['.github/workflows/ci.yml', '      - id: intelligence-evidence\n        if: always()\n        continue-on-error: true\n        timeout-minutes: 3\n        run: node scripts/intelligence/sidecar.mjs vitest',
      '      - id: intelligence-evidence\n        if: always()\n        timeout-minutes: 3\n        run: node scripts/intelligence/sidecar.mjs vitest',
      sidecar, 'ci.yml: every sidecar step is always(), continue-on-error and time-bounded, in validate and studio-e2e-shard only'],
  ] },
  { id: 10, title: 'stable assertion identities and duplicate rejection', groups: [
    [events, 'IDs are stable: same tests in another order with other durations give the same document',
      'two tests with one title get occurrences 1 and 2 and different IDs, not a refusal',
      'closed check: unknown fields, conflicting IDs and inconsistent outcomes are rejected'],
    [schemas, 'ids and digests: helpers reproduce the goldens; canonical JSON equals Python json.dumps(sort_keys) for these inputs',
      'every malformed fixture fails with exactly its expected error codes'],
    [browser, 'negative: a case run twice or run in the wrong shard is refused, and the receipt is still written'],
  ], controls: [
    ['scripts/intelligence/schemas.mjs', "if (ids.has(e.id)) add('DUPLICATE_ID', `${p}/id`, 'two events have one id');", '', schemas, 'every malformed fixture fails with exactly its expected error codes'],
  ] },
  { id: 11, title: 'fixture schema and semantic validation', groups: [
    [schemas, 'every fixture file is listed in its expectations, and every kind has goldens and malformed files',
      'every golden is valid',
      'every malformed fixture fails with exactly its expected error codes',
      'every error code is produced by at least one malformed fixture'],
    [events, 'golden: the mixed report gives exactly the stored document, and it passes the closed check'],
    [manifest, 'golden: the stored artifact verifies against the trusted digest and identity'],
  ], controls: [
    ['scripts/intelligence/schemas.mjs', "if (!want.includes(doc.outcome)) add('OUTCOME_MISMATCH'", "if (false) add('OUTCOME_MISMATCH'", schemas, 'every malformed fixture fails with exactly its expected error codes'],
  ] },
  { id: 12, title: 'exact patch revision binding', groups: [
    [runner, 'the binding refuses another patch, commit or base, and an unclean checkout'],
    [exec, 'patch verification denials: digest, independence, policy paths, oracle paths, symlinks, wrong base',
      'submission is an inert handoff and requires distinct isolated verification and trusted owner approval'],
  ], controls: [
    // Split, so that this line is not a second match in its own file.
    ['scripts/intelligence/ci24.mjs', 'if (!bytes.length || ' + 'hash(bytes) !== patchDigest)', 'if (!bytes.length)', runner, 'the binding refuses another patch, commit or base, and an unclean checkout'],
    ['scripts/intelligence/controlled-exec.mjs', "if (sha256(patch) !== expectedDigest) return refuse('patch bytes do not match the expected digest');", '', exec, 'patch verification denials: digest, independence, policy paths, oracle paths, symlinks, wrong base'],
  ] },
];

/** The list approved on #597 on 19 December 2026. Still mandatory. */
export const SCENARIOS = [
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

function git(root, args, stdin) {
  const result = spawnSync('git', ['-c', 'core.fsmonitor=false', ...args], {
    cwd: root, env: gitEnv, input: stdin, timeout: 15_000, maxBuffer: 32 * 1024 * 1024,
  });
  if (result.status !== 0 || result.error || result.signal) throw new Error('Git could not verify the requested checkout or patch');
  return result.stdout;
}

function requireCleanHead(root, testedSha) {
  if (git(root, ['rev-parse', 'HEAD']).toString().trim() !== testedSha) throw new Error('the checkout does not match the expected tested SHA');
  if (git(root, ['status', '--porcelain=v1', '--untracked-files=all']).length) throw new Error('qualification requires a clean checkout');
  // Git's own answer can be wrong: an assume-unchanged file counts as clean. Compare every file with the commit.
  for (const entry of git(root, ['ls-tree', '-r', '-z', testedSha]).toString().split('\0').filter(Boolean)) {
    const [, mode, type, id, path] = /^(\d{6}) (\w+) ([0-9a-f]{40})\t([\s\S]+)$/.exec(entry) ?? [];
    if (type !== 'blob' || blobId(join(root, path), mode) !== id) throw new Error('a file on disk differs from the tested commit');
  }
}

/** The Git ID of a file's raw bytes, or null when it is missing or not the kind of file its mode says. */
function blobId(path, mode) {
  try {
    const stat = lstatSync(path);
    if (mode === '120000' ? !stat.isSymbolicLink() : !stat.isFile()) return null;
    const bytes = mode === '120000' ? readlinkSync(path, { encoding: 'buffer' }) : readFileSync(path);
    return createHash('sha1').update(`blob ${bytes.length}\0`).update(bytes).digest('hex');
  } catch {
    return null;
  }
}

/** Both approved lists, whole: twelve cases with at least one control each, and twelve scenarios. */
export function requireCompleteLists(cases = CASES, scenarios = SCENARIOS) {
  const twelve = (list) => list.length === 12 && list.every(({ id, groups }, i) => id === i + 1 && groups.length > 0 && groups.every((g) => g.length > 1));
  if (!twelve(cases) || !twelve(scenarios) || cases.some(({ controls }) => !controls?.length)) throw new Error('the case lists are not complete');
}

export function bind({ baseSha, testedSha, patchDigest }, root = REPO_ROOT) {
  if (!/^[0-9a-f]{40}$/.test(baseSha) || !/^[0-9a-f]{40}$/.test(testedSha) || !/^[0-9a-f]{64}$/.test(patchDigest) || baseSha === testedSha)
    throw new Error('supply full base SHA, tested SHA and expected patch SHA-256');
  requireCleanHead(root, testedSha);
  git(root, ['merge-base', '--is-ancestor', baseSha, testedSha]);
  const bytes = git(root, ['diff', '--binary', '--full-index', '--no-renames', '--no-ext-diff', '--no-textconv', baseSha, testedSha, '--']);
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

/** A control counts only when the named test itself fails; a file that cannot load does not. */
export function inspectControlResult(result, name) {
  if (result.error || result.signal || typeof result.stdout !== 'string' || result.status === null) return 'incomplete';
  if (result.status === 0) return 'not-detected';
  const failed = [...result.stdout.matchAll(/^not ok \d+ - ([^\r\n]+)\r?$/gm)].map(([, title]) => title);
  return failed.length === 1 && failed[0] === name ? 'detected' : 'incomplete';
}

/** The file with one guard changed. The guard must be there exactly once, so a control cannot go stale. */
export function withoutGuard(source, find, replacement) {
  if (source.split(find).length !== 2) throw new Error('a control does not match its source exactly once');
  return source.replace(find, () => replacement);
}

function runTests([file, ...names], root) {
  const escaped = names.map((name) => name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  return spawnSync(process.execPath, [
    '--test', '--test-reporter=tap', '--test-timeout=30000', `--test-name-pattern=^(?:${escaped.join('|')})$`, file,
  ], {
    cwd: root,
    // Only the path to local executables and Git's local isolation settings are inherited.
    env: gitEnv,
    timeout: 60_000,
    maxBuffer: MAX_OUTPUT,
    encoding: 'utf8',
  });
}

function runGroup(group) {
  const [file, ...names] = group;
  const result = runTests(group, REPO_ROOT);
  return { file, names, outcome: inspectTestResult(result, names), exitCode: result.status };
}

/** Each control's test passes in the untouched copy first, then has to fail without the guard. */
function runControls(controls, root) {
  return controls.map(([source, find, replacement, file, name]) => {
    const path = join(root, source);
    const original = readFileSync(path, 'utf8');
    const changed = withoutGuard(original, find, replacement);
    const intact = inspectTestResult(runTests([file, name], root), [name]);
    let outcome = 'incomplete';
    if (intact === 'passed') {
      writeFileSync(path, changed);
      try {
        outcome = inspectControlResult(runTests([file, name], root), name);
      } finally {
        writeFileSync(path, original);
      }
    }
    return { source, guardSha256: hash(find), file, name, outcome };
  });
}

/** Copies the tested files, which a clean checkout's index holds, for the controls to change. */
function scratchCopy(root) {
  const files = git(REPO_ROOT, ['ls-files', '-z', '--', 'scripts', 'schemas', '.github', 'docs/intelligence', 'package.json']);
  git(REPO_ROOT, ['checkout-index', '-z', '--stdin', `--prefix=${root}/`], files);
}

function runQualification(binding) {
  requireCompleteLists();
  const scenarios = SCENARIOS.map(({ id, groups }) => {
    const tests = groups.map(runGroup);
    return { id, outcome: tests.every((item) => item.outcome === 'passed') ? 'passed' : 'not-passed', tests };
  });
  const scratch = mkdtempSync(join(tmpdir(), 'sceno-ci24-controls-'));
  let cases;
  try {
    scratchCopy(scratch);
    cases = CASES.map(({ id, title, groups, controls }) => {
      const tests = groups.map(runGroup);
      const negative = runControls(controls, scratch);
      const passed = tests.every((item) => item.outcome === 'passed') && negative.every((item) => item.outcome === 'detected');
      return { id, title, outcome: passed ? 'passed' : 'not-passed', tests, controls: negative };
    });
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
  const supporting = SUPPORTING.map(runGroup);
  requireCleanHead(REPO_ROOT, binding.testedSha);
  return {
    schema: SCHEMA,
    mode: 'offline-fixtures',
    ...binding,
    outcome: [...cases, ...scenarios, ...supporting].every((item) => item.outcome === 'passed') ? 'passed' : 'not-passed',
    cases,
    scenarios,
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
