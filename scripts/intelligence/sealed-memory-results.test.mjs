// Sealed evaluation (#609) into the memory and curriculum loop (#612, #617).
// Every model output is synthetic: no model runs. Expected values are written by hand.
import assert from 'node:assert/strict';
import { createPrivateKey, createPublicKey } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { AdmissionAuthority, MemoryStore, requestReview } from './admission.mjs';
import { encodePublicKey } from './authority.mjs';
import { buildGeneration } from './memory.mjs';
import { recordDigest, repairId } from './schemas.mjs';
import { SCHEMA, ScoreRefused, digest } from './sealed-eval.mjs';
import { memoryCorpus, sealedMemoryReceipt } from './sealed-memory-results.mjs';
import { VerifiedMemory } from './verified-memory.mjs';

const repository = 'Scenographist/scenographist';
const before = 'b'.repeat(40);
const after = 'a'.repeat(40);
const reviewer = { role: 'reviewer', principal: 'reviewer-local' };
const producer = { role: 'producer', principal: 'producer-local' };
const key = (seed) => createPrivateKey({ key: Buffer.concat([Buffer.from('302e020100300506032b657004220420', 'hex'), Buffer.alloc(32, seed)]), format: 'der', type: 'pkcs8' });
const reviewerKey = key(7);
const publicKeys = [[reviewer, reviewerKey], [producer, key(8)]].map(([actor, privateKey]) => ({
  keyId: actor.principal, identity: actor.role, algorithm: 'Ed25519', status: 'active', publicKey: encodePublicKey(createPublicKey(privateKey)),
}));
const curriculum = JSON.parse(readFileSync(new URL('./fixtures/curriculum/curriculum.json', import.meta.url), 'utf8'));
const tasks = Array.from({ length: 6 }, (_, i) => ({ id: `task-${i}`, capability: 'openings', level: 1, introducedRound: 10 }));
const answer = (id) => `opening schedule ${id}`;
const shared = [{ id: 'handbook', text: 'Measure the clear opening, not the frame.' }];

const suite = { schema: SCHEMA, kind: 'suite', id: 'memory-fixture', startSha: after, tasks: tasks.map(({ id }) => ({ id, prompt: `Which record covers ${id}?`, oracle: 'exact' })) };
const oracleFor = (s, answers = Object.fromEntries(tasks.map(({ id }) => [id, answer(id)]))) => ({ schema: SCHEMA, kind: 'oracle', suiteDigest: digest(s), canary: `SCENO-CANARY-${'0'.repeat(32)}`, answers });
const oracle = oracleFor(suite);
const planFor = (s) => ({
  schema: SCHEMA, kind: 'plan', suiteDigest: digest(s), startSha: s.startSha, model: { id: 'fixture', digest: 'c'.repeat(64), generation: null }, runtime: { name: 'fixture', version: '1' },
  seed: 7, budgets: { maxOutputTokens: 100, maxWallMs: 1000, maxToolCalls: 0 }, arms: ['baseline', 'retrieval'],
});
const plan = planFor(suite);

/** A synthetic retrieval run that answers every task except those in `wrong`. */
function runFor(corpus, { wrong = [], producedBy = 'runner-local', edit = (r) => r, under = plan } = {}) {
  return edit({
    schema: SCHEMA, kind: 'run', planDigest: digest(under), arm: 'retrieval', producedBy,
    startSha: under.startSha, model: under.model, runtime: under.runtime, seed: under.seed, budgets: under.budgets, corpusDigest: digest(corpus),
    results: tasks.map(({ id }) => ({ taskId: id, output: wrong.includes(id) ? 'not found' : answer(id), usage: { outputTokens: 5, wallMs: 10, toolCalls: 0 } })),
  });
}

