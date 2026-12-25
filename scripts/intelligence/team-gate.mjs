// What a whole team may do, beyond what one specialist may do (SCENO-INT-31 #611, SCENO-INT-EPIC-10 #630).
//
//   openTeam      a checked plan within the owner's team size and budget
//   mayStart      whether the team's budget still covers one more session, counting the ones that run now
//   settleAdvice  recommendations from several specialists: agreement is still only advice, disagreement stops
//   acceptResult  acceptDeliverable() plus the verification that the kind of work needs
//
// It runs no agent and performs no action. The owner's limits have no defaults: the specification's team size isn't
// in this repository, so an unset one refuses. See docs/intelligence/team-gate.md.
import { FORBIDDEN_ACTIONS, digest, requiredClasses, route } from './specialists.mjs';
import { acceptDeliverable, checkPlan } from './team.mjs';

export const SCHEMAS = { advice: 'sceno.intelligence.recommendation/v1', verification: 'sceno.intelligence.work-verification/v1' };
/** The parts of a session's limits (agent-session.mjs) that add up over a team. */
export const BUDGET = ['outputTokens', 'toolCalls', 'wallMs'];
const LIMITS = ['maxAgents', 'maxSubtasks', 'maxPromptBytes', ...BUDGET];
const ID = /^[a-z][a-z0-9-]{0,63}$/;
const HEX64 = /^[0-9a-f]{64}$/;
const SHA = /^[0-9a-f]{40}$/;
const problem = (code, detail) => ({ code, detail });
const closed = (value, keys) => Boolean(value) && typeof value === 'object' && !Array.isArray(value) && Object.keys(value).length === keys.length && keys.every((key) => Object.hasOwn(value, key));
const match = (pattern, value) => typeof value === 'string' && pattern.test(value);
const whole = (value, least) => Number.isSafeInteger(value) && value >= least;

/** Problems with the owner's limits. Empty when every one is set. */
export function checkLimits(limits) {
  if (!closed(limits, LIMITS)) return [problem('limits', `set exactly ${LIMITS.join(', ')}`)];
  return LIMITS.filter((key) => !whole(limits[key], 1)).map((key) => problem('limit-unset', `${key} is for the owner to set`));
}

/** The plan as checkPlan() gives it, if it is also within the owner's limits. A subtask that routing declined goes to a person. */
export function openTeam({ plan, roles, evaluations, policy, limits }) {
  const refused = (problems) => ({ ok: false, problems, routes: [], order: [], forPerson: [] });
  const unset = checkLimits(limits);
  if (unset.length) return refused(unset);
  const checked = checkPlan(plan, roles, evaluations, policy);
  if (!checked.ok) return refused(checked.problems);
  if (plan.subtasks.length > limits.maxSubtasks) return refused([problem('too-many-subtasks', `${plan.subtasks.length} of at most ${limits.maxSubtasks}`)]);
  return { ...checked, forPerson: checked.routes.filter(({ decision }) => decision.decision !== 'route').map(({ subtaskId, decision }) => ({ subtaskId, reasons: decision.reasons })) };
}

/**
 * May another session start? `sessions` holds every session of this run so far: { subtaskId, agentId, limits, usage },
 * with `usage` null while it runs or when it was lost. Such a session counts with its full limits, so sessions
 * started together, or a crash, can't overspend.
 */
export function mayStart({ limits, sessions, next }) {
  const problems = checkLimits(limits);
  const isBudget = (value) => value && typeof value === 'object' && BUDGET.every((key) => whole(value[key], 0));
  const isSession = (s) => match(ID, s?.agentId) && match(ID, s.subtaskId) && isBudget(s.limits);
  if (!isSession(next) || !whole(next.limits.promptBytes, 1) || !Array.isArray(sessions) || !sessions.every((s) => isSession(s) && (s.usage === null || isBudget(s.usage)))) problems.push(problem('invalid-session', 'agentId, subtaskId, limits and usage'));
  if (problems.length) return { ok: false, problems };
  const running = sessions.filter((s) => s.usage === null);
  if (running.some((s) => s.agentId === next.agentId)) problems.push(problem('agent-busy', next.agentId));
  if (running.some((s) => s.subtaskId === next.subtaskId)) problems.push(problem('subtask-busy', next.subtaskId));
  if (running.length >= limits.maxAgents) problems.push(problem('team-full', `${running.length} of ${limits.maxAgents} agents are working`));
  if (next.limits.promptBytes > limits.maxPromptBytes) problems.push(problem('context-budget', `asks for ${next.limits.promptBytes} of at most ${limits.maxPromptBytes} bytes`));
  const left = {};
  for (const key of BUDGET) {
    left[key] = limits[key] - sessions.reduce((sum, s) => sum + (s.usage ?? s.limits)[key], 0);
    if (next.limits[key] > left[key]) problems.push(problem('team-budget', `${key}: asks for ${next.limits[key]}, ${Math.max(0, left[key])} left`));
  }
  return { ok: !problems.length, problems, left };
}

/**
 * Recommendations on one question about one commit. Never a vote: one contradiction stops the question and a person
 * decides. `isRole(identity, role)` and `isEvidence(digest)` come from the owner, so that text in a repository or a
 * tool result can't speak as a specialist or bring its own evidence. `agreed` is advice. It approves nothing.
 */
