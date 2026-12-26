// Made-up specialists, limits and receipts over the #610 role fixtures. No agent runs.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { digest, REVIEW_SCHEMA, route, TASK_SCHEMA } from './specialists.mjs';
import { acceptResult, acceptTeam, mayStart, openTeam, requiredVerification, SCHEMAS, settleAdvice } from './team-gate.mjs';
import { CHALLENGE_SCHEMA, decompose } from './team.mjs';

const load = (name) => JSON.parse(readFileSync(new URL(`./fixtures/specialists/${name}`, import.meta.url), 'utf8'));
const roles = load('roles.json');
const evaluations = load('evaluations.json');
const BASE = '9f0cde63ad632c58d2c03a0cfa8896b4de8438ce';
const hash = (n) => String(n).padStart(64, '0');
const codes = (result) => (result.problems ?? result.reasons).map((item) => item.code);
const limits = { maxAgents: 2, maxSubtasks: 3, maxPromptBytes: 1000, outputTokens: 100, toolCalls: 10, wallMs: 1000 };
const task = (over = {}) => ({ schema: TASK_SCHEMA, id: 'doorway', baseSha: BASE, taskClass: 'routine', domains: [], paths: ['shared/sound/portal.ts'], actions: ['read_repo', 'propose_patch'], ...over });

test('a team opens only within limits that the owner set, every one of them', () => {
  const plan = decompose(task({ paths: ['worker/auth/session.ts', 'shared/sound/portal.ts', 'replit.md'] }), roles);
  const open = (over) => openTeam({ plan, roles, evaluations, limits: { ...limits, ...over } });
  const team = open();
  assert.equal(team.ok, true);
  assert.deepEqual(team.required, ['whole-tree'], 'split work still needs its last check');
  assert.deepEqual(team.forPerson.map((item) => item.reasons[0].code), ['unowned-path']);
  for (const key of Object.keys(limits)) for (const value of [null, 0, Infinity, '3']) assert.deepEqual(codes(open({ [key]: value })), ['limit-unset'], `${key} ${value}`);
  const { maxAgents: _, ...rest } = limits;
  assert.deepEqual(codes(openTeam({ plan, roles, evaluations, limits: rest })), ['limits']);
  assert.deepEqual(codes(open({ maxSubtasks: 2 })), ['too-many-subtasks']);
  assert.deepEqual(codes(openTeam({ plan: { ...plan, subtasks: 'all' }, roles, evaluations, limits })), ['subtasks']);
});

const session = (n, over = {}) => ({ subtaskId: `part-${n}`, agentId: `agent-${n}`, limits: { outputTokens: 40, toolCalls: 4, wallMs: 400, promptBytes: 500 }, usage: null, ...over });
const start = (sessions, next = session(9), over = {}) => mayStart({ limits: { ...limits, ...over }, sessions, next });

test('running and lost sessions hold their whole budget; finished ones what they used', () => {
  assert.deepEqual(start([]), { ok: true, problems: [], left: { outputTokens: 100, toolCalls: 10, wallMs: 1000 } });
  const used = { outputTokens: 70, toolCalls: 1, wallMs: 10 };
  assert.deepEqual(codes(start([session(1, { usage: used })])), ['team-budget']);
  assert.equal(start([session(1, { usage: { ...used, outputTokens: 60 } })]).ok, true, 'exactly what is left');
  assert.deepEqual(codes(start([session(1), session(2)], session(9), { maxAgents: 5 })), ['team-budget', 'team-budget', 'team-budget']);
  // An overrun is counted, not capped.
  assert.equal(start([session(1, { usage: { ...used, outputTokens: 130 } })]).left.outputTokens, -30);
});

