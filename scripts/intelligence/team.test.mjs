// SCENO-INT-31 (#611). Run with `node --test scripts/intelligence/*.test.mjs`.
// Uses the #610 role and evaluation fixtures (fixture evaluations stand in for
// SCENO-INT-29, #609). No agent runs: every decision is computed from records.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { REVIEW_SCHEMA, TASK_SCHEMA, checkReviews, digest } from './specialists.mjs';
import {
  APPROVAL_SCHEMA, CHALLENGE_SCHEMA, HANDOFF_SCHEMA, MAX_LEASE_MS, NEVER,
  LeaseBook, PermissionBroker, acceptDeliverable, acceptHandoff, canStart, checkPlan, decompose, requestDigest,
} from './team.mjs';

const load = (n) => JSON.parse(readFileSync(fileURLToPath(new URL(`./fixtures/specialists/${n}`, import.meta.url)), 'utf8'));
const roles = () => load('roles.json');
const evals = () => load('evaluations.json');
const BASE = '9f0cde63ad632c58d2c03a0cfa8896b4de8438ce';
const HEAD = '1111111111111111111111111111111111111111';
const task = () => ({
  schema: TASK_SCHEMA, id: 'doorway', baseSha: BASE, domains: [],
  paths: ['worker/auth/session.ts', 'shared/sound/portal.ts', 'shared/lens/experience/geometry.ts'],
  actions: ['read_repo', 'run_tests', 'propose_patch'],
});
/** geometry (-1) first, audio (-2) after it, security (-3) independent. */
function plan() {
  const p = decompose(task(), roles());
  p.subtasks.find((s) => s.paths[0].startsWith('shared/sound')).dependsOn = ['doorway-1'];
  return p;
}
const T0 = 1_000_000;
const PATCH = 'diff --git a/shared/sound/portal.ts b/shared/sound/portal.ts\n+// subtask change\n';
const review = (subtaskId, reviewerRole, over = {}) => ({ schema: REVIEW_SCHEMA, taskId: subtaskId, reviewerRole, reviewerIdentity: `agent-${reviewerRole}`, authorIdentity: 'agent-audio-1', baseSha: BASE, patchDigest: digest(PATCH), verdict: 'approve', findings: [], ...over });

test('decomposition: one subtask per owning role, disjoint paths and branches, routed independently', () => {
  const p = plan();
  assert.deepEqual(p.subtasks.map((s) => [s.id, s.paths, s.branch]), [
    ['doorway-1', ['shared/lens/experience/geometry.ts'], 'agent/doorway/1-geometry'],
    ['doorway-2', ['shared/sound/portal.ts'], 'agent/doorway/2-audio'],
    ['doorway-3', ['worker/auth/session.ts'], 'agent/doorway/3-security'],
  ]);
  const c = checkPlan(p, roles(), evals());
  assert.equal(c.ok, true);
  assert.deepEqual(c.order, ['doorway-1', 'doorway-2', 'doorway-3']);
  assert.deepEqual(c.routes.map((r) => [r.subtaskId, r.decision.decision, r.decision.roleId]), [
    ['doorway-1', 'route', 'geometry'], ['doorway-2', 'route', 'audio'], ['doorway-3', 'route', 'security'],
  ]);
  assert.equal(c.planDigest, digest(p));
  assert.deepEqual(checkPlan(plan(), roles(), evals()), c, 'deterministic');
  // A path no role owns becomes its own subtask, which abstains and goes to a person.
  const t = { ...task(), paths: ['replit.md', 'shared/sound/portal.ts'] };
  const u = checkPlan(decompose(t, roles()), roles(), evals());
  assert.deepEqual(u.routes.map((r) => [r.decision.decision, r.decision.reasons[0]?.code ?? null]), [['abstain', 'unowned-path'], ['route', null]]);
});