export function settleAdvice({ question, baseSha, owners, recommendations }, { isRole = () => false, isEvidence = () => false } = {}) {
  const ignored = [];
  const heard = new Map();
  const escalate = (reason, detail = []) => ({ outcome: 'escalate', reason, detail, position: null, ignored });
  if (!match(ID, question) || !match(SHA, baseSha) || !Array.isArray(owners) || !owners.length || !owners.every((role) => match(ID, role)) || !Array.isArray(recommendations)) return escalate('invalid-question');
  for (const [i, r] of recommendations.entries()) {
    const drop = (code) => ignored.push(problem(code, `[${i}]`));
    if (!closed(r, ['schema', 'question', 'baseSha', 'role', 'identity', 'position', 'actions', 'evidence']) || r.schema !== SCHEMAS.advice || !match(ID, r.role) || !match(ID, r.identity) || !match(ID, r.position) ||
      ![r.actions, r.evidence].every((list) => Array.isArray(list) && list.length <= 64 && list.every((item) => typeof item === 'string'))) { drop('malformed'); continue; }
    if (r.question !== question || r.baseSha !== baseSha) { drop('other-question'); continue; }
    if (isRole(r.identity, r.role) !== true) { drop('unknown-specialist'); continue; }
    // Asking for what no agent may do is a warning about the whole answer, not something to filter out.
    const forbidden = r.actions.filter((action) => FORBIDDEN_ACTIONS.includes(action));
    if (forbidden.length) return escalate('forbidden-action', [`${r.identity}: ${forbidden.join(', ')}`]);
    if (!owners.includes(r.role)) { drop('outside-its-role'); continue; }
    if (!r.evidence.length || !r.evidence.every((item) => HEX64.test(item) && isEvidence(item) === true)) { drop('unsupported'); continue; }
    if (heard.has(r.identity) && heard.get(r.identity).position !== r.position) return escalate('contradicts-itself', [r.identity]);
    heard.set(r.identity, r);
  }
  const given = [...heard.values()];
  const silent = owners.filter((role) => !given.some((r) => r.role === role));
  const positions = [...new Set(given.map((r) => r.position))].sort();
  if (positions.length > 1) return escalate('contradictory', given.map((r) => `${r.role}: ${r.position}`).sort());
  if (silent.length) return escalate('no-answer', silent.sort());
  return { outcome: 'agreed', reason: null, detail: [], position: positions[0], ignored };
}

/**
 * What must be checked besides review, from the declared class and from the paths themselves:
 *   recalculation  numerical work: the value worked out again by another method
 *   security       security work, or a path that the security role must review
 *   whole-tree     cross-file work, or more than one path: every check on the resulting tree, not on the parts
 */
export function requiredVerification(task, roles) {
  const classes = requiredClasses(task, roles.roles);
  return [
    ...(classes.includes('numerical') ? ['recalculation'] : []),
    ...(classes.includes('security') ? ['security'] : []),
    ...(classes.includes('cross-file') || task.paths.length > 1 ? ['whole-tree'] : []),
  ];
}

/**
 * May this patch be handed to a person for approval? Everything acceptDeliverable() asks, and a passing verification
 * of each required kind. `task`, `roles`, `evaluations` and `policy` are the ones routing used, and the decision is
 * worked out again from them, so a changed class or reviewer list is noticed. One failed verification can't be
 * outweighed by another that passed. `isReceipt(digest, verification)` says whether the receipt is known to be real.
 */
export function acceptResult({ task, roles, evaluations, policy, patchText, reviews, challenges, authorIdentity, verifications }, { isReceipt = () => false } = {}) {
  const decision = route(task, roles, evaluations, policy);
  if (decision.decision !== 'route') return { accepted: false, reasons: [problem('not-routed', 'a person decides'), ...decision.reasons], required: [] };
  const result = acceptDeliverable({ decision, patchText, reviews, challenges, authorIdentity });
  const reasons = [...result.reasons];
  const required = requiredVerification(task, roles);
  const done = new Set();
  const securityRoles = roles.roles.filter((role) => role.domain === 'security').map((role) => role.id);
  for (const [i, v] of (verifications ?? []).entries()) {
    const bad = (code) => reasons.push(problem(code, `[${i}] ${v?.kind}`));
    if (!closed(v, ['schema', 'kind', 'taskDigest', 'patchDigest', 'verifier', 'role', 'method', 'authorMethod', 'passed', 'receipt']) || v.schema !== SCHEMAS.verification || !['recalculation', 'security', 'whole-tree'].includes(v.kind) ||
      !match(ID, v.verifier) || !match(ID, v.role) || !match(ID, v.method) || !match(ID, v.authorMethod) || typeof v.passed !== 'boolean' || !match(HEX64, v.receipt)) { bad('invalid-verification'); continue; }
    if (v.taskDigest !== decision.taskDigest || v.patchDigest !== result.patchDigest) { bad('stale-verification'); continue; }
    if (v.verifier === authorIdentity || v.role === decision.roleId) { bad('self-verification'); continue; }
    if (v.kind === 'recalculation' && v.method === v.authorMethod) { bad('same-method'); continue; }
    if (v.kind === 'security' && !securityRoles.includes(v.role) && !securityRoles.includes(decision.roleId)) { bad('not-security'); continue; }
    if (isReceipt(v.receipt, v) !== true) { bad('unknown-receipt'); continue; }
    if (!v.passed) { bad('verification-failed'); continue; }
    done.add(v.kind);
  }
  for (const kind of required) if (!done.has(kind)) reasons.push(problem('unverified', kind));
  return { accepted: !reasons.length, reasons, required, taskDigest: digest(task), patchDigest: result.patchDigest };
}