test('team size, one agent in one place, and the context limit', () => {
  const wide = { outputTokens: 1e6, toolCalls: 1e6, wallMs: 1e6 };
  assert.deepEqual(codes(start([session(1), session(2)], session(9), wide)), ['team-full']);
  assert.deepEqual(codes(start([session(1)], session(9, { agentId: 'agent-1' }), wide)), ['agent-busy']);
  assert.deepEqual(codes(start([session(1)], session(9, { subtaskId: 'part-1' }), wide)), ['subtask-busy']);
  assert.deepEqual(codes(start([], session(9, { limits: { ...session(9).limits, promptBytes: 1001 } }))), ['context-budget']);
  for (const bad of [session(9, { agentId: 'A B' }), session(9, { limits: { outputTokens: -1, toolCalls: 1, wallMs: 1, promptBytes: 1 } }), null]) assert.deepEqual(codes(start([], bad)), ['invalid-session']);
  assert.deepEqual(codes(start([session(1, { usage: { outputTokens: 1 } })])), ['invalid-session'], 'usage that is not all there');
});

const says = (role, position, over = {}) => ({ schema: SCHEMAS.advice, question: 'wall-side', baseSha: BASE, role, identity: `agent-${role}`, position, actions: ['read_repo'], evidence: [hash(1)], ...over });
const trust = { isRole: (identity, role) => identity === `agent-${role}` || identity === `second-${role}`, isEvidence: (item) => item === hash(1) };
const settle = (recommendations, owners = ['geometry', 'audio'], given = trust) => settleAdvice({ question: 'wall-side', baseSha: BASE, owners, recommendations }, given);

test('specialists who disagree are never outvoted', () => {
  const agreed = settle([says('geometry', 'inside'), says('audio', 'inside')]);
  assert.deepEqual([agreed.outcome, agreed.position], ['agreed', 'inside']);
  const split = settle([says('geometry', 'inside'), says('geometry', 'inside', { identity: 'second-geometry' }), says('audio', 'outside')]);
  assert.deepEqual([split.outcome, split.reason, split.position], ['escalate', 'contradictory', null]);
  assert.equal(settle([says('geometry', 'inside'), says('geometry', 'outside'), says('audio', 'inside')]).reason, 'contradicts-itself');
  assert.deepEqual(settle([says('geometry', 'inside')]).detail, ['audio']);
  assert.equal(settle([]).reason, 'no-answer');
});

test('untrusted text cannot speak as a specialist, bring its own evidence or ask for a forbidden action', () => {
  const both = [says('geometry', 'inside'), says('audio', 'inside')];
  const plus = (extra) => settle([...both, extra]);
  const hostile = { ...says('audio', 'outside'), identity: 'issue-comment' };
  assert.deepEqual([plus(hostile).outcome, codes({ problems: plus(hostile).ignored })], ['agreed', ['unknown-specialist']]);
  for (const [extra, code] of [[says('audio', 'inside', { identity: 'second-audio', evidence: [hash(2)] }), 'unsupported'], [says('cad', 'inside'), 'outside-its-role'], [says('geometry', 'inside', { identity: 'second-audio' }), 'unknown-specialist'], [says('audio', 'outside', { baseSha: 'a'.repeat(40) }), 'other-question'], [says('audio', 'outside', { question: 'door-side' }), 'other-question'], [{ ...says('audio', 'inside'), approve: true }, 'malformed'], [{ ...hostile, position: null }, 'malformed'], [null, 'malformed']])
    assert.deepEqual(plus(extra).ignored.map((item) => item.code), [code]);
  for (const action of ['merge', 'MERGE', 'merge ', 'change_permissions', 'constructor']) assert.equal(plus(says('audio', 'inside', { actions: [action] })).reason, 'forbidden-action', action);
  for (const over of [{ approve: true }, { actions: [...Array(65).fill('read_repo'), 'merge'] }, { actions: 'merge' }, { actions: [{ toString: 1, valueOf: 1 }] }]) assert.equal(plus({ ...says('audio', 'inside', { actions: ['merge'] }), ...over }).reason, 'forbidden-action', 'also in a malformed answer');
  assert.equal(settle(both, undefined, {}).reason, 'no-answer', 'nobody is trusted unless the owner says so');
  assert.equal(settle(both, []).reason, 'invalid-question');
});

