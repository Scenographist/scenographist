// The whole learning path on real modules (#612, #617): a git repair, its
// isolated verification, CI evidence, a signed admission, sealed evaluation,
// promotion, a signed package on disk, curriculum, revocation and rollback.
// Synthetic repository, keys and model outputs: no model runs, so this shows
// that the parts fit and refuse, not that anything was learned.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash, createPrivateKey, createPublicKey } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { AdmissionAuthority, MemoryStore, requestReview } from './admission.mjs';
import { encodePublicKey } from './authority.mjs';
import { SCHEMA as EXEC, verifySealedPatch } from './controlled-exec.mjs';
import { GenerationStore, signGeneration } from './generation-sync.mjs';
import { strictIsolationAvailable } from './isolated-command.mjs';
import { isolatedProof, LearningLoop, signLearned } from './learning-loop.mjs';
import { buildGeneration } from './memory.mjs';
import { qualifyRepair } from './repair-qualification.mjs';
import { fingerprints } from './repair.mjs';
import { recordDigest } from './schemas.mjs';
import { SCHEMA as SEALED, digest } from './sealed-eval.mjs';
import { memoryCorpus, sealedMemoryReceipt } from './sealed-memory-results.mjs';
import { testEvents } from './test-events.mjs';
import { VerifiedMemory } from './verified-memory.mjs';

const REPO = 'Scenographist/scenographist';
const MEMBER = 'worker-test-events.json';
const EXPIRES = '2026-12-20T13:00:00.000Z';
const sha256 = (b) => createHash('sha256').update(b).digest('hex');
const key = (seed) => createPrivateKey({ key: Buffer.concat([Buffer.from('302e020100300506032b657004220420', 'hex'), Buffer.alloc(32, seed)]), format: 'der', type: 'pkcs8' });
const reviewer = { role: 'reviewer', principal: 'reviewer-local' };
const reviewerKey = key(7);
const signer = { keyId: reviewer.principal, privateKey: reviewerKey };
// Whoever wrote the patches also holds an active reviewer key.
const patchAuthor = { role: 'reviewer', principal: 'agent-local' };
const authorSigner = { keyId: patchAuthor.principal, privateKey: key(9) };
const RIGHTS = { retrieval: 'granted', evaluation: 'granted', 'repair-guidance': 'granted', training: 'denied' };
const curriculum = JSON.parse(readFileSync(new URL('./fixtures/curriculum/curriculum.json', import.meta.url), 'utf8'));
const tasks = Array.from({ length: 6 }, (_, i) => ({ id: `task-${i}`, capability: 'openings', level: 1, introducedRound: 10 }));
const answer = (id) => `opening schedule ${id}`;
const rejects = (fn, code) => assert.throws(fn, { code });

