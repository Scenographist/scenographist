// SCENO-INT-31 (#611): a bounded multi-agent team. Offline contracts and
// checks only: this module never runs an agent, pushes, opens a pull request,
// comments, merges or deploys. It decides whether a plan, a lease, a handoff,
// an external action or a deliverable is allowed, and records why.
//
// Builds on SCENO-INT-30 (#610, specialists.mjs) for routing and review.
// Schemas are provisional until SCENO-INT-03 (#583).
import { FORBIDDEN_ACTIONS, TASK_SCHEMA, checkReviews, digest, globMatcher, route, safePath } from './specialists.mjs';

import { worktreeAt } from './controlled-exec.mjs';

export const PLAN_SCHEMA = 'sceno.intelligence.team-plan/v2';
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
export const NEVER = Object.freeze([...FORBIDDEN_ACTIONS.filter((a) => !APPROVABLE.includes(a)), 'change_permissions'].sort());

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
    taskClass: task.taskClass,
    paths,
    actions: [...task.actions],
    dependsOn: [],
    branch: `${BRANCH_PREFIX}${task.id}/${i + 1}-${key.replace(/\+/g, '-')}`,
  }));
  return { schema: PLAN_SCHEMA, taskId: task.id, baseSha: task.baseSha, subtasks };
}

const matches = (glob, path) => globMatcher(glob)(path);

const isId = (value) => typeof value === 'string' && ID.test(value);
const safeBranch = (branch) => typeof branch === 'string' && branch.startsWith(BRANCH_PREFIX)
  && branch.length <= 200 && !branch.includes('..')
  && branch.split('/').every((part) => /^[a-z0-9][a-z0-9._-]*$/.test(part) && !part.endsWith('.lock') && !part.endsWith('.'));
const overlaps = (a, b) => a === b || a.startsWith(`${b}/`) || b.startsWith(`${a}/`);
const pathKey = (path) => path.normalize('NFC').toLowerCase();
const validTime = (time) => Number.isSafeInteger(time) && time >= 0;

/**
 * Checks a plan and routes each subtask. Refuses overlapping paths or
 * branches, unknown or cyclic dependencies, and subtasks on another base.
 * Returns the routing decision for each subtask in a stable order.
 */