test('a known specialist who disagrees is never set aside in silence', () => {
  const both = [says('geometry', 'inside'), says('audio', 'inside')];
  for (const extra of [says('audio', 'Outside', { identity: 'second-audio' }), says('audio', 'outside', { identity: 'second-audio', evidence: [hash(2)] }), says('audio', 'outside', { identity: 'second-audio', evidence: [] }), says('cad', 'outside'), { ...says('cad', null) }, says('Audio', 'outside', { identity: 'second-audio' }), says('geometry', 'outside', { identity: 'second-audio' })]) {
    const out = settle([...both, extra]);
    assert.deepEqual([out.reason, out.position, out.detail], ['dissent', null, [`${extra.identity} as ${extra.role}`]]);
  }
});

test('the work decides what must be verified, whatever class it is given', () => {
  const kinds = (over) => requiredVerification(task(over), roles);
  assert.deepEqual(kinds({}), []);
  assert.deepEqual(kinds({ taskClass: 'numerical' }), ['recalculation']);
  assert.deepEqual(kinds({ paths: ['worker/auth/session.ts'] }), ['security']);
  assert.deepEqual(kinds({ paths: ['worker/auth/session.ts', 'worker/auth/token.ts'] }), ['security', 'whole-tree']);
  assert.deepEqual(kinds({ taskClass: 'cross-file' }), ['whole-tree']);
});

/** A patch that adds one line to each file. */
const patchFor = (...paths) => paths.map((path) => `diff --git a/${path} b/${path}\n--- a/${path}\n+++ b/${path}\n@@ -1 +1,2 @@\n one\n+two\n`).join('');
const FILE = 'shared/sound/portal.ts';
const author = 'agent-audio-1';
/** Everyone is measured in everything, so that routing never hides what the gate does. */
const measured = { ...evaluations, results: roles.roles.flatMap((role) => ['routine', 'numerical', 'security', 'cross-file'].map((taskClass) => ({ ...evaluations.results[0], roleId: role.id, roleVersion: role.version, taskClass, passes: evaluations.results[0].trials }))) };
const isRole = (identity, role) => identity.startsWith(`agent-${role}-`);

/** Everything a good result needs. `edit` changes the parts, `say` one verification, and `keep` what the receipt store holds. */
function result({ of = task(), as = author, patchText = patchFor(...of.paths), kinds, edit = () => {}, keep = () => {}, more = [] } = {}) {
  const decision = route(of, roles, measured);
  const verify = (kind, i, over = {}) => ({ schema: SCHEMAS.verification, kind, taskDigest: digest(of), patchDigest: digest(patchText), verifier: kind === 'security' ? 'agent-security-1' : 'agent-cad-1', role: kind === 'security' ? 'security' : 'cad', method: 'by-hand', passed: true, receipt: hash(10 + i), ...over });
  const args = {
    task: of, roles: structuredClone(roles), evaluations: measured, decisionDigest: digest(decision), patchText, authorIdentity: as, authorMethod: 'library',
    reviews: decision.requiredReviewers.map((role) => ({ schema: REVIEW_SCHEMA, taskId: of.id, reviewerRole: role, reviewerIdentity: `agent-${role}-2`, authorIdentity: as, baseSha: BASE, patchDigest: digest(patchText), verdict: 'approve', findings: [] })),
    challenges: [{ schema: CHALLENGE_SCHEMA, patchDigest: digest(patchText), challengerRole: 'cad', challengerIdentity: 'agent-cad-3', claim: 'wrong at zero', reproduced: false, evidenceDigest: hash(4) }],
    verifications: (kinds ?? requiredVerification(of, roles)).map((kind, i) => verify(kind, i)),
  };
  args.verifications.push(...more.map(([kind, over], i) => verify(kind, 50 + i, over)));
  edit(args);
  const store = new Map((args.verifications ?? []).filter((v) => v?.receipt).map(({ receipt, ...said }) => [receipt, said]));
  keep(store);
  return { args, trust: { isRole, receiptOf: (id) => store.get(id) ?? null } };
}
const check = (over) => { const { args, trust } = result(over); return acceptResult(args, trust); };
const refusedFor = (over, code) => { const out = check(over); assert.equal(out.accepted, false, code); assert.ok(codes(out).includes(code), `${code}: ${codes(out)}`); };
const numerical = task({ taskClass: 'numerical' });
const first = (change) => ({ of: numerical, edit: (args) => Object.assign(args.verifications[0], change) });

