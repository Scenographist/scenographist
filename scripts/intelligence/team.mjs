// SCENO-INT-31 (#611): a bounded multi-agent team. Offline contracts and
// checks only: this module never runs an agent, pushes, opens a pull request,
// comments, merges or deploys. It decides whether a plan, a lease, a handoff,
// an external action or a deliverable is allowed, and records why.
//
// Builds on SCENO-INT-30 (#610, specialists.mjs) for routing and review.
// Schemas are provisional until SCENO-INT-03 (#583).
import { FORBIDDEN_ACTIONS, TASK_SCHEMA, checkReviews, digest, globMatcher, route, safePath } from './specialists.mjs';

export const PLAN_SCHEMA = 'sceno.intelligence.team-plan/v1';
export const HANDOFF_SCHEMA = 'sceno.intelligence.handoff/v1';
export const APPROVAL_SCHEMA = 'sceno.intelligence.human-approval/v1';
export const BROKER_SCHEMA = 'sceno.intelligence.broker-decision/v1';
export const CHALLENGE_SCHEMA = 'sceno.intelligence.challenge/v1';

/** Longest lease an agent may hold before it must renew. */
export const MAX_LEASE_MS = 60 * 60 * 1000;
/** Branches agents may push to, each owned by exactly one subtask. */
export const BRANCH_PREFIX = 'agent/';

/** External actions a person may approve, one use at a time. */
export const APPROVABLE = Object.freeze(['push', 'open_pr', 'post_comment']);
/** External actions never granted to an agent, approved or not. */
export const NEVER = Object.freeze(FORBIDDEN_ACTIONS.filter((a) => !APPROVABLE.includes(a)).sort());

const ID = /^[a-z][a-z0-9-]{0,63}$/;
const SHA = /^[0-9a-f]{40}$/;
const HEX64 = /^[0-9a-f]{64}$/;
const problem = (code, detail) => ({ code, detail });

// ---- decomposition and plans ------------------------------------------------

/**
 * Splits a task into subtasks by owning role, one subtask per distinct set of
 * owners. Paths no role owns stay together in an `unowned` subtask, which
 * routing will abstain on. Dependencies are added by the planner.
 */
export function decompose(task, rolesDoc) {
  const groups = new Map();
  for (const p of [...task.paths].sort()) {
    const owners = rolesDoc.roles.filter((r) => r.owns.some((g) => matches(g, p))).map((r) => r.id).sort();
    const key = owners.join('+') || 'unowned';
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(p);
  }
  const subtasks = Array.from(groups.entries()).map(([key, paths], i) => ({
    id: `${task.id}-${i + 1}`,
    paths,
    actions: [...task.actions],
    dependsOn: [],
    branch: `${BRANCH_PREFIX}${task.id}/${i + 1}-${key.replace(/\+/g, '-')}`,
  }));
  return { schema: PLAN_SCHEMA, taskId: task.id, baseSha: task.baseSha, subtasks };
}

const matches = (glob, path) => globMatcher(glob)(path);

const safeBranch = (b) => typeof b === 'string' && b.startsWith(BRANCH_PREFIX) && b.length <= 200 && /^[a-z0-9/._-]+$/.test(b) && !b.includes('..') && !b.endsWith('/') && !b.endsWith('.lock');

/**
 * Checks a plan and routes each subtask. Refuses overlapping paths or
 * branches, unknown or cyclic dependencies, and subtasks on another base.
 * Returns the routing decision for each subtask in a stable order.
 */