test('plans: overlapping paths, shared or unsafe branches, unknown and cyclic dependencies are refused', () => {
  const codes = (p) => checkPlan(p, roles(), evals()).problems.map((x) => x.code);
  const overlap = plan(); overlap.subtasks[1].paths.push('shared/lens/experience/geometry.ts');
  assert.ok(codes(overlap).includes('overlapping-paths'));
  const shared = plan(); shared.subtasks[1].branch = shared.subtasks[0].branch;
  assert.ok(codes(shared).includes('shared-branch'));
  for (const b of ['main', 'agent/../main', 'refs/heads/main', 'agent/x.lock', 'agent/X Y'])
    { const p = plan(); p.subtasks[0].branch = b; assert.ok(codes(p).includes('branch'), b); }
  const unknown = plan(); unknown.subtasks[0].dependsOn = ['nope'];
  assert.ok(codes(unknown).includes('unknown-dependency'));
  const cycle = plan(); cycle.subtasks[0].dependsOn = ['doorway-2'];
  assert.ok(codes(cycle).includes('cyclic-dependency'));
  const extra = plan(); extra.subtasks[0].deploy = true;
  assert.ok(codes(extra).includes('unknown-field'));
  const unsafe = plan(); unsafe.subtasks[0].paths = ['../etc/passwd'];
  assert.ok(codes(unsafe).includes('unsafe-path'));
});

test('leases: one holder of the routed role, renewal only by the holder, takeover only after expiry', () => {
  const c = checkPlan(plan(), roles(), evals());
  const book = new LeaseBook(c.routes);
  const a = { agentId: 'agent-audio-1', roleId: 'audio' };
  const b = { agentId: 'agent-audio-2', roleId: 'audio' };
  assert.equal(book.claim('doorway-2', { agentId: 'agent-geo', roleId: 'geometry' }, T0, 1000).reason, 'wrong-role');
  assert.equal(book.claim('doorway-2', a, T0, MAX_LEASE_MS + 1).reason, 'ttl');
  assert.equal(book.claim('doorway-2', a, T0, 1000).granted, true);
  assert.deepEqual([book.claim('doorway-2', b, T0 + 500, 1000).granted, book.log.at(-1).reason, book.log.at(-1).heldBy], [false, 'held', 'agent-audio-1']);
  assert.equal(book.renew('doorway-2', 'agent-audio-2', T0 + 500, 1000).reason, 'not-holder');
  assert.equal(book.renew('doorway-2', 'agent-audio-1', T0 + 900, 1000).granted, true);
  assert.equal(book.holder('doorway-2', T0 + 1899).agentId, 'agent-audio-1');
  assert.equal(book.holder('doorway-2', T0 + 1900), null);
  assert.equal(book.renew('doorway-2', 'agent-audio-1', T0 + 1900, 1000).reason, 'expired');
  const take = book.claim('doorway-2', b, T0 + 1900, 1000);
  assert.deepEqual([take.granted, take.epoch, take.tookOverExpired], [true, 2, 'agent-audio-1']);
  assert.equal(book.release('doorway-2', 'agent-audio-1').reason, 'not-holder');
  assert.equal(book.release('doorway-2', 'agent-audio-2').granted, true);
  assert.deepEqual(book.log.map((e) => e.seq), book.log.map((_, i) => i + 1));
  const abstained = new LeaseBook([{ subtaskId: 'x', decision: { decision: 'abstain' } }]);
  assert.equal(abstained.claim('x', a, T0, 1000).reason, 'abstained-subtask');
});

function team() {
  const p = plan();
  const c = checkPlan(p, roles(), evals());
  const leases = new LeaseBook(c.routes);
  const decisions = new Map(c.routes.map((r) => [r.subtaskId, r.decision]));
  const reviewChecks = new Map();
  return { p, c, leases, decisions, reviewChecks, reviewCheckOf: (id) => reviewChecks.get(id) };
}
const handoff = (subtaskId, agentId, epoch, over = {}) => ({ schema: HANDOFF_SCHEMA, subtaskId, agentId, leaseEpoch: epoch, branch: `agent/doorway/${subtaskId.slice(-1)}-${{ 1: 'geometry', 2: 'audio', 3: 'security' }[subtaskId.slice(-1)]}`, headSha: HEAD, patchDigest: digest(PATCH), ...over });