/** A repository whose sum() is wrong, then two repairs in a row, each of one file. */
function repository(t) {
  const root = mkdtempSync(join(tmpdir(), 'sceno-loop-repo-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const at = '2026-12-20T08:00:00Z';
  const env = { PATH: process.env.PATH, HOME: root, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null', GIT_AUTHOR_NAME: 'Fixture', GIT_AUTHOR_EMAIL: 'fixture@example.invalid', GIT_COMMITTER_NAME: 'Fixture', GIT_COMMITTER_EMAIL: 'fixture@example.invalid', GIT_AUTHOR_DATE: at, GIT_COMMITTER_DATE: at };
  const git = (...args) => execFileSync('git', ['-C', root, ...args], { env });
  git('init', '-q');
  const commit = (files) => {
    for (const [path, text] of Object.entries(files)) { mkdirSync(dirname(join(root, path)), { recursive: true }); writeFileSync(join(root, path), text); }
    git('add', '-A');
    git('commit', '-qm', 'fixture');
    return git('rev-parse', 'HEAD').toString().trim();
  };
  const start = commit({ 'src/sum.mjs': 'export const sum = (a, b) => a - b;\n', 'src/area.mjs': 'export const area = (a, b) => a + b;\n', 'test/sum.test.mjs': '// sum\n', 'test/area.test.mjs': '// area\n' });
  const summed = commit({ 'src/sum.mjs': 'export const sum = (a, b) => a + b;\n' });
  const done = commit({ 'src/area.mjs': 'export const area = (a, b) => a * b;\n' });
  return { root, git, start, summed, done };
}

/** Two CI runs around one repair, judged from their pinned packages. */
function qualified(repo, { before, after, file, run }) {
  const events = (sha, id, bad) => testEvents({
    numTotalTests: 2,
    testResults: ['sum', 'area'].map((name) => ({ name: `test/${name}.test.mjs`, status: bad === name ? 'failed' : 'passed',
      assertionResults: [{ ancestorTitles: [name], title: 'is right', status: bad === name ? 'failed' : 'passed', duration: 1 }] })),
  }, { suite: 'worker', testedSha: sha, repository: REPO, run: { id, attempt: 1, job: 'validate' } });
  const pack = (doc) => {
    const bytes = Buffer.from(JSON.stringify(doc));
    const manifest = { schema: 'sceno.intelligence.manifest/v1', repository: REPO, testedSha: doc.testedSha,
      workflow: { path: '.github/workflows/ci.yml', runId: doc.run.id, runAttempt: 1, job: 'validate' }, artifact: { name: 'intelligence-validate' },
      members: [{ path: MEMBER, size: bytes.length, sha256: sha256(bytes) }] };
    return [{ manifest, bytes }, { digest: recordDigest(manifest), repository: REPO, testedSha: doc.testedSha, workflow: { ...manifest.workflow }, artifact: { ...manifest.artifact }, member: MEMBER }];
  };
  const failing = events(before, String(run), file);
  const [reproduction, a] = pack(failing);
  const [regression, b] = pack(events(after, String(run + 1), null));
  const result = qualifyRepair({ root: repo.root, fingerprint: fingerprints(failing)[0].id, reproduction, regression, trusted: { reproduction: a, regression: b }, recordedAt: '2026-12-20T09:00:00Z' });
  assert.equal(result.status, 'verified', result.reason);
  return result;
}

/** The isolated verification of the same change. Real where the host has the sandbox (hosted Linux CI); otherwise its receipt is written by hand. */
function isolated(repo, { before, after, file, expected }) {
  const patch = repo.git('diff', '--binary', '--full-index', '--no-color', '--no-renames', before, after);
  const path = `src/${file}.mjs`;
  const receipt = verifySealedPatch({
    repo: repo.root, startSha: before, patch, expectedDigest: sha256(patch), producedBy: 'agent-local', verifiedBy: 'verifier-local',
    oracle: { outputSha256: sha256(expected) }, command: 'probe', publicFiles: [path],
    policy: { schema: EXEC, kind: 'policy', write: ['src/**'], deny: [], network: { mode: 'none', require: true },
      commands: { probe: { argv: [process.execPath, '-e', `import("./${path}").then((m)=>process.stdout.write(String(m.${file}(2,3))))`], timeoutMs: 5000 } } },
  });
  if (strictIsolationAvailable()) { assert.equal(receipt.outcome, 'pass'); return receipt; }
  assert.match(receipt.reason, /isolation are unavailable/);
  return { schema: receipt.schema, outcome: 'pass', startSha: before, patchDigest: sha256(patch), resultTree: repo.git('rev-parse', `${after}^{tree}`).toString().trim(),
    producedBy: 'agent-local', verifiedBy: 'verifier-local', isolation: { filesystem: 'read-only-projection', network: 'namespace' } };
}

function fixture(t) {
  const repo = repository(t);
  const dir = mkdtempSync(join(tmpdir(), 'sceno-loop-store-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const publicKeys = [[reviewer, reviewerKey], [patchAuthor, authorSigner.privateKey], [{ role: 'producer', principal: 'producer-local' }, key(8)]].map(([who, k]) => ({
    keyId: who.principal, identity: who.role, algorithm: 'Ed25519', status: 'active', publicKey: encodePublicKey(createPublicKey(k)) }));
  const ledger = new MemoryStore();
  const authority = new AdmissionAuthority({ store: ledger, publicKeys });
  const proofs = new Map();
  const evaluations = new Map();
  let now = Date.parse('2026-12-20T12:00:00Z');
  const memory = new VerifiedMemory({ authority, qualificationOf: (d) => proofs.get(d), evaluationOf: (d) => evaluations.get(d), repository: REPO, baselineSha: repo.start, tasks, curriculum });
  const store = new GenerationStore(dir, { repository: REPO, maxApprovalAgeMs: 7_200_000, clock: () => now, readAuthority: () => ledger.read(), controls: () => ({ publicKeys, killSwitchEngaged: false }) });
  const loop = new LearningLoop({ memory, store });
  const known = [];

  const approve = (record, principal = 'producer-local') => {
    const pending = requestReview({ repository: REPO, testedSha: record.testedSha, subject: { kind: 'repair', digest: recordDigest(record) }, producer: { role: 'producer', principal }, at: '2026-12-20T10:00:00Z' });
    authority.submit(pending);
    return authority.decide(pending.id, recordDigest(pending), { decision: 'approved', reviewer, rights: RIGHTS, at: '2026-12-20T11:00:00Z', killSwitchEngaged: false, ...signer });
  };
  const admit = (change, over = {}) => {
    const qualification = qualified(repo, change);
    const receipt = isolated(repo, change);
    proofs.set(qualification.digest, { ...isolatedProof({ root: repo.root, receipt, trustedDigest: digest(receipt), qualification, sourceTasks: [] }), ...over });
    const decision = approve(qualification.record);
    const result = memory.admit(qualification, decision.id);
    if (result.ok) known.push(result.entry);
    return { ...result, decision, record: qualification.record };
  };
  /** Sealed runs, one per generation: every task answered except those named. */
  const evaluate = (purpose, runs) => {
    const suite = { schema: SEALED, kind: 'suite', id: 'loop-fixture', startSha: repo.done, tasks: tasks.map(({ id }) => ({ id, prompt: `Which record covers ${id}?`, oracle: 'exact' })) };
    const oracle = { schema: SEALED, kind: 'oracle', suiteDigest: digest(suite), canary: `SCENO-CANARY-${'0'.repeat(32)}`, answers: Object.fromEntries(tasks.map(({ id }) => [id, answer(id)])) };
    const plan = { schema: SEALED, kind: 'plan', suiteDigest: digest(suite), startSha: suite.startSha, model: { id: 'fixture', digest: 'c'.repeat(64), generation: null }, runtime: { name: 'fixture', version: '1' }, seed: 7, budgets: { maxOutputTokens: 100, maxWallMs: 1000, maxToolCalls: 0 }, arms: ['baseline', 'retrieval'] };
    const made = sealedMemoryReceipt({ repository: REPO, admissionEpoch: authority.epoch(), purpose, tasks, suite, oracle, plan, scorer: 'scorer-local',
      runs: runs.map(([generation, wrong]) => {
        const corpus = memoryCorpus(generation, known);
        return { generation, corpus, run: { schema: SEALED, kind: 'run', planDigest: digest(plan), arm: 'retrieval', producedBy: 'runner-local', startSha: plan.startSha, model: plan.model, runtime: plan.runtime, seed: plan.seed, budgets: plan.budgets, corpusDigest: digest(corpus),
          results: tasks.map(({ id }) => ({ taskId: id, output: wrong.includes(id) ? 'not found' : answer(id), usage: { outputTokens: 5, wallMs: 10, toolCalls: 0 } })) } };
      }) });
    evaluations.set(made.digest, made.receipt);
    return made.digest;
  };
  const promote = (entries, baseSha, wrongBefore, extra = []) => {
    const parent = memory.active();
    const next = buildGeneration({ parent: parent.digest, round: parent.round + 1, baseSha, entries }).generation;
    assert.equal(memory.promote(next, evaluate('promotion', [[parent, wrongBefore], [next, []], ...extra])).ok, true);
    return next;
  };
  const options = () => ({ readAuthority: () => ledger.read(), publicKeys, now, maxApprovalAgeMs: 7_200_000, killSwitchEngaged: false });
  const sign = (predecessor, by = signer) => signLearned({ memory, repository: REPO, predecessor, rights: RIGHTS, expiresAt: EXPIRES, ...by }, options());
  const revoke = (decision, at = '2026-12-20T12:10:00Z') => authority.revoke(decision.id, recordDigest(decision), { by: reviewer, reason: 'incorrect', at, ...signer });
  const first = { before: repo.start, after: repo.summed, file: 'sum', expected: '5', run: 100 };
  const second = { before: repo.summed, after: repo.done, file: 'area', expected: '6', run: 200 };
  return { repo, dir, memory, store, loop, approve, admit, evaluate, promote, sign, options, revoke, first, second, clock: (at) => { now = Date.parse(at); } };
}

test('a repair travels from an isolated check to an installed package, and curriculum follows it', (t) => {
  const f = fixture(t);
  const root = f.memory.active();
  assert.equal(f.memory.approved(), null);
  rejects(() => f.sign(null), 'nothing-approved');
  const sum = f.admit(f.first);
  const one = f.promote([sum.entry], f.repo.summed, ['task-0', 'task-1']);
  const package1 = f.sign(null);
  assert.equal(f.loop.install(package1).memory, one.digest);
  assert.deepEqual(f.loop.read('repair-guidance', f.repo.summed).evidence, [sum.record]);
  assert.equal(f.memory.assess(f.evaluate('curriculum', [[one, []]])).progression.state.openings, 1);

  // A second repair: once promoted, the older package is no longer what the memory holds.
  const area = f.admit(f.second);
  const two = f.promote([sum.entry, area.entry], f.repo.done, ['task-2'], [[root, ['task-0', 'task-1', 'task-2']]]);
  rejects(() => f.loop.read('retrieval', f.repo.summed), 'out-of-step');
  const package2 = f.sign(package1.generation);
  assert.equal(f.loop.install(package2).memory, two.digest);
  assert.equal(f.loop.read('retrieval', f.repo.done).evidence.length, 2);

  // The operator goes back one generation: memory, store and curriculum all move.
  assert.deepEqual(f.loop.rollback(one.digest), { ok: true, installed: recordDigest(package1.generation) });
  assert.deepEqual(f.loop.read('retrieval', f.repo.summed).evidence, [sum.record]);
  rejects(() => f.loop.read('retrieval', f.repo.done), 'wrong-revision');
  const failing = f.memory.assess(f.evaluate('curriculum', [[one, ['task-0', 'task-1', 'task-2']]]));
  assert.equal(failing.progression.state.openings, 0);
  assert.deepEqual(failing.requests.find((r) => r.kind === 'research').evidence, ['task-0', 'task-1', 'task-2']);
  // Back to the empty baseline: nothing stays installed.
  assert.deepEqual(f.loop.rollback(root.digest), { ok: true, installed: null });
  assert.equal(f.loop.read('retrieval', f.repo.summed), null);
  assert.equal(f.loop.rollback(two.digest).code, 'invalid-rollback');
});

test('a revoked repair leaves both sides, and what remains must be signed again', (t) => {
  const f = fixture(t);
  const root = f.memory.active();
  const sum = f.admit(f.first);
  const one = f.promote([sum.entry], f.repo.summed, ['task-0']);
  const package1 = f.sign(null);
  f.loop.install(package1);
  const area = f.admit(f.second);
  f.promote([sum.entry, area.entry], f.repo.done, ['task-1'], [[root, ['task-0', 'task-1']]]);
  const package2 = f.sign(package1.generation);
  f.loop.install(package2);

  f.clock('2026-12-20T12:11:00Z');
  f.revoke(area.decision);
  rejects(() => f.loop.read('retrieval', f.repo.done), 'stale-epoch');
  assert.equal(f.memory.active().digest, one.digest);
  // The package of the surviving generation was signed under the old epoch: disabled, not reused.
  assert.equal(f.loop.follow(), null);
  assert.equal(f.loop.read('retrieval', f.repo.summed), null);
  rejects(() => f.loop.install(package2), 'not-the-approved-generation');
  rejects(() => f.loop.install(package1), 'stale-epoch');

  const package3 = f.sign(package2.generation);
  assert.deepEqual([package3.generation.number, package3.generation.admissions], [3, [sum.decision.id]]);
  f.loop.install(package3);
  assert.deepEqual(f.loop.read('repair-guidance', f.repo.summed).evidence, [sum.record]);
  assert.equal(f.loop.follow(), recordDigest(package3.generation));
});

test('a validly signed package that evaluation did not promote is not installed', (t) => {
  const f = fixture(t);
  const sum = f.admit(f.first);
  const area = f.admit(f.second);
  const entry = (r) => ({ admissionId: r.decision.id, evidence: r.record, expiresAt: EXPIRES });
  const direct = (entries, testedSha) => signGeneration({ repository: REPO, testedSha, rights: RIGHTS, entries: entries.map(entry), ...signer }, f.options());
  rejects(() => f.loop.install(direct([sum], f.repo.summed)), 'not-the-approved-generation');
  f.promote([sum.entry], f.repo.summed, ['task-0']);
  for (const [entries, sha] of [[[sum, area], f.repo.summed], [[area], f.repo.summed], [[sum], f.repo.done]])
    rejects(() => f.loop.install(direct(entries, sha)), 'not-the-approved-generation');
  // The same evidence, approved for another producer: not the admission the memory relies on.
  const other = { ...sum, decision: f.approve(sum.record, 'producer-other') };
  assert.notEqual(other.decision.id, sum.decision.id);
  rejects(() => f.loop.install(direct([other], f.repo.summed)), 'not-the-approved-generation');
  for (const broken of [null, {}, { ...f.sign(null), evidence: [] }, { ...f.sign(null), evidence: [area.record] }])
    rejects(() => f.loop.install(broken), 'not-the-approved-generation');
  assert.equal(f.store.read('retrieval', f.repo.summed), null);
  // A package put in the store without the loop is not read through it either.
  f.store.install(direct([sum, area], f.repo.summed));
  rejects(() => f.loop.read('retrieval', f.repo.summed), 'out-of-step');
  assert.equal(f.loop.follow(), null);
  assert.equal(f.store.read('retrieval', f.repo.summed), null);
});

test('an isolated receipt proves only its own change, and only when someone else checked it', (t) => {
  const f = fixture(t);
  const qualification = qualified(f.repo, f.first);
  const receipt = isolated(f.repo, f.first);
  const input = { root: f.repo.root, receipt, trustedDigest: digest(receipt), qualification, sourceTasks: ['task-0'] };
  assert.deepEqual(isolatedProof(input), { verifier: 'verifier-local', author: 'agent-local', sourceTasks: ['task-0'] });
  const changed = (edit) => { const r = { ...receipt, ...edit }; return { ...input, receipt: r, trustedDigest: digest(r) }; };
  rejects(() => isolatedProof({ ...input, receipt: { ...receipt, verifiedBy: 'other-local' } }), 'untrusted-verification');
  rejects(() => isolatedProof({ ...input, receipt: null }), 'untrusted-verification');
  for (const edit of [{ outcome: 'fail' }, { schema: EXEC }, { isolation: { ...receipt.isolation, network: 'none' } }, { isolation: { ...receipt.isolation, filesystem: 'worktree' } }])
    rejects(() => isolatedProof(changed(edit)), 'not-isolated-pass');
  for (const verifiedBy of ['agent-local', ['agent-local'], null]) rejects(() => isolatedProof(changed({ verifiedBy })), 'not-independent');
  rejects(() => isolatedProof({ ...input, qualification: qualified(f.repo, f.second) }), 'other-change');
  rejects(() => isolatedProof(changed({ startSha: f.repo.done })), 'other-change');
  rejects(() => isolatedProof(changed({ resultTree: '0'.repeat(40) })), 'other-change');
  const redigested = (edit) => { const { digest: _, ...body } = { ...qualification, ...edit }; return { ...body, digest: recordDigest(body) }; };
  rejects(() => isolatedProof({ ...input, qualification: redigested({ status: 'rejected' }) }), 'not-verified');
  // Another repair's digest on this one's contents would file this proof under the other, unverified repair.
  for (const forged of [{ ...qualification, digest: qualified(f.repo, f.second).digest }, redigested({ schema: 'other/v1' }), null])
    rejects(() => isolatedProof({ ...input, qualification: forged }), 'untrusted-qualification');
  rejects(() => isolatedProof({ ...input, sourceTasks: undefined }), 'source-tasks');
});

test('whoever wrote the patch can neither approve nor verify it', (t) => {
  const f = fixture(t);
  assert.equal(f.admit(f.first, { author: reviewer.principal }).code, 'not-independent');
  assert.equal(f.admit(f.second, { author: 'verifier-local' }).code, 'not-independent');
  // Not a string: these pass a bare pattern test and equal no principal.
  for (const author of [null, [reviewer.principal]]) {
    const g = fixture(t);
    assert.equal(g.admit(g.first, { author }).code, 'not-independent');
  }
  for (const over of [{ verifier: [reviewer.principal] }, { verifier: null }, { sourceTasks: [null] }]) {
    const g = fixture(t);
    assert.equal(g.admit(g.first, over).code, 'untrusted-qualification');
  }
});

test('whoever wrote a patch cannot sign the package that installs it', (t) => {
  const f = fixture(t);
  const sum = f.admit(f.first);
  f.promote([sum.entry], f.repo.summed, ['task-0']);
  rejects(() => f.sign(null, authorSigner), 'not-independent');
  // Signed without signLearned, the package is valid for the store but not here.
  const own = signGeneration({ repository: REPO, testedSha: f.repo.summed, rights: RIGHTS, entries: [{ admissionId: sum.decision.id, evidence: sum.record, expiresAt: EXPIRES }], ...authorSigner }, f.options());
  rejects(() => f.loop.install(own), 'not-independent');
  assert.equal(f.store.read('retrieval', f.repo.summed), null);
  f.store.install(own);
  rejects(() => f.loop.read('retrieval', f.repo.summed), 'not-independent');
  assert.equal(f.loop.follow(), null);
  assert.equal(f.store.read('retrieval', f.repo.summed), null);
});

test('a rollback that cannot switch the store off moves nothing', (t) => {
  const f = fixture(t);
  const root = f.memory.active();
  const sum = f.admit(f.first);
  const one = f.promote([sum.entry], f.repo.summed, ['task-0']);
  const installed = f.loop.install(f.sign(null));
  mkdirSync(join(f.dir, 'generation.lock'));
  rejects(() => f.loop.rollback(root.digest), 'store-busy');
  assert.equal(f.memory.active().digest, one.digest);
  assert.deepEqual(f.loop.read('retrieval', f.repo.summed).evidence, [sum.record]);
  rmSync(join(f.dir, 'generation.lock'), { recursive: true });
  // An invalid target leaves the installed package readable.
  assert.equal(f.loop.rollback('0'.repeat(64)).code, 'invalid-rollback');
  assert.equal(f.loop.follow(), installed.digest);
  assert.deepEqual(f.loop.rollback(root.digest), { ok: true, installed: null });
  assert.equal(f.store.read('retrieval', f.repo.summed), null);
});

test('follow() names only a package that can be read, and a new loop keeps a valid one', (t) => {
  const f = fixture(t);
  const sum = f.admit(f.first);
  f.promote([sum.entry], f.repo.summed, ['task-0']);
  const { digest: installed } = f.loop.install(f.sign(null));
  const later = new LearningLoop({ memory: f.memory, store: f.store });
  assert.equal(later.follow(), installed);
  assert.deepEqual(later.read('retrieval', f.repo.summed).evidence, [sum.record]);
  // An admitted repair that was never promoted is revoked: same memory generation, new epoch.
  const area = f.admit(f.second);
  f.clock('2026-12-20T12:11:00Z');
  f.revoke(area.decision);
  rejects(() => f.loop.read('retrieval', f.repo.summed), 'stale-epoch');
  assert.equal(f.loop.follow(), null);
});