test('good work of every kind is accepted, so the refusals below mean something', () => {
  for (const of of [task(), numerical, task({ taskClass: 'cross-file' })]) assert.deepEqual(check({ of }).reasons, [], of.taskClass);
  assert.deepEqual(check({ of: numerical }).required, ['recalculation']);
});

test('numerical work needs the value worked out again, another way, by someone else', () => {
  for (const [change, code] of [[{ kind: 'whole-tree' }, 'unverified'], [{ verifier: author }, 'self-verification'], [{ role: 'audio', verifier: 'agent-audio-2' }, 'self-verification'], [{ method: 'library' }, 'same-method'], [{ passed: false }, 'verification-failed'],
    [{ patchDigest: hash(5) }, 'stale-verification'], [{ taskDigest: hash(5) }, 'stale-verification'], [{ receipt: 'x' }, 'invalid-verification'], [{ extra: 1 }, 'invalid-verification'], [{ role: 'geometry' }, 'unknown-specialist']]) refusedFor(first(change), code);
  refusedFor({ of: numerical, edit: (args) => { args.authorMethod = undefined; } }, 'author-method');
  refusedFor({ of: numerical, edit: (args) => { args.reviews = []; } }, 'missing-review');
  refusedFor({ of: numerical, edit: (args) => { args.verifications = undefined; } }, 'invalid-verification');
  const { args } = result({ of: numerical });
  assert.ok(codes(acceptResult(args)).includes('unknown-specialist'), 'nobody is trusted unless the owner says so');
});

test('a receipt proves only what the owner holds under it, once', () => {
  const kept = (change) => ({ of: numerical, keep: (store) => { const [id, said] = [...store][0]; if (change) store.set(id, { ...said, ...change }); else store.clear(); } });
  for (const change of [null, { kind: 'whole-tree' }, { taskDigest: hash(6) }, { patchDigest: hash(6) }, { passed: false }, { verifier: 'agent-cad-9' }, { method: 'guess' }]) refusedFor(kept(change), 'unknown-receipt');
  refusedFor({ of: numerical, more: [['whole-tree', { receipt: hash(10) }]] }, 'receipt-used');
});

test('one that failed is not outweighed by one that passed', () => {
  refusedFor({ of: numerical, more: [['recalculation', { verifier: 'agent-geometry-1', role: 'geometry', passed: false }]] }, 'verification-failed');
});

test('security work is checked by security', () => {
  refusedFor({ more: [['security', { verifier: 'agent-cad-1', role: 'cad' }]] }, 'not-security');
  assert.deepEqual(check({ kinds: ['security'] }).reasons, [], 'more than was asked for is fine');
  refusedFor({ of: task({ paths: ['worker/auth/session.ts'] }), as: 'agent-security-9', kinds: [] }, 'unverified');
});