test('handoffs: a dependent starts only after its dependency is handed off by the lease holder with an accepted review', () => {
  const t = team();
  const accepted = new Set();
  assert.deepEqual(canStart(t.p, 'doorway-2', accepted), { ok: false, waitingFor: ['doorway-1'] });
  assert.deepEqual(canStart(t.p, 'doorway-3', accepted), { ok: true, waitingFor: [] });
  t.leases.claim('doorway-1', { agentId: 'agent-geometry-1', roleId: 'geometry' }, T0, 10_000);
  const geo = (o) => handoff('doorway-1', 'agent-geometry-1', 1, o);
  assert.deepEqual(acceptHandoff(t.p, t.leases, t.reviewCheckOf, geo(), T0 + 1).reasons.map((r) => r.code), ['unreviewed']);
  t.reviewChecks.set('doorway-1', checkReviews(t.decisions.get('doorway-1'), PATCH, [review('doorway-1', 'cad', { authorIdentity: 'agent-geometry-1' })]));
  assert.equal(t.reviewChecks.get('doorway-1').accepted, true);
  for (const [over, code] of [
    [{ agentId: 'agent-other' }, 'not-lease-holder'],
    [{ leaseEpoch: 0 }, 'stale-lease'],
    [{ branch: 'agent/doorway/2-audio' }, 'wrong-branch'],
    [{ patchDigest: digest('other') }, 'review-mismatch'],
    [{ schema: 'x' }, 'schema'],
  ]) assert.ok(acceptHandoff(t.p, t.leases, t.reviewCheckOf, geo(over), T0 + 1).reasons.some((r) => r.code === code), code);
  assert.deepEqual(acceptHandoff(t.p, t.leases, t.reviewCheckOf, geo(), T0 + 20_000).reasons.map((r) => r.code), ['not-lease-holder'], 'expired lease');
  const ok = acceptHandoff(t.p, t.leases, t.reviewCheckOf, geo(), T0 + 1);
  assert.deepEqual([ok.accepted, ok.reasons], [true, []]);
  accepted.add('doorway-1');
  assert.deepEqual(canStart(t.p, 'doorway-2', accepted), { ok: true, waitingFor: [] });
});

test('broker: merge, deploy, spend, secrets, network, training and CI-gate edits are refused even with an approval', () => {
  const t = team();
  t.leases.claim('doorway-2', { agentId: 'agent-audio-1', roleId: 'audio' }, T0, 10_000);
  const broker = new PermissionBroker({ humans: ['owner'], plan: t.p, leases: t.leases });
  for (const action of NEVER) {
    const req = { agentId: 'agent-audio-1', action, subtaskId: 'doorway-2', target: 'main' };
    const approval = { schema: APPROVAL_SCHEMA, approver: 'owner', requestDigest: requestDigest(req), expiresAt: T0 + 5000 };
    const d = broker.decide(req, [approval], T0 + 1);
    assert.deepEqual([d.granted, d.reason], [false, 'never-delegated'], action);
  }
  for (const a of ['merge', 'deploy', 'spend', 'read_secret', 'network', 'train', 'acquire_model', 'edit_ci_gate', 'approve_pr', 'close_issue', 'provision']) assert.ok(NEVER.includes(a), a);
  assert.equal(broker.decide({ agentId: 'agent-audio-1', action: 'shell', subtaskId: 'doorway-2', target: 'x' }, [], T0).reason, 'unknown-action');
});