function fixture() {
  const authority = new AdmissionAuthority({ store: new MemoryStore(), publicKeys });
  const qualified = new Map();
  const evaluations = new Map();
  const memory = new VerifiedMemory({
    authority, qualificationOf: (d) => qualified.get(d), evaluationOf: (d) => evaluations.get(d), repository, baselineSha: before, tasks, curriculum,
  });
  const patchSha256 = 'c'.repeat(64);
  const fingerprint = `f_${'e'.repeat(32)}`;
  const assertion = `a_${'1'.repeat(32)}`;
  const repair = {
    schema: 'sceno.intelligence.repair/v1', repository, testedSha: after, run: null, status: 'verified', id: repairId({ fingerprint, beforeSha: before, testedSha: after, patchSha256 }),
    failure: { fingerprint, beforeSha: before, assertions: [assertion], evidence: ['2'.repeat(64)] }, fix: { commits: [after], patchSha256 },
    verification: { passed: [assertion], failed: [], evidence: ['3'.repeat(64)] }, recordedAt: '2026-12-20T09:00:00Z',
  };
  const body = {
    schema: 'sceno.intelligence.repair-qualification/v1', status: 'verified', reason: 'synthetic fixture', record: repair, fingerprint, beforeSha: before, afterSha: after, patchSha256,
    reproduction: { workflow: { runId: 1001 } }, regression: { workflow: { runId: 1002 } },
  };
  const qualification = recordDigest(body);
  qualified.set(qualification, { verifier: 'regression-local', sourceTasks: [] });
  const pending = requestReview({ repository, testedSha: after, subject: { kind: 'repair', digest: recordDigest(repair) }, producer, at: '2026-12-20T10:00:00Z' });
  authority.submit(pending);
  const admission = authority.decide(pending.id, recordDigest(pending), {
    decision: 'approved', reviewer, rights: { 'repair-guidance': 'granted', evaluation: 'granted', retrieval: 'denied', training: 'denied' },
    killSwitchEngaged: false, at: '2026-12-20T11:00:00Z', keyId: reviewer.principal, privateKey: reviewerKey,
  });
  const { entry } = memory.admit({ ...body, digest: qualification }, admission.id);
  const root = memory.active();
  const child = buildGeneration({ parent: root.digest, round: 1, baseSha: after, entries: [entry] }).generation;
  const measured = (generation, options) => {
    const corpus = memoryCorpus(generation, [entry], shared);
    return { generation, corpus, run: runFor(corpus, options) };
  };
  const input = (purpose, runs) => ({ repository, admissionEpoch: authority.epoch(), purpose, tasks, suite, oracle, plan, scorer: 'scorer-local', runs });
  const publish = (purpose, runs) => {
    const made = sealedMemoryReceipt(input(purpose, runs));
    evaluations.set(made.digest, made.receipt);
    return made;
  };
  return { memory, authority, entry, root, child, measured, input, publish };
}
const refused = (fn, pattern) => assert.throws(fn, (e) => e instanceof ScoreRefused && e.problems.some((p) => pattern.test(p)), `expected a refusal matching ${pattern}`);

test('sealed runs promote a better generation, then measure and compare it', () => {
  const { memory, root, child, measured, publish } = fixture();
  const made = publish('promotion', [measured(root, { wrong: ['task-0', 'task-1'] }), measured(child)]);
  assert.equal(made.receipt.results.length, 12);
  assert.deepEqual(made.receipt.results.filter((r) => !r.passed).map((r) => [r.generation, r.task, r.score]), [[root.digest, 'task-0', 0], [root.digest, 'task-1', 0]]);
  assert.equal(made.provenance.receiptDigest, made.digest);
  assert.deepEqual(made.provenance.runs.map((r) => r.producedBy), ['runner-local', 'runner-local']);
  assert.equal(memory.promote(child, made.digest).ok, true);
  assert.equal(memory.active().digest, child.digest);

  // Four of six is under the 0.75 mastery threshold: a gap naming the two failures.
  const gap = memory.assess(publish('curriculum', [measured(child, { wrong: ['task-2', 'task-3'] })]).digest);
  assert.deepEqual(gap.requests.find((r) => r.kind === 'research').evidence, ['task-2', 'task-3']);
  const mastered = memory.assess(publish('curriculum', [measured(child)]).digest);
  assert.equal(mastered.progression.state.openings, 1);
  const { report } = memory.compare(root.digest, publish('comparison', [measured(root, { wrong: ['task-0'] }), measured(child, { wrong: ['task-5'] })]).digest);
  assert.deepEqual([report.improved, report.regressed], [['task-0'], ['task-5']]);
});

test('a worse generation is not promoted on sealed evidence', () => {
  const { memory, root, child, measured, publish } = fixture();
  const result = memory.promote(child, publish('promotion', [measured(root), measured(child, { wrong: ['task-0'] })]).digest);
  assert.equal(result.code, 'not-promoted');
  assert.equal(result.decision.outcome, 'reject');
  assert.equal(memory.active().digest, root.digest);
});

test('a receipt is for one purpose, one epoch and one task catalogue', () => {
  const { memory, root, child, measured, publish, input } = fixture();
  const runs = [measured(root, { wrong: ['task-0'] }), measured(child)];
  assert.equal(memory.promote(child, publish('comparison', runs).digest).code, 'untrusted-evaluation');
  for (const change of [{ admissionEpoch: 999 }, { tasks: [...tasks, { ...tasks[0], id: 'task-extra' }] }]) {
    const f = fixture();
    const made = sealedMemoryReceipt({ ...input('promotion', runs), ...change });
    assert.equal(f.memory.promote(f.child, made.digest).code, 'untrusted-evaluation');
  }
  assert.equal(memory.promote(child, publish('promotion', runs).digest).ok, true);
});