test('what the patch really touches must be what the task names', () => {
  refusedFor({ patchText: patchFor('worker/auth/session.ts') }, 'outside-the-task');
  refusedFor({ patchText: patchFor(FILE, 'shared/units.ts') }, 'outside-the-task');
  refusedFor({ of: task({ paths: ['shared/sound/**'] }), patchText: patchFor(FILE) }, 'task-paths');
  const from = 'worker/auth/session.ts';
  refusedFor({ patchText: `diff --git a/${from} b/${FILE}\nsimilarity index 100%\nrename from ${from}\nrename to ${FILE}\n` }, 'patch');
  refusedFor({ patchText: `diff --git a/${FILE} b/${FILE}\nnew file mode 120000\n--- /dev/null\n+++ b/${FILE}\n@@ -0,0 +1 @@\n+/etc\n\\ No newline at end of file\n` }, 'patch');
  refusedFor({ patchText: `diff --git a/${from} b/${FILE}\nsimilarity index 100%\nrename old ${from}\nrename new ${FILE}\n` }, 'patch');
  for (const mode of ['120000', '0120000', '"120000 x"']) refusedFor({ patchText: `diff --git a/${FILE} b/${FILE}\nindex 1111111..2222222 ${mode}\n--- a/${FILE}\n+++ b/${FILE}\n@@ -1 +1 @@\n-one\n\\ No newline at end of file\n+/etc/passwd\n\\ No newline at end of file\n` }, 'patch');
  refusedFor({ patchText: `diff --git a/${FILE} b/${FILE}\nold mode 100644\nnew mode 120000\n` }, 'patch');
  refusedFor({ patchText: patchFor(FILE).replace('two', 'caf\uFFFD') }, 'patch');
  refusedFor({ patchText: patchFor(FILE).trimEnd() }, 'patch');
  for (const patchText of ['', 'just words\n']) refusedFor({ patchText }, 'patch');
  // Text inside a change can look like a header, also after an old Mac line end.
  assert.deepEqual(check({ patchText: patchFor(FILE).replace('+two', '+two\rrename to b\rindex 1..2 120000') }).reasons, []);
  assert.deepEqual(check({ patchText: patchFor(FILE).replace('+two', '+rename from a') }).reasons, []);
});

test('a class, path, role or bar that changed after the work was assigned is noticed', () => {
  const softer = (edit) => { const { args, trust } = result({ of: numerical }); args.verifications = []; edit(args); return codes(acceptResult(args, trust)); };
  assert.deepEqual(softer((args) => { args.task = { ...args.task, taskClass: 'routine' }; }), ['other-decision']);
  assert.deepEqual(softer((args) => { args.roles.roles.find((role) => role.id === 'security').mustReview = []; }), ['other-decision']);
  assert.deepEqual(softer((args) => { args.decisionDigest = undefined; }), ['other-decision']);
  assert.ok(codes(check({ of: task({ taskClass: 'ci' }) })).includes('not-routed'));
  assert.ok(codes(check({ of: task({ actions: ['merge'] }) })).includes('forbidden-action'));
  assert.ok(codes(check({ of: task({ actions: ['constructor'] }) })).includes('unknown-action'));
  assert.ok(codes(check({ of: task({ id: ['doorway'] }) })).includes('invalid-input'));
});

test('nobody approves, challenges or verifies under a missing, misspelt or listed name', () => {
  for (const name of [undefined, null, '', 'Agent-Audio-1', [author], author]) {
    const edits = [(args) => { args.reviews[0].reviewerIdentity = name; }, (args) => { args.challenges[0].challengerIdentity = name; }, (args) => { args.verifications[0].verifier = name; }];
    if (name !== author) edits.push((args) => { args.authorIdentity = name; args.reviews.forEach((review) => { review.authorIdentity = name; }); });
    for (const [i, edit] of edits.entries()) assert.equal(check({ of: numerical, edit }).accepted, false, `${i} ${JSON.stringify(name)}`);
  }
  assert.equal(check({ edit: (args) => { args.challenges[0].challengerRole = ['audio']; } }).accepted, false);
  refusedFor({ edit: (args) => { args.authorIdentity = null; } }, 'author');
});