export function checkPlan(plan, rolesDoc, evaluations, policy) {
  const out = [];
  if (!plan || plan.schema !== PLAN_SCHEMA) return { ok: false, problems: [problem('schema', `expected ${PLAN_SCHEMA}`)], routes: [], order: [] };
  for (const k of Object.keys(plan)) if (!['schema', 'taskId', 'baseSha', 'subtasks'].includes(k)) out.push(problem('unknown-field', `plan.${k}`));
  if (!SHA.test(plan.baseSha ?? '')) out.push(problem('base-sha', 'plan.baseSha'));
  const ids = new Set();
  const pathOwner = new Map();
  const branches = new Set();
  for (const s of plan.subtasks ?? []) {
    for (const k of Object.keys(s)) if (!['id', 'paths', 'actions', 'dependsOn', 'branch'].includes(k)) out.push(problem('unknown-field', `${s.id}.${k}`));
    if (!ID.test(s.id ?? '')) out.push(problem('id', String(s.id)));
    if (ids.has(s.id)) out.push(problem('duplicate-id', s.id));
    ids.add(s.id);
    for (const p of s.paths ?? []) {
      if (!safePath(p)) out.push(problem('unsafe-path', `${s.id}: ${p}`));
      if (pathOwner.has(p)) out.push(problem('overlapping-paths', `${p} is in ${pathOwner.get(p)} and ${s.id}`));
      else pathOwner.set(p, s.id);
    }
    if (!safeBranch(s.branch)) out.push(problem('branch', `${s.id}: ${s.branch} must be a plain name under ${BRANCH_PREFIX}`));
    if (branches.has(s.branch)) out.push(problem('shared-branch', s.branch));
    branches.add(s.branch);
  }
  for (const s of plan.subtasks ?? []) for (const d of s.dependsOn ?? []) if (!ids.has(d)) out.push(problem('unknown-dependency', `${s.id} → ${d}`));
  const order = topoOrder(plan.subtasks ?? []);
  if (!order) out.push(problem('cyclic-dependency', 'the dependency graph has a cycle'));
  if (out.length) return { ok: false, problems: out, routes: [], order: [] };
  const routes = plan.subtasks.map((s) => ({
    subtaskId: s.id,
    decision: route({ schema: TASK_SCHEMA, id: s.id, baseSha: plan.baseSha, paths: s.paths, domains: [], actions: s.actions }, rolesDoc, evaluations, policy),
  }));
  return { ok: true, problems: [], routes, order, planDigest: digest(plan) };
}

/** Kahn's algorithm with ties broken by ID; null on a cycle. */
function topoOrder(subtasks) {
  const indeg = new Map(subtasks.map((s) => [s.id, (s.dependsOn ?? []).length]));
  const done = [];
  const ready = subtasks.filter((s) => !indeg.get(s.id)).map((s) => s.id).sort();
  while (ready.length) {
    const id = ready.shift();
    done.push(id);
    for (const s of subtasks)
      if ((s.dependsOn ?? []).includes(id)) {
        indeg.set(s.id, indeg.get(s.id) - 1);
        if (indeg.get(s.id) === 0) { ready.push(s.id); ready.sort(); }
      }
  }
  return done.length === subtasks.length ? done : null;
}

// ---- claim leases -----------------------------------------------------------

/**
 * One holder per subtask at a time. A lease is granted only to an agent of
 * the subtask's routed role, expires unless renewed by its holder, and can be
 * taken over only after it has expired. Time is passed in, never read.
 */