export function checkPlan(plan, rolesDoc, evaluations, policy) {
  const out = [];
  if (!plan || plan.schema !== PLAN_SCHEMA) return { ok: false, problems: [problem('schema', `expected ${PLAN_SCHEMA}`)], routes: [], order: [] };
  for (const k of Object.keys(plan)) if (!['schema', 'taskId', 'baseSha', 'subtasks'].includes(k)) out.push(problem('unknown-field', `plan.${k}`));
  if (!ID.test(plan.taskId ?? '')) out.push(problem('id', 'plan.taskId'));
  if (!Array.isArray(plan.subtasks) || !plan.subtasks.length || plan.subtasks.length > 64 ||
      plan.subtasks.some((s) => !s || typeof s !== 'object' ||
        ![s.paths, s.actions, s.dependsOn].every((list) => Array.isArray(list) && list.length <= 64))) {
    return { ok: false, problems: [problem('subtasks', 'expected bounded subtask arrays')], routes: [], order: [] };
  }
  if (!SHA.test(plan.baseSha ?? '')) out.push(problem('base-sha', 'plan.baseSha'));
  const ids = new Set();
  const pathOwner = new Map();
  const branches = new Set();
  for (const s of plan.subtasks ?? []) {
    for (const k of Object.keys(s)) if (!['id', 'taskClass', 'paths', 'actions', 'dependsOn', 'branch'].includes(k)) out.push(problem('unknown-field', `${s.id}.${k}`));
    if (!ID.test(s.id ?? '')) out.push(problem('id', String(s.id)));
    if (ids.has(s.id)) out.push(problem('duplicate-id', s.id));
    ids.add(s.id);
    for (const p of s.paths ?? []) {
      if (!safePath(p)) {
        out.push(problem('unsafe-path', `${s.id}: ${p}`));
        continue;
      }
      const key = pathKey(p);
      const clash = [...pathOwner.keys()].find((path) => overlaps(path, key));
      if (clash) out.push(problem('overlapping-paths', `${p} is in ${pathOwner.get(clash)} and ${s.id}`));
      else pathOwner.set(key, s.id);
    }
    if (!safeBranch(s.branch)) out.push(problem('branch', `${s.id}: ${s.branch} must be a plain name under ${BRANCH_PREFIX}`));
    else {
      if ([...branches].some((branch) => overlaps(branch, s.branch))) out.push(problem('shared-branch', s.branch));
      branches.add(s.branch);
    }
    if (new Set(s.dependsOn).size !== s.dependsOn.length) out.push(problem('duplicate-dependency', s.id));
  }
  for (const s of plan.subtasks ?? []) for (const d of s.dependsOn ?? []) if (!ids.has(d)) out.push(problem('unknown-dependency', `${s.id} → ${d}`));
  if (out.length) return { ok: false, problems: out, routes: [], order: [] };
  const order = topoOrder(plan.subtasks);
  if (!order) out.push(problem('cyclic-dependency', 'the dependency graph has a cycle'));
  if (out.length) return { ok: false, problems: out, routes: [], order: [] };
  const routes = plan.subtasks.map((s) => ({
    subtaskId: s.id,
    decision: route({ schema: TASK_SCHEMA, id: s.id, baseSha: plan.baseSha, taskClass: s.taskClass, paths: s.paths, domains: [], actions: s.actions }, rolesDoc, evaluations, policy),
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
  #routes;
  #leases = new Map();
  #epochs = new Map();
  #log = [];
  #clock = 0;

  /** `saved` is an earlier snapshot() of a book with the same routes. */
  constructor(routes, saved = { leases: [], epochs: [], clock: 0 }) {
    this.#routes = new Map(routes.map(({ subtaskId, decision }) => [subtaskId, { ...decision }]));
    this.#leases = new Map(structuredClone(saved.leases));
    this.#epochs = new Map(saved.epochs);
    this.#clock = saved.clock;
  }
  /** Everything a restart must not forget. The log is not included. */
  snapshot() {
    return structuredClone({ leases: [...this.#leases], epochs: [...this.#epochs], clock: this.#clock });
  }
  get log() { return structuredClone(this.#log); }
  #record(entry) { this.#log.push(structuredClone({ seq: this.#log.length + 1, ...entry })); return entry; }
  #at(time) {
    if (!validTime(time) || time < this.#clock) return false;
    this.#clock = time;
    return true;
  }
  claim(subtaskId, holder, nowMs, ttlMs) {
    const { agentId, roleId } = holder ?? {};
    const agent = { agentId, roleId };
    const result = (fields) => this.#record({ op: 'claim', subtaskId, holder: agent, granted: false, ...fields });
    if (!this.#at(nowMs)) return result({ reason: 'clock' });
    const decision = this.#routes.get(subtaskId);
    if (!decision) return result({ reason: 'unknown-subtask' });
    if (decision.decision !== 'route') return result({ reason: 'abstained-subtask' });
    if (!ID.test(agentId ?? '') || roleId !== decision.roleId) return result({ reason: 'wrong-role' });
    if (!Number.isSafeInteger(ttlMs) || ttlMs < 1 || ttlMs > MAX_LEASE_MS || !validTime(nowMs + ttlMs)) return result({ reason: 'ttl' });
    const current = this.#leases.get(subtaskId);
    if (current?.expiresAt > nowMs) return result({ reason: 'held', heldBy: current.holder.agentId });
    const epoch = (this.#epochs.get(subtaskId) ?? 0) + 1;
    const expiresAt = nowMs + ttlMs;
    this.#epochs.set(subtaskId, epoch);
    this.#leases.set(subtaskId, { holder: { ...agent }, epoch, expiresAt });
    return result({ granted: true, epoch, expiresAt, ...(current ? { tookOverExpired: current.holder.agentId } : {}) });
  }
  renew(subtaskId, agentId, nowMs, ttlMs, epoch) {
    const result = (fields) => this.#record({ op: 'renew', subtaskId, agentId, granted: false, ...fields });
    if (!this.#at(nowMs)) return result({ reason: 'clock' });
    const current = this.#leases.get(subtaskId);
    if (!current || current.holder.agentId !== agentId) return result({ reason: 'not-holder' });
    if (current.epoch !== epoch) return result({ reason: 'stale-lease' });
    if (current.expiresAt <= nowMs) return result({ reason: 'expired' });
    if (!Number.isSafeInteger(ttlMs) || ttlMs < 1 || ttlMs > MAX_LEASE_MS || !validTime(nowMs + ttlMs)) return result({ reason: 'ttl' });
    current.expiresAt = Math.max(current.expiresAt, nowMs + ttlMs);
    return result({ granted: true, epoch, expiresAt: current.expiresAt });
  }
  release(subtaskId, agentId, epoch) {
    const result = (fields) => this.#record({ op: 'release', subtaskId, agentId, granted: false, ...fields });
    const current = this.#leases.get(subtaskId);
    if (!current || current.holder.agentId !== agentId) return result({ reason: 'not-holder' });
    if (current.epoch !== epoch) return result({ reason: 'stale-lease' });
    this.#leases.delete(subtaskId);
    return result({ granted: true });
  }
  invalidate(subtaskId) { this.#leases.delete(subtaskId); }
  holder(subtaskId, nowMs) {
    if (!this.#at(nowMs)) return null;
    const current = this.#leases.get(subtaskId);
    return current && current.expiresAt > nowMs ? { ...current.holder, epoch: current.epoch } : null;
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
  else if (rc.baseSha !== plan.baseSha || rc.branch !== handoff.branch || rc.headSha !== handoff.headSha ||
           rc.authorIdentity !== handoff.agentId || rc.leaseEpoch !== handoff.leaseEpoch) reasons.push(problem('review-mismatch', 'the review was on another revision, branch or author'));
  else if (!Array.isArray(rc.changedPaths) || !rc.changedPaths.length ||
           !rc.changedPaths.every((path) => safePath(path) && s.paths.includes(path))) {
    reasons.push(problem('scope-mismatch', 'reviewed changes exceed the planned paths'));
  }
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
// The control plane supplies these immutable approval digests from its
// authenticated owner channel. Candidate approvals alone establish no trust.
export class PermissionBroker {
  #humans;
  #plan;
  #scope;
  #isApproved;
  #leases;
  /** Request digest -> digest of the approval it used up. */
  #used;
  #log = [];

  constructor({ humans, plan, leases, scope, isApproved = () => false, used = [] }) {
    this.#used = new Map(used);
    this.#humans = new Set(humans);
    this.#plan = structuredClone(plan);
    this.#scope = structuredClone(scope);
    this.#isApproved = isApproved;
    this.#leases = leases;
  }
  get log() { return structuredClone(this.#log); }
  /** Granted requests, each with the approval it used: these can never be granted again. */
  get used() { return [...this.#used]; }
  decide(request, approvals, nowMs) {
    const { agentId, action, subtaskId, target, planDigest, leaseEpoch, payloadDigest, draft } = request ?? {};
    const out = (granted, reason, approvalDigest = null) => {
      const decision = { schema: BROKER_SCHEMA, seq: this.#log.length + 1, action, subtaskId, granted, reason, approvalDigest };
      this.#log.push(decision);
      return { ...decision };
    };
    if (NEVER.includes(action)) return out(false, 'never-delegated');
    if (!APPROVABLE.includes(action)) return out(false, 'unknown-action');
    const subtask = this.#plan.subtasks.find((entry) => entry.id === subtaskId);
    if (!subtask) return out(false, 'unknown-subtask');
    const holder = this.#leases.holder(subtaskId, nowMs);
    if (!holder || holder.agentId !== agentId) return out(false, 'not-lease-holder');
    if (action !== 'post_comment' && target !== subtask.branch) return out(false, 'not-own-branch');
    if (action === 'post_comment' && target !== `issues/${this.#scope?.issue}`) return out(false, 'not-own-issue');
    if (action === 'open_pr' && draft !== true) return out(false, 'not-draft');
    if (Object.keys(request).some((key) => !['agentId', 'action', 'subtaskId', 'target', 'planDigest', 'leaseEpoch', 'payloadDigest',
      'draft', 'repository', 'issue', 'runId'].includes(key))) return out(false, 'request-fields');
    if (!this.#scope || request.repository !== this.#scope.repository || request.issue !== this.#scope.issue ||
        request.runId !== this.#scope.runId || planDigest !== digest(this.#plan) ||
        !HEX64.test(payloadDigest ?? '')) return out(false, 'request-scope');
    if (leaseEpoch !== holder.epoch) return out(false, 'stale-lease');
    const key = requestDigest(request);
    const matching = Array.isArray(approvals) && approvals.find((a) => a?.schema === APPROVAL_SCHEMA && a.requestDigest === key);
    if (!matching) return out(false, 'no-approval');
    if (!this.#humans.has(matching.approver)) return out(false, 'approver-not-human');
    if (matching.approver === agentId) return out(false, 'self-approval');
    if (!validTime(matching.expiresAt) || matching.expiresAt <= nowMs) return out(false, 'approval-expired');
    const approvalDigest = digest(matching);
    if (this.#isApproved(approvalDigest) !== true) return out(false, 'untrusted-approval');
    if (this.#used.has(key)) return out(false, 'approval-used');
    this.#used.set(key, approvalDigest);
    return out(true, 'approved', approvalDigest);
  }
}

export const requestDigest = ({ action, subtaskId, target, agentId, repository, issue, runId, planDigest, leaseEpoch, payloadDigest, draft }) =>
  digest({ action, subtaskId, target, agentId, repository, issue, runId, planDigest, leaseEpoch, payloadDigest, draft: draft === true });

// ---- adversarial collaboration ---------------------------------------------

/**
 * A deliverable is accepted only when independent review accepted it and an
 * adversary from another role and identity tried to break it. A reproduced
 * challenge blocks acceptance until a new patch is reviewed and challenged.
 */
export function acceptDeliverable({ decision, patchText, reviews, challenges, authorIdentity }) {
  const review = checkReviews(decision, patchText, reviews);
  const authorsMatch = (reviews ?? []).every((item) => item?.authorIdentity === authorIdentity);
  const reasons = [...review.reasons];
  if (!isId(authorIdentity)) reasons.push(problem('author', 'the author needs a plain name'));
  if (!authorsMatch) reasons.push(problem('wrong-author', 'review does not name the assigned author'));
  const patchDigest = review.patchDigest;
  const valid = [];
  for (const [i, c] of (challenges ?? []).entries()) {
    if (c?.schema !== CHALLENGE_SCHEMA || !isId(c.challengerIdentity) || !isId(c.challengerRole) || typeof c.reproduced !== 'boolean') { reasons.push(problem('invalid-challenge', `[${i}]`)); continue; }
    if (c.patchDigest !== patchDigest) { reasons.push(problem('stale-challenge', `[${i}] challenged another patch`)); continue; }
    if (c.challengerRole === decision?.roleId || c.challengerIdentity === authorIdentity) { reasons.push(problem('self-challenge', `[${i}] ${c.challengerIdentity}`)); continue; }
    if (!HEX64.test(c.evidenceDigest ?? '')) { reasons.push(problem('challenge-evidence', `[${i}] needs an evidence digest`)); continue; }
    valid.push(c);
  }
  if (!valid.length) reasons.push(problem('unchallenged', 'no independent adversary attempted this patch'));
  for (const c of valid) if (c.reproduced) reasons.push(problem('reproduced-challenge', `${c.challengerRole}: ${c.claim}`));
  return { accepted: reasons.length === 0, reasons, patchDigest, review };
}


/**
 * Single-supervisor issue claims. Register, invalidate and retire are owner
 * operations. Agent requests enter through a trusted authenticated adapter;
 * approval and review receipts enter from separate trusted channels.
 */
export class TeamCoordinator {
  #active = new Map();
  #runs = new Set();
  #roster;
  #reviewOf;
  #isApproved;

  /**
   * `saved` is an earlier snapshot(). `isApproved` is the default for runs that
   * register without their own; a restored run always uses it, because a
   * function cannot be saved. team-store.mjs keeps the snapshot on disk.
   */
  constructor({ roster, reviewOf, isApproved = () => false, saved }) {
    this.#roster = new Map(Object.entries(roster));
    this.#reviewOf = reviewOf;
    this.#isApproved = isApproved;
    if (!saved) return;
    this.#runs = new Set(saved.runs);
    for (const [key, run] of structuredClone(saved.active)) {
      // An agent taken off the roster, or given another role, does not keep its lease.
      run.leases.leases = run.leases.leases.filter(([, { holder }]) => this.#roster.get(holder.agentId) === holder.roleId);
      this.#open(key, { ...run, leases: new LeaseBook(run.routes, run.leases), accepted: new Map(run.accepted) });
    }
  }

  #open(key, { scope, plan, routes, humans, leases, accepted, used, isApproved = this.#isApproved }) {
    const broker = new PermissionBroker({ scope, plan, leases, humans, isApproved, used });
    this.#active.set(key, { scope, plan, routes, humans, leases, broker, accepted });
  }

  /** Plain data for every run: plans, leases, fences, accepted handoffs, used approvals and used run IDs. */
  snapshot() {
    return structuredClone({
      runs: [...this.#runs],
      active: [...this.#active].map(([key, { scope, plan, routes, humans, leases, broker, accepted }]) =>
        [key, { scope, plan, routes, humans, leases: leases.snapshot(), accepted: [...accepted], used: broker.used }]),
    });
  }

  register({ scope, plan, roles, evaluations, policy, humans, isApproved }) {
    if (!Number.isSafeInteger(scope?.issue) || scope.issue < 1 ||
        !/^[a-z0-9_.-]+\/[a-z0-9_.-]+$/i.test(scope.repository ?? '') ||
        !HEX64.test(scope.runId ?? '')) return { ok: false, reason: 'invalid-scope' };
    const key = scope.repository.toLowerCase() + '#' + scope.issue;
    if (this.#active.has(key)) return { ok: false, reason: 'issue-held' };
    if (this.#runs.has(scope.runId)) return { ok: false, reason: 'run-used' };
    if (this.#active.size >= 64 || this.#runs.size >= 4096) return { ok: false, reason: 'capacity' };
    const checked = checkPlan(plan, roles, evaluations, policy);
    if (!checked.ok) return checked;
    for (const current of this.#active.values()) {
      if (current.scope.repository.toLowerCase() !== scope.repository.toLowerCase()) continue;
      const collision = plan.subtasks.some((next) => current.plan.subtasks.some((held) =>
        overlaps(next.branch, held.branch) ||
        next.paths.some((a) => held.paths.some((b) => overlaps(pathKey(a), pathKey(b))))));
      if (collision) return { ok: false, reason: 'scope-conflict' };
    }
    const leases = new LeaseBook(checked.routes);
    this.#open(key, { ...structuredClone({ scope, plan, routes: checked.routes, humans: [...humans] }), leases, accepted: new Map(), isApproved });
    this.#runs.add(scope.runId);
    return { ok: true, key, planDigest: checked.planDigest };
  }

  claim(key, id, agentId, time, ttl) {
    const run = this.#active.get(key);
    if (!run || !this.#roster.has(agentId)) return { granted: false, reason: 'unassigned' };
    if (run.accepted.has(id)) return { granted: false, reason: 'completed' };
    const ready = canStart(run.plan, id, run.accepted);
    if (!ready.ok) return { granted: false, ...ready, reason: ready.reason ?? 'waiting' };
    return run.leases.claim(id, { agentId, roleId: this.#roster.get(agentId) }, time, ttl);
  }

  // The supervisor supplies the trusted local repository path and keeps the
  // cleanup handle. Existing branches are refused by Git's create operation.
  allocateWorktree(key, id, agentId, epoch, time, repositoryRoot) {
    const run = this.#active.get(key);
    const holder = run?.leases.holder(id, time);
    if (!holder || holder.agentId !== agentId || holder.epoch !== epoch) throw new Error('no current lease for worktree');
    const subtask = run.plan.subtasks.find((task) => task.id === id);
    return worktreeAt(repositoryRoot, run.plan.baseSha, { branch: subtask.branch });
  }

  renew(key, id, agentId, time, ttl, epoch) {
    return this.#active.get(key)?.leases.renew(id, agentId, time, ttl, epoch) ?? { granted: false, reason: 'unassigned' };
  }

  release(key, id, agentId, epoch) {
    return this.#active.get(key)?.leases.release(id, agentId, epoch) ?? { granted: false, reason: 'unassigned' };
  }

  complete(key, agentId, handoff, time) {
    const run = this.#active.get(key);
    const id = handoff?.subtaskId;
    if (!run || agentId !== handoff?.agentId || handoff.runId !== run.scope.runId ||
        run.accepted.has(id) || !canStart(run.plan, id, run.accepted).ok) {
      return { accepted: false, reasons: [problem('handoff-state', 'no eligible subtask for this agent')] };
    }
    const result = acceptHandoff(run.plan, run.leases, (subtaskId) => this.#reviewOf(run.scope.runId, subtaskId), handoff, time);
    if (result.accepted) {
      run.accepted.set(id, result.handoffDigest);
      run.leases.invalidate(id);
    }
    return result;
  }

  external(key, agentId, request, approvals, time) {
    const run = this.#active.get(key);
    if (!run || request?.agentId !== agentId) return { granted: false, reason: 'unassigned' };
    return run.broker.decide(request, approvals, time);
  }

  invalidate(key, id) {
    const run = this.#active.get(key);
    if (!run || !run.plan.subtasks.some((task) => task.id === id)) return [];
    const invalid = new Set([id]);
    for (const subtaskId of topoOrder(run.plan.subtasks)) {
      if (run.plan.subtasks.find((task) => task.id === subtaskId).dependsOn.some((dep) => invalid.has(dep))) {
        invalid.add(subtaskId);
      }
    }
    for (const subtaskId of invalid) {
      run.accepted.delete(subtaskId);
      run.leases.invalidate(subtaskId);
    }
    return [...invalid];
  }

  retire(key) { return this.#active.delete(key); }
}