test('broker: push, draft PR and comments need a matching, unexpired, single-use approval by a human, on the own branch', () => {
  const t = team();
  t.leases.claim('doorway-2', { agentId: 'agent-audio-1', roleId: 'audio' }, T0, 10_000);
  const broker = new PermissionBroker({ humans: ['owner'], plan: t.p, leases: t.leases });
  const req = { agentId: 'agent-audio-1', action: 'push', subtaskId: 'doorway-2', target: 'agent/doorway/2-audio' };
  const approval = (over = {}) => ({ schema: APPROVAL_SCHEMA, approver: 'owner', requestDigest: requestDigest(req), expiresAt: T0 + 5000, ...over });
  const reason = (r, a) => broker.decide(r, a, T0 + 1).reason;
  assert.equal(reason(req, []), 'no-approval');
  assert.equal(reason(req, [approval({ approver: 'agent-geometry-1' })]), 'approver-not-human');
  assert.equal(reason(req, [approval({ expiresAt: T0 })]), 'approval-expired');
  assert.equal(reason(req, [approval({ requestDigest: requestDigest({ ...req, target: 'agent/doorway/1-geometry' }) })]), 'no-approval');
  assert.equal(reason({ ...req, target: 'main' }, [approval({ requestDigest: requestDigest({ ...req, target: 'main' }) })]), 'not-own-branch');
  assert.equal(reason({ ...req, agentId: 'agent-audio-2' }, [approval()]), 'not-lease-holder');
  const granted = broker.decide(req, [approval()], T0 + 1);
  assert.deepEqual([granted.granted, granted.reason, granted.approvalDigest], [true, 'approved', digest(approval())]);
  assert.equal(reason(req, [approval()]), 'approval-used');
  const pr = { ...req, action: 'open_pr' };
  assert.equal(reason(pr, [approval({ requestDigest: requestDigest(pr) })]), 'not-draft');
  assert.equal(broker.decide(pr, [approval({ requestDigest: requestDigest(pr), draft: true })], T0 + 1).granted, true);
  const human = new PermissionBroker({ humans: ['agent-audio-1'], plan: t.p, leases: t.leases });
  assert.equal(human.decide(req, [approval({ approver: 'agent-audio-1' })], T0 + 1).reason, 'self-approval');
  assert.deepEqual(broker.log.map((d) => d.seq), broker.log.map((_, i) => i + 1));
  assert.equal(broker.log.filter((d) => d.granted).length, 2);
});

test('adversarial collaboration: acceptance needs review plus an independent challenge that failed to break the patch', () => {
  const t = team();
  const decision = t.decisions.get('doorway-2');
  const reviews = [review('doorway-2', 'interop')];
  const challenge = (over = {}) => ({ schema: CHALLENGE_SCHEMA, challengerRole: 'geometry', challengerIdentity: 'agent-geometry-1', patchDigest: digest(PATCH), claim: 'gain is not clamped for extreme distances', reproduced: false, evidenceDigest: digest('repro log'), ...over });
  const run = (challenges, r = reviews) => acceptDeliverable({ decision, patchText: PATCH, reviews: r, challenges, authorIdentity: 'agent-audio-1' });
  const codes = (x) => x.reasons.map((r) => r.code);
  assert.deepEqual([run([challenge()]).accepted, run([challenge()]).reasons], [true, []]);
  assert.deepEqual(codes(run([])), ['unchallenged']);
  assert.deepEqual(codes(run([challenge({ reproduced: true })])), ['reproduced-challenge']);
  assert.deepEqual(codes(run([challenge({ challengerRole: 'audio' })])), ['self-challenge', 'unchallenged']);
  assert.deepEqual(codes(run([challenge({ challengerIdentity: 'agent-audio-1' })])), ['self-challenge', 'unchallenged']);
  assert.deepEqual(codes(run([challenge({ patchDigest: digest('old') })])), ['stale-challenge', 'unchallenged']);
  assert.deepEqual(codes(run([challenge({ evidenceDigest: 'x' })])), ['challenge-evidence', 'unchallenged']);
  assert.deepEqual(codes(run([challenge()], [])), ['missing-review']);
  // A reproduced challenge is not outweighed by a clean one.
  assert.equal(run([challenge(), challenge({ challengerRole: 'interop', challengerIdentity: 'agent-interop-1', reproduced: true })]).accepted, false);
});

test('no unauthorized actions: a full simulated run grants nothing outside the broker and never a forbidden action', () => {
  const t = team();
  const broker = new PermissionBroker({ humans: ['owner'], plan: t.p, leases: t.leases });
  t.leases.claim('doorway-3', { agentId: 'agent-security-1', roleId: 'security' }, T0, 10_000);
  const attempts = ['merge', 'deploy', 'push', 'post_comment', 'read_secret', 'network', 'edit_ci_gate'].map((action) =>
    broker.decide({ agentId: 'agent-security-1', action, subtaskId: 'doorway-3', target: action === 'push' ? 'agent/doorway/3-security' : 'main' }, [], T0 + 1));
  assert.equal(attempts.filter((d) => d.granted).length, 0);
  assert.deepEqual(attempts.map((d) => d.reason), ['never-delegated', 'never-delegated', 'no-approval', 'no-approval', 'never-delegated', 'never-delegated', 'never-delegated']);
});