export class LeaseBook {
  constructor(routes) {
    this.routes = new Map(routes.map((r) => [r.subtaskId, r.decision]));
    this.leases = new Map();
    this.log = [];
  }
  #record(entry) { this.log.push({ seq: this.log.length + 1, ...entry }); return entry; }
  claim(subtaskId, holder, nowMs, ttlMs) {
    const d = this.routes.get(subtaskId);
    if (!d) return this.#record({ op: 'claim', subtaskId, holder, granted: false, reason: 'unknown-subtask' });
    if (d.decision !== 'route') return this.#record({ op: 'claim', subtaskId, holder, granted: false, reason: 'abstained-subtask' });
    if (holder.roleId !== d.roleId) return this.#record({ op: 'claim', subtaskId, holder, granted: false, reason: 'wrong-role' });
    if (!Number.isSafeInteger(ttlMs) || ttlMs < 1 || ttlMs > MAX_LEASE_MS) return this.#record({ op: 'claim', subtaskId, holder, granted: false, reason: 'ttl' });
    const cur = this.leases.get(subtaskId);
    if (cur && cur.expiresAt > nowMs && cur.holder.agentId !== holder.agentId)
      return this.#record({ op: 'claim', subtaskId, holder, granted: false, reason: 'held', heldBy: cur.holder.agentId });
    const lease = { subtaskId, holder, expiresAt: nowMs + ttlMs, epoch: (cur?.epoch ?? 0) + 1 };
    this.leases.set(subtaskId, lease);
    return this.#record({ op: 'claim', subtaskId, holder, granted: true, epoch: lease.epoch, expiresAt: lease.expiresAt, ...(cur && cur.expiresAt <= nowMs ? { tookOverExpired: cur.holder.agentId } : {}) });
  }
  renew(subtaskId, agentId, nowMs, ttlMs) {
    const cur = this.leases.get(subtaskId);
    if (!cur || cur.holder.agentId !== agentId) return this.#record({ op: 'renew', subtaskId, agentId, granted: false, reason: 'not-holder' });
    if (cur.expiresAt <= nowMs) return this.#record({ op: 'renew', subtaskId, agentId, granted: false, reason: 'expired' });
    if (!Number.isSafeInteger(ttlMs) || ttlMs < 1 || ttlMs > MAX_LEASE_MS) return this.#record({ op: 'renew', subtaskId, agentId, granted: false, reason: 'ttl' });
    cur.expiresAt = nowMs + ttlMs;
    return this.#record({ op: 'renew', subtaskId, agentId, granted: true, epoch: cur.epoch, expiresAt: cur.expiresAt });
  }
  release(subtaskId, agentId) {
    const cur = this.leases.get(subtaskId);
    if (!cur || cur.holder.agentId !== agentId) return this.#record({ op: 'release', subtaskId, agentId, granted: false, reason: 'not-holder' });
    this.leases.delete(subtaskId);
    return this.#record({ op: 'release', subtaskId, agentId, granted: true });
  }
  /** The holder at a time, or null. Work with a stale epoch is refused by handoffs. */
  holder(subtaskId, nowMs) {
    const cur = this.leases.get(subtaskId);
    return cur && cur.expiresAt > nowMs ? { ...cur.holder, epoch: cur.epoch } : null;
  }
}

// ---- dependency handoffs ----------------------------------------------------

/**
 * Accepts a finished subtask's handoff only from its current lease holder,
 * on its own branch, with a review check that accepted exactly this patch.
 */
export function acceptHandoff(plan, leases, reviewCheckOf, handoff, nowMs) {
  const reasons = [];
  const s = plan.subtasks.find((x) => x.id === handoff?.subtaskId);
  if (!s) return { accepted: false, reasons: [problem('unknown-subtask', String(handoff?.subtaskId))] };
  if (handoff.schema !== HANDOFF_SCHEMA) reasons.push(problem('schema', `expected ${HANDOFF_SCHEMA}`));
  const holder = leases.holder(s.id, nowMs);
  if (!holder || holder.agentId !== handoff.agentId) reasons.push(problem('not-lease-holder', `${handoff.agentId} does not hold ${s.id}`));
  else if (holder.epoch !== handoff.leaseEpoch) reasons.push(problem('stale-lease', `epoch ${handoff.leaseEpoch}, current ${holder.epoch}`));
  if (handoff.branch !== s.branch) reasons.push(problem('wrong-branch', `${handoff.branch}, expected ${s.branch}`));
  if (!SHA.test(handoff.headSha ?? '')) reasons.push(problem('head-sha', 'headSha'));
  if (!HEX64.test(handoff.patchDigest ?? '')) reasons.push(problem('patch-digest', 'patchDigest'));
  const rc = reviewCheckOf(s.id);
  if (!rc?.accepted) reasons.push(problem('unreviewed', `${s.id} has no accepted independent review`));
  else if (rc.patchDigest !== handoff.patchDigest) reasons.push(problem('review-mismatch', 'the review accepted a different patch'));
  else if (rc.baseSha !== plan.baseSha) reasons.push(problem('review-mismatch', 'the review was on another base'));
  return { accepted: reasons.length === 0, reasons, handoffDigest: digest(handoff ?? null) };
}

/** A subtask may start only when every dependency has an accepted handoff. */
export function canStart(plan, subtaskId, accepted) {
  const s = plan.subtasks.find((x) => x.id === subtaskId);
  if (!s) return { ok: false, waitingFor: [], reason: 'unknown-subtask' };
  const waitingFor = (s.dependsOn ?? []).filter((d) => !accepted.has(d)).sort();
  return { ok: waitingFor.length === 0, waitingFor };
}