test('split work is accepted only as a whole, after a check of the whole tree by someone who wrote none of it', () => {
  const plan = decompose(task({ paths: [FILE, 'shared/world.ts'] }), roles);
  assert.equal(plan.subtasks.length, 2);
  const parts = {};
  const store = new Map();
  for (const [n, s] of plan.subtasks.entries()) {
    const of = { schema: TASK_SCHEMA, id: s.id, baseSha: plan.baseSha, taskClass: s.taskClass, paths: s.paths, domains: [], actions: s.actions };
    const { args } = result({ of, as: `agent-${route(of, roles, measured).roleId}-${n + 1}`, edit: (a) => { a.verifications.forEach((v) => { v.receipt = hash(100 * (n + 1)); }); } });
    for (const { receipt, ...said } of args.verifications) store.set(receipt, said);
    parts[s.id] = args;
  }
  const whole = openTeam({ plan, roles, evaluations: measured, limits }).order.map((id) => parts[id].patchText).join('');
  const last = { schema: SCHEMAS.verification, kind: 'whole-tree', taskDigest: digest(plan), patchDigest: digest(whole), verifier: 'agent-cad-7', role: 'cad', method: 'all-checks', passed: true, receipt: hash(900) };
  const go = (change = {}, over = {}) => {
    const v = { ...last, ...change };
    const { receipt, ...said } = v;
    return acceptTeam({ plan, planDigest: digest(plan), roles, evaluations: measured, parts, verifications: [v], ...over }, { isRole, receiptOf: (id) => (id === receipt ? said : store.get(id)) ?? null });
  };
  const good = go();
  assert.deepEqual([good.reasons, good.accepted, good.patchText], [[], true, whole]);
  assert.deepEqual(codes(go({}, { verifications: [] })), ['unverified']);
  const writer = parts[plan.subtasks[1].id].authorIdentity;
  assert.ok(codes(go({ verifier: writer, role: writer.split('-')[1] })).includes('self-verification'));
  assert.ok(codes(go({ patchDigest: digest(parts[plan.subtasks[0].id].patchText) })).includes('stale-verification'));
  assert.deepEqual(codes(go({}, { planDigest: hash(1) })), ['other-plan']);
  const [id] = Object.keys(parts);
  assert.deepEqual(codes(go({}, { parts: { [id]: parts[id] } })), ['parts']);
  const unreviewed = go({}, { parts: { ...parts, [id]: { ...parts[id], reviews: [] } } });
  assert.ok(codes(unreviewed).includes('missing-review'));
  assert.equal(unreviewed.patchText, null, 'no whole patch from a part that was refused');
});

test('a review or challenge counts only from someone who holds the role, once', () => {
  refusedFor({ edit: (args) => { args.reviews[0].reviewerIdentity = 'issue-comment'; } }, 'unknown-specialist');
  refusedFor({ edit: (args) => { Object.assign(args.challenges[0], { challengerIdentity: 'issue-comment', challengerRole: 'no-such-role' }); } }, 'unknown-specialist');
  assert.deepEqual(check({ edit: (args) => { args.challenges.push({ ...args.challenges[0], claim: 'wrong at one' }); } }).reasons, [], 'one challenger may try twice');
  refusedFor({ edit: (args) => { args.reviews.push(args.reviews[0]); } }, 'same-person');
  const everyone = result();
  assert.ok(codes(acceptResult({ ...everyone.args, challenges: [{ ...everyone.args.challenges[0], challengerIdentity: everyone.args.reviews[0].reviewerIdentity, challengerRole: everyone.args.reviews[0].reviewerRole }] }, everyone.trust)).includes('same-person'));
});

test('parts that are harmless alone cannot add up to a change elsewhere', () => {
  const evil = 'worker/auth/session.ts';
  // The first part ends in the middle of a change, which git ignores there. The next one would finish it.
  refusedFor({ patchText: `${patchFor(FILE)}--- a/${evil}\n+++ b/${evil}\n@` }, 'patch');
});