test('the run must have read exactly the generation it is said to measure', () => {
  const { entry, root, child, measured, input } = fixture();
  const good = measured(child);
  const parent = measured(root);
  const promote = (run) => () => sealedMemoryReceipt(input('promotion', [parent, run]));
  // The parent's run, presented as the candidate's.
  refused(promote({ ...parent, generation: child }), /does not hold exactly its entries/);
  // The candidate's knowledge given to the reference.
  refused(() => sealedMemoryReceipt(input('promotion', [{ ...good, generation: root }, good])), /does not hold exactly its entries/);
  const rewritten = { ...good.corpus, docs: good.corpus.docs.map((d) => (d.id === entry.id ? { ...d, text: `${d.text} hint` } : d)) };
  refused(promote({ generation: child, corpus: rewritten, run: runFor(rewritten) }), /is not that entry/);
  refused(promote({ ...good, corpus: parent.corpus }), /corpus digest does not match/);
  const extra = memoryCorpus(child, [entry], [...shared, { id: 'extra', text: 'More help for one side only.' }]);
  refused(promote({ generation: child, corpus: extra, run: runFor(extra) }), /different shared documents/);
  refused(promote({ ...good, run: { ...good.run, arm: 'baseline', corpusDigest: null } }), /only a retrieval run/);
  refused(() => memoryCorpus(child, []), /was not given/);
  refused(() => memoryCorpus(root, [], [{ id: 'd'.repeat(64), text: 'x' }]), /entry/);
});

test('contaminated, unchecked, incomplete and self-scored runs give no receipt', () => {
  const { root, child, measured, input } = fixture();
  const parent = measured(root);
  const promote = (run, change = {}) => () => sealedMemoryReceipt({ ...input('promotion', [parent, run]), ...change });
  refused(promote(measured(child, { producedBy: 'scorer-local' })), /scoring must be independent/);
  refused(promote(measured(child, { edit: (r) => ({ ...r, results: r.results.slice(1) }) })), /no result for task-0/);
  refused(promote(measured(child, { edit: (r) => ({ ...r, results: [...r.results, { ...r.results[0], taskId: 'other' }] }) })), /outside the suite/);
  refused(promote(measured(child, { edit: (r) => ({ ...r, results: r.results.map((x, i) => (i ? x : { ...x, output: oracle.canary })) }) })), /contaminated \(task-0\)/);
  refused(promote(measured(child, { edit: (r) => ({ ...r, seed: 8 }) })), /seed differs/);

  // The answer sits in a document both generations read.
  const leaky = [{ id: 'notes', text: `Use ${answer('task-3')} here.` }];
  const leaked = [root, child].map((generation) => { const corpus = memoryCorpus(generation, generation === root ? [] : [JSON.parse(measured(child).corpus.docs[1].text)], leaky); return { generation, corpus, run: runFor(corpus) }; });
  refused(() => sealedMemoryReceipt(input('promotion', leaked)), /contaminated \(task-3\)/);

  const brief = oracleFor(suite, { ...oracle.answers, 'task-4': 'yes' });
  refused(promote(measured(child), { oracle: brief }), /too short to check for leaks \(task-4\)/);
});

test('an over-budget answer counts as a failure, whatever it says', () => {
  const { child, measured, publish } = fixture();
  const slow = (r) => ({ ...r, results: r.results.map((x, i) => (i ? x : { ...x, usage: { ...x.usage, wallMs: 1001 } })) });
  assert.deepEqual(publish('curriculum', [measured(child, { edit: slow })]).receipt.results[0], { generation: child.digest, task: 'task-0', passed: false, score: 0 });
});

test('wrong counts, repeated generations and tasks outside the catalogue are refused', () => {
  const { root, child, measured, input } = fixture();
  const [a, b] = [measured(root), measured(child)];
  refused(() => sealedMemoryReceipt(input('promotion', [b])), /needs 2 to 3 generations/);
  refused(() => sealedMemoryReceipt(input('curriculum', [a, b])), /needs 1 generations/);
  refused(() => sealedMemoryReceipt(input('comparison', [b, b])), /measured twice/);
  refused(() => sealedMemoryReceipt(input('constructor', [b])), /purpose/);
  refused(() => sealedMemoryReceipt(input('promotion', [a, { ...b, generation: { ...child, round: 2 } }])), /does not match its digest/);
  refused(() => sealedMemoryReceipt({ ...input('comparison', [a, b]), tasks: tasks.slice(1) }), /outside the catalogue: task-0/);
});

test('the same inputs give the same receipt, in either run order', () => {
  const { root, child, measured, input } = fixture();
  const runs = [measured(root), measured(child)];
  const made = sealedMemoryReceipt(input('comparison', runs));
  assert.deepEqual(sealedMemoryReceipt(input('comparison', [...runs].reverse())), made);
  assert.equal(recordDigest(made.receipt), made.digest);
});
