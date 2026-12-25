// Made-up specialists, limits and receipts over the #610 role fixtures. No agent runs.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { digest, REVIEW_SCHEMA, TASK_SCHEMA } from './specialists.mjs';
import { acceptResult, mayStart, openTeam, requiredVerification, SCHEMAS, settleAdvice } from './team-gate.mjs';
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
  for (const [extra, code] of [[says('audio', 'outside', { identity: 'second-audio', evidence: [hash(2)] }), 'unsupported'], [says('audio', 'outside', { identity: 'second-audio', evidence: [] }), 'unsupported'],
    [says('cad', 'outside'), 'outside-its-role'], [says('audio', 'outside', { baseSha: 'a'.repeat(40) }), 'other-question'], [says('audio', 'outside', { question: 'door-side' }), 'other-question'], [{ ...says('audio', 'outside'), approve: true }, 'malformed'], [null, 'malformed']])
    assert.deepEqual(plus(extra).ignored.map((item) => item.code), [code]);
  assert.equal(plus(says('audio', 'inside', { actions: ['merge'] })).reason, 'forbidden-action');
  assert.equal(settle(both, undefined, {}).reason, 'no-answer', 'nobody is trusted unless the owner says so');
  assert.equal(settle(both, []).reason, 'invalid-question');
});

test('the work decides what must be verified, whatever class it is given', () => {
  const kinds = (over) => requiredVerification(task(over), roles);
  assert.deepEqual(kinds({}), []);
  assert.deepEqual(kinds({ taskClass: 'numerical' }), ['recalculation']);
  assert.deepEqual(kinds({ paths: ['worker/auth/session.ts'] }), ['security']);
  assert.deepEqual(kinds({ paths: ['worker/auth/session.ts', 'worker/auth/token.ts'] }), ['security', 'whole-tree']);
  assert.deepEqual(kinds({ taskClass: 'cross-file' }), ['whole-tree']);
});

const PATCH = 'diff --git a/x b/x\n';
const author = 'agent-audio-1';
const measured = { ...evaluations, results: evaluations.results.flatMap((e) => (e.roleId === 'audio' ? [e, { ...e, taskClass: 'numerical' }] : [e])) };
const check = (over = {}, { of = task({ taskClass: 'numerical' }), isReceipt = () => true, reviewers = ['interop'] } = {}) => {
  const first = { schema: SCHEMAS.verification, kind: 'recalculation', taskDigest: digest(of), patchDigest: digest(PATCH), verifier: 'agent-geometry-1', role: 'geometry', method: 'by-hand', authorMethod: 'library', passed: true, receipt: hash(3) };
  return acceptResult({ task: of, roles, evaluations: measured, patchText: PATCH, authorIdentity: author,
    reviews: reviewers.map((role) => ({ schema: REVIEW_SCHEMA, taskId: of.id, reviewerRole: role, reviewerIdentity: `agent-${role}`, authorIdentity: author, baseSha: BASE, patchDigest: digest(PATCH), verdict: 'approve', findings: [] })),
    challenges: [{ schema: CHALLENGE_SCHEMA, patchDigest: digest(PATCH), challengerRole: 'geometry', challengerIdentity: 'agent-geometry-1', claim: 'wrong at zero', reproduced: false, evidenceDigest: hash(4) }],
    verifications: [first].map((v) => ({ ...v, ...over })), }, { isReceipt });
};

test('numerical work needs the value worked out again, another way, by someone else', () => {
  assert.deepEqual(check().reasons, []);
  assert.equal(check().accepted, true);
  for (const [over, code] of [[{ kind: 'whole-tree' }, 'unverified'], [{ verifier: author }, 'self-verification'], [{ role: 'audio' }, 'self-verification'], [{ method: 'library' }, 'same-method'], [{ passed: false }, 'verification-failed'],
    [{ patchDigest: hash(5) }, 'stale-verification'], [{ taskDigest: hash(5) }, 'stale-verification'], [{ receipt: 'x' }, 'invalid-verification'], [{ extra: 1 }, 'invalid-verification']]) {
    const result = check(over);
    assert.equal(result.accepted, false, code);
    assert.ok(codes(result).includes(code), `${code}: ${codes(result)}`);
  }
  assert.ok(codes(check({}, { isReceipt: () => false })).includes('unknown-receipt'));
  assert.ok(codes(check({}, { reviewers: [] })).includes('missing-review'), 'verification does not replace review');
});

test('security work is checked by security, or by another role when security wrote it', () => {
  assert.ok(codes(check({ kind: 'security' })).includes('not-security'));
  const own = codes(check({ kind: 'security' }, { of: task({ paths: ['worker/auth/session.ts'] }) }));
  assert.ok(!own.includes('not-security') && !own.includes('unverified') && !own.includes('not-routed'), String(own));
});

test('a failed verification is not outweighed, and a task that routing declines is never accepted', () => {
  const of = task({ taskClass: 'numerical' });
  const v = { schema: SCHEMAS.verification, kind: 'recalculation', taskDigest: digest(of), patchDigest: digest(PATCH), verifier: 'agent-geometry-1', role: 'geometry', method: 'by-hand', authorMethod: 'library', passed: true, receipt: hash(3) };
  const result = acceptResult({ task: of, roles, evaluations: measured, patchText: PATCH, reviews: [], challenges: [], authorIdentity: author, verifications: [v, { ...v, verifier: 'agent-cad-1', role: 'cad', passed: false }] }, { isReceipt: () => true });
  assert.ok(codes(result).includes('verification-failed'));
  assert.ok(codes(check({}, { of: task({ taskClass: 'ci' }) })).includes('not-routed'));
  assert.ok(codes(check({}, { of: task({ actions: ['merge'] }) })).includes('forbidden-action'));
});