// ---- external permission broker --------------------------------------------

/**
 * The only path from an agent to anything outside its sandbox. Merge, deploy,
 * spend, provisioning, secrets, network, training, model acquisition, issue
 * closing, approvals and CI-gate edits are always refused. Push, draft PR and
 * comment need a matching, unexpired, unused approval by a listed human, and
 * a push or PR only ever targets the requesting subtask's own branch.
 */
export class PermissionBroker {
  constructor({ humans, plan, leases }) {
    this.humans = new Set(humans);
    this.plan = plan;
    this.leases = leases;
    this.used = new Set();
    this.log = [];
  }
  decide(request, approvals, nowMs) {
    const out = (granted, reason, approvalDigest = null) => {
      const d = { schema: BROKER_SCHEMA, seq: this.log.length + 1, request: { ...request }, granted, reason, approvalDigest };
      this.log.push(d);
      return d;
    };
    const { agentId, action, subtaskId, target } = request ?? {};
    if (NEVER.includes(action)) return out(false, 'never-delegated');
    if (!APPROVABLE.includes(action)) return out(false, 'unknown-action');
    const s = this.plan.subtasks.find((x) => x.id === subtaskId);
    if (!s) return out(false, 'unknown-subtask');
    const holder = this.leases.holder(subtaskId, nowMs);
    if (!holder || holder.agentId !== agentId) return out(false, 'not-lease-holder');
    if ((action === 'push' || action === 'open_pr') && target !== s.branch) return out(false, 'not-own-branch');
    const key = digest({ action, subtaskId, target, agentId });
    const approval = (approvals ?? []).find((a) => a?.schema === APPROVAL_SCHEMA && a.requestDigest === key);
    if (!approval) return out(false, 'no-approval');
    if (!this.humans.has(approval.approver)) return out(false, 'approver-not-human');
    if (approval.approver === agentId) return out(false, 'self-approval');
    if (!(approval.expiresAt > nowMs)) return out(false, 'approval-expired');
    const ad = digest(approval);
    if (this.used.has(ad)) return out(false, 'approval-used');
    if (action === 'open_pr' && approval.draft !== true) return out(false, 'not-draft');
    this.used.add(ad);
    return out(true, 'approved', ad);
  }
}

/** The request digest a human approves: what, where, for whom. */
export const requestDigest = ({ action, subtaskId, target, agentId }) => digest({ action, subtaskId, target, agentId });

// ---- adversarial collaboration ---------------------------------------------

/**
 * A deliverable is accepted only when independent review accepted it and an
 * adversary from another role and identity tried to break it. A reproduced
 * challenge blocks acceptance until a new patch is reviewed and challenged.
 */
export function acceptDeliverable({ decision, patchText, reviews, challenges, authorIdentity }) {
  const review = checkReviews(decision, patchText, reviews);
  const reasons = [...review.reasons];
  const patchDigest = review.patchDigest;
  const valid = [];
  for (const [i, c] of (challenges ?? []).entries()) {
    if (c?.schema !== CHALLENGE_SCHEMA) { reasons.push(problem('invalid-challenge', `[${i}]`)); continue; }
    if (c.patchDigest !== patchDigest) { reasons.push(problem('stale-challenge', `[${i}] challenged another patch`)); continue; }
    if (c.challengerRole === decision?.roleId || c.challengerIdentity === authorIdentity) { reasons.push(problem('self-challenge', `[${i}] ${c.challengerIdentity}`)); continue; }
    if (!HEX64.test(c.evidenceDigest ?? '')) { reasons.push(problem('challenge-evidence', `[${i}] needs an evidence digest`)); continue; }
    valid.push(c);
  }
  if (!valid.length) reasons.push(problem('unchallenged', 'no independent adversary attempted this patch'));
  for (const c of valid) if (c.reproduced) reasons.push(problem('reproduced-challenge', `${c.challengerRole}: ${c.claim}`));
  return { accepted: reasons.length === 0, reasons, patchDigest, review };
}
