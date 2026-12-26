// What a whole team may do, beyond what one specialist may do (SCENO-INT-31 #611, SCENO-INT-EPIC-10 #630).
//
//   openTeam      a checked plan within the owner's team size and budget
//   mayStart      whether the team's budget still covers one more session, counting the ones that run now
//   settleAdvice  recommendations from several specialists: agreement is still only advice, disagreement stops
//   acceptResult  acceptDeliverable() plus the verification that the kind of work needs
//   acceptTeam    every part of a plan, and then all of them together
//
// It runs no agent and performs no action. The owner's limits have no defaults: the specification's team size isn't
// in this repository, so an unset one refuses. See docs/intelligence/team-gate.md.
import { patchFiles } from './controlled-exec.mjs';
import { digest, requiredClasses, route, TASK_SCHEMA, TOOLS } from './specialists.mjs';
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
  return { ...checked, required: teamVerification(plan), forPerson: checked.routes.filter(({ decision }) => decision.decision !== 'route').map(({ subtaskId, decision }) => ({ subtaskId, reasons: decision.reasons })) };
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
 * tool result can't speak as a specialist or bring its own evidence. An answer of a known specialist that can't be
 * counted still stops the question if it says something else. `agreed` is advice. It approves nothing.
 */
export function settleAdvice({ question, baseSha, owners, recommendations }, { isRole = () => false, isEvidence = () => false } = {}) {
  const ignored = [];
  const heard = new Map();
  const doubts = [];
  const escalate = (reason, detail = []) => ({ outcome: 'escalate', reason, detail, position: null, ignored });
  if (!match(ID, question) || !match(SHA, baseSha) || !Array.isArray(owners) || !owners.length || !owners.every((role) => match(ID, role)) || !Array.isArray(recommendations)) return escalate('invalid-question');
  for (const [i, r] of recommendations.entries()) {
    const holds = (role) => match(ID, r?.identity) && match(ID, role) && isRole(r.identity, role) === true;
    const known = holds(r?.role) || owners.some(holds);
    const drop = (code) => {
      ignored.push(problem(code, known ? `[${i}] ${r.identity} as ${r.role}` : `[${i}]`));
      if (known && code !== 'other-question') doubts.push({ who: `${r.identity} as ${r.role}`, position: r.position });
    };
    // Asking for what no agent may do is a warning about the whole answer, whatever else is wrong with it. Anything that
    // isn't one of the tools counts: a list of forbidden words would miss another spelling.
    const forbidden = known ? [r.actions ?? []].flat().filter((action) => typeof action !== 'string' || !Object.hasOwn(TOOLS, action)) : [];
    if (forbidden.length) return escalate('forbidden-action', [`${r.identity}: ${JSON.stringify(forbidden).slice(0, 200)}`]);
    if (!closed(r, ['schema', 'question', 'baseSha', 'role', 'identity', 'position', 'actions', 'evidence']) || r.schema !== SCHEMAS.advice || !match(ID, r.role) || !match(ID, r.identity) || !match(ID, r.position) ||
      ![r.actions, r.evidence].every((list) => Array.isArray(list) && list.length <= 64 && list.every((item) => typeof item === 'string'))) { drop('malformed'); continue; }
    if (r.question !== question || r.baseSha !== baseSha) { drop('other-question'); continue; }
    if (!holds(r.role)) { drop('unknown-specialist'); continue; }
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
  const dissent = doubts.filter((doubt) => doubt.position !== positions[0]);
  if (dissent.length) return escalate('dissent', dissent.map((doubt) => doubt.who).sort());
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

/** Splitting work must not split away its last check: the parts together need one on the whole tree. */
const teamVerification = (plan) => (plan.subtasks.length > 1 || plan.subtasks[0].paths.length > 1 ? ['whole-tree'] : []);

const KINDS = ['recalculation', 'security', 'whole-tree'];
const VERIFICATION = ['schema', 'kind', 'taskDigest', 'patchDigest', 'verifier', 'role', 'method', 'passed', 'receipt'];

/**
 * The kinds in `required` that no good verification covers, with every fault of those given. The receipt store has the
 * last word: receiptOf(digest) gives the owner's own copy of what was run, and it must say exactly the same.
 */
function checkVerifications(verifications, required, { taskDigest, patchDigest, authors, authorRole = null, authorMethod = null, securityRoles }, { receiptOf, isRole }) {
  const reasons = [];
  const done = new Set();
  const used = new Set();
  if (!Array.isArray(verifications)) return [problem('invalid-verification', 'a list, which may be empty')];
  for (const [i, v] of verifications.entries()) {
    const bad = (code) => reasons.push(problem(code, `[${i}] ${v?.kind}`));
    if (!closed(v, VERIFICATION) || v.schema !== SCHEMAS.verification || !KINDS.includes(v.kind) ||
      ![v.verifier, v.role, v.method].every((name) => match(ID, name)) || typeof v.passed !== 'boolean' || !match(HEX64, v.receipt)) { bad('invalid-verification'); continue; }
    if (v.taskDigest !== taskDigest || v.patchDigest !== patchDigest) { bad('stale-verification'); continue; }
    if (authors.includes(v.verifier) || v.role === authorRole) { bad('self-verification'); continue; }
    if (isRole(v.verifier, v.role) !== true) { bad('unknown-specialist'); continue; }
    if (v.kind === 'recalculation' && !match(ID, authorMethod)) { bad('author-method'); continue; }
    if (v.kind === 'recalculation' && v.method === authorMethod) { bad('same-method'); continue; }
    if (v.kind === 'security' && !securityRoles.includes(v.role) && !securityRoles.includes(authorRole)) { bad('not-security'); continue; }
    if (used.has(v.receipt)) { bad('receipt-used'); continue; }
    used.add(v.receipt);
    const { receipt, ...said } = v;
    const kept = receiptOf(receipt);
    if (!closed(kept, Object.keys(said)) || digest(kept) !== digest(said)) { bad('unknown-receipt'); continue; }
    if (!v.passed) { bad('verification-failed'); continue; }
    done.add(v.kind);
  }
  for (const kind of required) if (!done.has(kind)) reasons.push(problem('unverified', kind));
  return reasons;
}

/** Why a patch isn't confined to the task, or null. Git reads the patch, so what it would apply is what is checked. */
function outsideTask(task, patchText) {
  if (task.paths.some((path) => path.includes('*'))) return problem('task-paths', 'a task names files, not patterns');
  // Bytes that aren't UTF-8 were already lost when the patch became text, so its digest isn't the author's.
  if (typeof patchText !== 'string' || !patchText || !patchText.isWellFormed() || patchText.includes('\uFFFD')) return problem('patch', 'the exact patch, as UTF-8 text');
  // Without a last line end, what follows in a joined patch could finish a change that git ignores here.
  if (!patchText.endsWith('\n')) return problem('patch', 'it must end with a line end');
  // At the root: inside a repository, git leaves out paths that aren't below the current folder.
  const { files, special, error } = patchFiles('/', Buffer.from(patchText));
  if (error || special || !files.length) return problem('patch', error ?? special ?? 'it changes nothing');
  const outside = files.filter((path) => !task.paths.includes(path));
  return outside.length ? problem('outside-the-task', outside.join(', ')) : null;
}

/**
 * May this patch be handed to a person for approval? Everything acceptDeliverable() asks, a patch that stays inside
 * the task, and a passing verification of each required kind.
 *
 * From the owner's store, never from an agent: `decisionDigest`, the digest of the decision that assigned the work, and
 * `authorMethod`, how the author worked a value out. The decision is worked out again and must be that one, so a class,
 * path, role or reviewer that was changed afterwards is refused. One failed verification can't be outweighed by another
 * that passed. `isRole(identity, role)` and `receiptOf(digest)` are the owner's too; without them nothing is verified.
 */
export function acceptResult({ task, roles, evaluations, policy, decisionDigest, patchText, reviews, challenges, authorIdentity, authorMethod, verifications }, { receiptOf = () => null, isRole = () => false } = {}) {
  const decision = route(task, roles, evaluations, policy);
  if (decision.decision !== 'route') return { accepted: false, reasons: [problem('not-routed', 'a person decides'), ...decision.reasons], required: [] };
  if (digest(decision) !== decisionDigest) return { accepted: false, reasons: [problem('other-decision', 'the task, roles, evaluations or policy are not those that assigned the work')], required: [] };
  const outside = outsideTask(task, patchText);
  if (outside) return { accepted: false, reasons: [outside], required: [] };
  const result = acceptDeliverable({ decision, patchText, reviews, challenges, authorIdentity });
  // A review or challenge counts only from someone who holds that role. One person can't review twice, or both review
  // and challenge. More than one attack by the same challenger is welcome.
  const people = [...(reviews ?? []).map((r) => [r?.reviewerIdentity, r?.reviewerRole]), ...(challenges ?? []).map((c) => [c?.challengerIdentity, c?.challengerRole])];
  for (const [identity, role] of people) if (!match(ID, identity) || !match(ID, role) || isRole(identity, role) !== true) result.reasons.push(problem('unknown-specialist', `${identity} as ${role}`));
  const reviewers = (reviews ?? []).map((r) => r?.reviewerIdentity);
  if (new Set(reviewers).size !== reviewers.length || (challenges ?? []).some((c) => reviewers.includes(c?.challengerIdentity))) result.reasons.push(problem('same-person', 'reviews and challenges need different people'));
  const required = requiredVerification(task, roles);
  const reasons = [...result.reasons, ...checkVerifications(verifications, required, {
    taskDigest: decision.taskDigest, patchDigest: result.patchDigest, authors: [authorIdentity], authorRole: decision.roleId, authorMethod,
    securityRoles: roles.roles.filter((role) => role.domain === 'security').map((role) => role.id),
  }, { receiptOf, isRole })];
  return { accepted: !reasons.length, reasons, required, taskDigest: decision.taskDigest, patchDigest: result.patchDigest };
}

/**
 * May the work of a whole team be handed to a person? Every subtask of the plan must pass acceptResult(), and then the
 * parts together need a whole-tree check by someone who wrote none of them. `parts` maps a subtask id to what
 * acceptResult() needs besides the task. The whole patch is the parts in the plan's order, one after another: their
 * paths can't overlap, and all start at the same commit. A verification of it carries the plan's digest.
 */
export function acceptTeam({ plan, planDigest, roles, evaluations, policy, parts, verifications }, trust = {}) {
  const refused = (reasons) => ({ accepted: false, reasons, required: [], patchText: null });
  const checked = checkPlan(plan, roles, evaluations, policy);
  if (!checked.ok) return refused(checked.problems);
  if (checked.planDigest !== planDigest) return refused([problem('other-plan', 'not the plan that was opened')]);
  if (!parts || typeof parts !== 'object' || Object.keys(parts).length !== plan.subtasks.length || !plan.subtasks.every((s) => Object.hasOwn(parts, s.id))) return refused([problem('parts', 'one for each subtask')]);
  const reasons = [];
  for (const s of plan.subtasks) {
    const task = { schema: TASK_SCHEMA, id: s.id, baseSha: plan.baseSha, taskClass: s.taskClass, paths: s.paths, domains: [], actions: s.actions };
    reasons.push(...acceptResult({ ...parts[s.id], task, roles, evaluations, policy }, trust).reasons.map((r) => problem(r.code, `${s.id}: ${r.detail}`)));
  }
  if (reasons.length) return refused(reasons);
  const patchText = checked.order.map((id) => parts[id].patchText).join('');
  // Two parts that are harmless alone could say something else together.
  const outside = outsideTask({ paths: plan.subtasks.flatMap((s) => s.paths) }, patchText);
  if (outside) return refused([outside]);
  const required = teamVerification(plan);
  const { receiptOf = () => null, isRole = () => false } = trust;
  reasons.push(...checkVerifications(verifications, required, { taskDigest: planDigest, patchDigest: digest(patchText), authors: plan.subtasks.map((s) => parts[s.id].authorIdentity), securityRoles: [] }, { receiptOf, isRole }));
  return { accepted: !reasons.length, reasons, required, planDigest, patchDigest: digest(patchText), patchText };
}
