// SCENO-INT-30 (#610): specialist roles, measured routing with abstention, and
// independent review. Offline contracts and checks only: nothing here runs a
// model, calls a network, reads a secret, pushes, merges or deploys.
//
// Inputs are data: a roles document, evaluation results (scorecards.mjs builds
// them from #609's sealed scores), a task and a review. Every output is a
// deterministic record naming the inputs' digests.
//
// Schemas are provisional until SCENO-INT-03 (#583). Until then the validate*
// functions below are the closed checks: unknown fields are refused.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { CALCULATORS } from './calculators.mjs';

export const ROLES_SCHEMA = 'sceno.intelligence.specialist-roles/v1';
export const EVALUATIONS_SCHEMA = 'sceno.intelligence.role-evaluations/v2';
export const TASK_SCHEMA = 'sceno.intelligence.task/v2';
export const ROUTE_SCHEMA = 'sceno.intelligence.route-decision/v3';
export const REVIEW_SCHEMA = 'sceno.intelligence.review/v1';
export const REVIEW_CHECK_SCHEMA = 'sceno.intelligence.review-check/v1';

/** The nine specialist domains #610 names. A roles document defines exactly these. */
export const DOMAINS = Object.freeze(['geometry', 'cad', 'rendering', 'gpu', 'physics', 'audio', 'interop', 'frontend', 'security']);

/**
 * The closed tool catalogue. A role may hold only these, each with bounds.
 * `effect` is what the tool can change: nothing, the local test sandbox, or a
 * proposed patch that a human still has to submit.
 */
export const TOOLS = Object.freeze({
  read_repo: { effect: 'read' },
  search_repo: { effect: 'read' },
  read_receipt: { effect: 'read' },
  run_tests: { effect: 'local-exec' },
  propose_patch: { effect: 'local-write' },
  calculate: { effect: 'none' },
});

/** Actions no specialist may take, whatever its role says. External authority stays with people (#611's broker). */
export const FORBIDDEN_ACTIONS = Object.freeze([
  'merge', 'deploy', 'spend', 'provision', 'read_secret', 'network', 'train', 'acquire_model', 'push', 'open_pr', 'post_comment', 'close_issue', 'approve_pr', 'edit_ci_gate',
]);

/**
 * The implementation proposal's L3 pass rates, by class of work. These are
 * observed rates (passes / trials); the Wilson floor below applies as well.
 */
export const CLASS_BARS = Object.freeze({
  routine: 0.9, 'isolated-feature': 0.85, ci: 0.85, numerical: 0.85, 'cross-file': 0.8, security: 1, provenance: 1,
});
export const TASK_CLASSES = Object.freeze(Object.keys(CLASS_BARS));

/**
 * Default routing policy. Every field is recorded in each decision.
 * `maxInterventionRate` is the owner's number and is not set: until it is,
 * routing records interventions without judging them and no scorecard can meet L3.
 */
export const DEFAULT_POLICY = Object.freeze({ minTrials: 20, minLowerBound: 0.7, tieMargin: 0.02, z: 1.96, classBars: CLASS_BARS, maxInterventionRate: null });

const SHA = /^[0-9a-f]{40}$/;
const HEX64 = /^[0-9a-f]{64}$/;
const ID = /^[a-z][a-z0-9-]{0,63}$/;

// ---- small helpers ----------------------------------------------------------

/** Canonical JSON: object keys sorted, no whitespace. */
export function canonical(value) {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value && typeof value === 'object')
    return `{${Object.keys(value).sort().filter((k) => value[k] !== undefined).map((k) => `${JSON.stringify(k)}:${canonical(value[k])}`).join(',')}}`;
  return JSON.stringify(value);
}
export const digest = (value) => createHash('sha256').update(typeof value === 'string' ? value : canonical(value)).digest('hex');

/** A repository-relative path with no traversal, absolute root or backslash. */
export function safePath(p) {
  return typeof p === 'string' && p.length > 0 && p.length <= 512 && !p.startsWith('/') && !p.includes('\\') && !p.split('/').some((s) => s === '..' || s === '.' || s === '') && !/[\0-\x1f]/.test(p);
}

/** Glob to a full-path matcher: `**` crosses directories, `*` does not. */
export function globMatcher(glob) {
  let re = '';
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i];
    if (c === '*' && glob[i + 1] === '*') {
      if (glob[i + 2] === '/') { re += '(?:.*/)?'; i += 2; } else { re += '.*'; i += 1; }
    } else if (c === '*') re += '[^/]*';
    else re += c.replace(/[.+?^${}()|[\]\\]/g, '\\$&');
  }
  const rx = new RegExp(`^${re}$`);
  return (path) => rx.test(path);
}

const owns = (role, path) => role.owns.some((g) => globMatcher(g)(path));
/** A role holds a tool and, for patches, every path is inside the tool's own bounds (narrower than ownership). */
const withinBounds = (role, action, paths) => {
  const bounds = role.tools[action];
  if (!bounds) return false;
  if (action === 'propose_patch') return paths.length <= bounds.maxFiles && paths.every((p) => bounds.paths.some((g) => globMatcher(g)(p)));
  return true;
};
const problem = (code, detail) => ({ code, detail });
const unknownKeys = (obj, allowed, where, out) => {
  for (const k of Object.keys(obj)) if (!allowed.includes(k)) out.push(problem('unknown-field', `${where}.${k}`));
};

/** Wilson score lower bound of a pass rate. 0 trials gives 0. */
export function wilsonLower(passes, trials, z = DEFAULT_POLICY.z) {
  if (!trials) return 0;
  const p = passes / trials;
  const z2 = z * z;
  const centre = p + z2 / (2 * trials);
  const margin = z * Math.sqrt((p * (1 - p) + z2 / (4 * trials)) / trials);
  return (centre - margin) / (1 + z2 / trials);
}

// ---- roles ------------------------------------------------------------------

/** Problems in a roles document; empty when valid. */
export function validateRoles(doc) {
  const out = [];
  if (!doc || typeof doc !== 'object' || Array.isArray(doc)) return [problem('not-object', 'roles document')];
  unknownKeys(doc, ['schema', 'version', 'roles'], 'roles', out);
  if (doc.schema !== ROLES_SCHEMA) out.push(problem('schema', `expected ${ROLES_SCHEMA}`));
  if (!Number.isSafeInteger(doc.version) || doc.version < 1) out.push(problem('version', 'roles.version must be a positive integer'));
  if (!Array.isArray(doc.roles)) return [...out, problem('roles', 'roles must be an array')];
  const ids = new Set();
  for (const [i, r] of doc.roles.entries()) {
    const at = `roles[${i}]`;
    if (!r || typeof r !== 'object') { out.push(problem('not-object', at)); continue; }
    unknownKeys(r, ['id', 'version', 'domain', 'owns', 'tools', 'reviews', 'mustReview'], at, out);
    if (!ID.test(r.id ?? '')) out.push(problem('id', `${at}.id`));
    if (ids.has(r.id)) out.push(problem('duplicate-id', r.id));
    ids.add(r.id);
    if (!Number.isSafeInteger(r.version) || r.version < 1) out.push(problem('version', `${r.id}.version`));
    if (!DOMAINS.includes(r.domain)) out.push(problem('domain', `${r.id}.domain ${r.domain}`));
    if (!Array.isArray(r.owns) || r.owns.length === 0) out.push(problem('owns', `${r.id} owns nothing`));
    else for (const g of r.owns) if (typeof g !== 'string' || !safePath(g.replace(/\*+/g, 'x'))) out.push(problem('unsafe-glob', `${r.id}: ${g}`));
    if (!r.tools || typeof r.tools !== 'object' || Array.isArray(r.tools)) { out.push(problem('tools', `${r.id}.tools`)); continue; }
    for (const [name, bounds] of Object.entries(r.tools)) {
      if (FORBIDDEN_ACTIONS.includes(name)) out.push(problem('forbidden-tool', `${r.id} holds ${name}`));
      else if (!TOOLS[name]) out.push(problem('unknown-tool', `${r.id} holds ${name}`));
      if (!bounds || typeof bounds !== 'object') { out.push(problem('tool-bounds', `${r.id}.${name}`)); continue; }
      unknownKeys(bounds, ['maxFiles', 'maxSeconds', 'commands', 'paths', 'functions'], `${r.id}.tools.${name}`, out);
      if (!Number.isSafeInteger(bounds.maxSeconds) || bounds.maxSeconds < 1 || bounds.maxSeconds > 3600) out.push(problem('tool-bounds', `${r.id}.${name}.maxSeconds must be 1–3600`));
      if (name === 'run_tests' && (!Array.isArray(bounds.commands) || bounds.commands.length === 0)) out.push(problem('tool-bounds', `${r.id}.run_tests needs an exact command allowlist`));
      if (name === 'run_tests') for (const c of bounds.commands ?? []) if (typeof c !== 'string' || /[;&|`$<>]/.test(c)) out.push(problem('unsafe-command', `${r.id}: ${c}`));
      if (name === 'calculate' && (!Array.isArray(bounds.functions) || !bounds.functions.length || !bounds.functions.every((f) => typeof f === 'string' && Object.hasOwn(CALCULATORS, f))))
        out.push(problem('tool-bounds', `${r.id}.calculate needs a list of known functions`));
      if (name === 'propose_patch') {
        if (!Array.isArray(bounds.paths) || bounds.paths.length === 0) out.push(problem('tool-bounds', `${r.id}.propose_patch needs paths`));
        else for (const g of bounds.paths) if (!(r.owns ?? []).includes(g)) out.push(problem('patch-outside-owned', `${r.id} may patch ${g} but does not own it`));
        if (!Number.isSafeInteger(bounds.maxFiles) || bounds.maxFiles < 1) out.push(problem('tool-bounds', `${r.id}.propose_patch.maxFiles`));
      }
    }
    if (!Array.isArray(r.reviews)) out.push(problem('reviews', `${r.id}.reviews`));
    else if (r.reviews.includes(r.id)) out.push(problem('self-review', `${r.id} lists itself as a reviewer`));
    if (r.mustReview !== undefined && (!Array.isArray(r.mustReview) || r.mustReview.some((g) => typeof g !== 'string'))) out.push(problem('mustReview', `${r.id}.mustReview`));
  }
  const domains = new Set(doc.roles.map((r) => r?.domain));
  for (const d of DOMAINS) if (!domains.has(d)) out.push(problem('missing-domain', d));
  for (const r of doc.roles) for (const rev of r?.reviews ?? []) if (!ids.has(rev)) out.push(problem('unknown-reviewer', `${r.id} → ${rev}`));
  return out;
}

// ---- evaluations (the #609 port) -------------------------------------------

const EVAL_FIELDS = ['roleId', 'roleVersion', 'taskClass', 'suiteId', 'suiteDigest', 'planDigest', 'runDigest', 'oracleDigest', 'startingSha', 'model', 'runtime', 'seed', 'budget', 'trials', 'passes', 'interventions', 'producedBy', 'scorerId', 'contamination'];
const isObject = (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v);
const count = (n) => Number.isSafeInteger(n) && n >= 0;
const hasExactly = (v, keys) => isObject(v) && Object.keys(v).length === keys.length && keys.every((k) => Object.hasOwn(v, k));

/** Problems in an evaluations document; empty when valid. */
export function validateEvaluations(doc) {
  const out = [];
  if (!isObject(doc)) return [problem('not-object', 'evaluations')];
  unknownKeys(doc, ['schema', 'results'], 'evaluations', out);
  if (doc.schema !== EVALUATIONS_SCHEMA) out.push(problem('schema', `expected ${EVALUATIONS_SCHEMA}`));
  if (!Array.isArray(doc.results)) return [...out, problem('results', 'results must be an array')];
  const runs = new Set();
  for (const [i, e] of doc.results.entries()) {
    const at = `results[${i}]`;
    if (!isObject(e)) { out.push(problem('not-object', at)); continue; }
    unknownKeys(e, EVAL_FIELDS, at, out);
    if (!ID.test(e.roleId ?? '') || !Number.isSafeInteger(e.roleVersion)) out.push(problem('role', at));
    if (!TASK_CLASSES.includes(e.taskClass)) out.push(problem('task-class', `${at}: ${e.taskClass}`));
    if (typeof e.suiteId !== 'string' || !e.suiteId) out.push(problem('suite-id', at));
    if (!HEX64.test(e.suiteDigest ?? '')) out.push(problem('suite-digest', at));
    for (const k of ['planDigest', 'runDigest', 'oracleDigest']) if (!HEX64.test(e[k] ?? '')) out.push(problem('provenance', `${at}.${k}`));
    if (!SHA.test(e.startingSha ?? '')) out.push(problem('starting-sha', at));
    if (!hasExactly(e.model, ['id', 'digest', 'generation']) || typeof e.model.id !== 'string' || !e.model.id || !HEX64.test(e.model.digest ?? '') || !(e.model.generation === null || (typeof e.model.generation === 'string' && e.model.generation))) out.push(problem('model', at));
    if (!hasExactly(e.runtime, ['name', 'version']) || !Object.values(e.runtime).every((v) => typeof v === 'string' && v)) out.push(problem('runtime', at));
    if (!count(e.seed)) out.push(problem('seed', at));
    if (!hasExactly(e.budget, ['maxOutputTokens', 'maxWallMs', 'maxToolCalls']) || !Object.values(e.budget).every(count)) out.push(problem('budget', at));
    if (!count(e.trials) || !count(e.passes) || e.passes > e.trials) out.push(problem('counts', at));
    if (!count(e.interventions) || e.interventions > e.trials) out.push(problem('interventions', at));
    if (!['clean', 'suspected'].includes(e.contamination)) out.push(problem('contamination', at));
    if (typeof e.producedBy !== 'string' || !e.producedBy) out.push(problem('producer', at));
    if (typeof e.scorerId !== 'string' || !e.scorerId) out.push(problem('scorer', at));
    const key = canonical([e.roleId, e.roleVersion, e.taskClass, e.runDigest]);
    if (runs.has(key)) out.push(problem('duplicate-result', at));
    runs.add(key);
  }
  return out;
}

/** Problems in a policy. A missing bar must refuse, never read as "no bar". */
export function validatePolicy(p) {
  if (!isObject(p)) return [problem('policy', 'not an object')];
  const out = [];
  unknownKeys(p, Object.keys(DEFAULT_POLICY), 'policy', out);
  const rate = (v) => Number.isFinite(v) && v >= 0 && v <= 1;
  if (!Number.isSafeInteger(p.minTrials) || p.minTrials < 1) out.push(problem('policy', 'minTrials'));
  for (const k of ['minLowerBound', 'tieMargin']) if (!rate(p[k])) out.push(problem('policy', k));
  if (!Number.isFinite(p.z) || p.z <= 0) out.push(problem('policy', 'z'));
  if (!hasExactly(p.classBars, TASK_CLASSES) || !Object.values(p.classBars).every(rate)) out.push(problem('policy', 'classBars needs a rate for every task class'));
  if (p.maxInterventionRate !== null && !rate(p.maxInterventionRate)) out.push(problem('policy', 'maxInterventionRate must be null (not set) or a rate'));
  return out;
}

// ---- tasks and routing ------------------------------------------------------

/** Problems in a task; empty when valid. */
export function validateTask(task) {
  const out = [];
  if (!task || typeof task !== 'object') return [problem('not-object', 'task')];
  unknownKeys(task, ['schema', 'id', 'baseSha', 'taskClass', 'paths', 'domains', 'actions'], 'task', out);
  if (task.schema !== TASK_SCHEMA) out.push(problem('schema', `expected ${TASK_SCHEMA}`));
  if (typeof task.id !== 'string' || !ID.test(task.id)) out.push(problem('id', 'task.id'));
  if (!SHA.test(task.baseSha ?? '')) out.push(problem('base-sha', 'task.baseSha must be a 40-hex commit'));
  if (!TASK_CLASSES.includes(task.taskClass)) out.push(problem('task-class', `task.taskClass must be one of ${TASK_CLASSES.join(', ')}`));
  if (!Array.isArray(task.paths) || task.paths.length === 0) out.push(problem('paths', 'task.paths'));
  else for (const p of task.paths) if (!safePath(p)) out.push(problem('unsafe-path', String(p)));
  if (!Array.isArray(task.domains) || task.domains.some((d) => !DOMAINS.includes(d))) out.push(problem('domains', 'task.domains'));
  if (!Array.isArray(task.actions)) out.push(problem('actions', 'task.actions'));
  return out;
}

/**
 * One role's measurement for one class of work, or why it does not qualify.
 * Every usable result must clear every bar, and the lowest is the one
 * reported: repeating a run until one passes does not help.
 */
export function measure(role, taskClass, evaluations, policy) {
  const no = (code, detail, worst) => ({ ok: false, code, detail: `${role.id} (${taskClass}): ${detail}`, worst });
  const all = evaluations.results.filter((e) => e.roleId === role.id);
  if (!all.length) return no('unmeasured', 'no evaluation');
  const current = all.filter((e) => e.roleVersion === role.version);
  if (!current.length) return no('stale-evaluation', `v${role.version} has evaluations only for other versions`);
  const inClass = current.filter((e) => e.taskClass === taskClass);
  if (!inClass.length) return no('unmeasured-class', 'no evaluation for this class of work');
  const clean = inClass.filter((e) => e.contamination === 'clean');
  if (!clean.length) return no('contaminated', 'every evaluation is suspected of contamination');
  const independent = clean.filter((e) => e.scorerId !== role.id && e.scorerId !== e.producedBy);
  if (!independent.length) return no('self-scored', 'scored by itself or by its own runner');
  const enough = independent.filter((e) => e.trials >= policy.minTrials);
  if (!enough.length) return no('too-few-trials', `fewer than ${policy.minTrials} trials`);
  const worst = enough
    .map((e) => ({ e, lower: wilsonLower(e.passes, e.trials, policy.z) }))
    .sort((a, b) => a.lower - b.lower || (a.e.runDigest < b.e.runDigest ? -1 : 1))[0];
  // One model's results say nothing about another, and the same weights can behave differently in another runtime.
  if (new Set(enough.map((e) => canonical([e.model, e.runtime]))).size > 1) return no('mixed-models', 'evaluations measured different models or runtimes; give those of the one that will run', worst);
  if (new Set(enough.map((e) => canonical(e.budget))).size > 1) return no('budget-mismatch', 'evaluations ran under different budgets', worst);
  if (worst.lower < policy.minLowerBound) return no('below-threshold', `lower bound ${worst.lower.toFixed(4)} < ${policy.minLowerBound}`, worst);
  const bar = policy.classBars[taskClass];
  const low = enough.find((e) => e.passes / e.trials < bar);
  if (low) return no('below-class-bar', `${low.passes}/${low.trials} is under the ${bar} bar`, worst);
  if (policy.maxInterventionRate !== null) {
    const helped = enough.find((e) => e.interventions / e.trials > policy.maxInterventionRate);
    if (helped) return no('too-many-interventions', `${helped.interventions}/${helped.trials} needed a person, limit ${policy.maxInterventionRate}`, worst);
  }
  return { ok: true, worst };
}

/** The classes a role must be measured in: the task's own, plus security where the security role must review a path. */
export function requiredClasses(task, roles) {
  const guarded = roles.filter((r) => r.domain === 'security').flatMap((r) => r.mustReview ?? []);
  const sensitive = task.paths.some((p) => guarded.some((g) => globMatcher(g)(p)));
  return Array.from(new Set([task.taskClass, ...(sensitive ? ['security'] : [])]));
}

/** One evaluation as cited by a decision or a scorecard. */
export const cite = ({ e, lower }) => ({
  taskClass: e.taskClass, suiteId: e.suiteId, suiteDigest: e.suiteDigest, planDigest: e.planDigest, runDigest: e.runDigest, startingSha: e.startingSha, scorerId: e.scorerId, model: e.model, runtime: e.runtime, budget: e.budget,
  trials: e.trials, passes: e.passes, interventions: e.interventions, lowerBound: Number(lower.toFixed(6)),
});

/**
 * Routes one task to one specialist role, or abstains with reasons.
 * Abstention is a normal outcome: a task nobody is measured to do well, or one
 * that needs decomposition (#611), goes to a person.
 */
export function route(task, rolesDoc, evaluations, policy = DEFAULT_POLICY) {
  const invalid = [...validateTask(task), ...validateRoles(rolesDoc), ...validateEvaluations(evaluations), ...validatePolicy(policy)];
  const base = {
    schema: ROUTE_SCHEMA,
    taskId: task?.id ?? null,
    baseSha: task?.baseSha ?? null,
    taskDigest: digest(task ?? null),
    rolesDigest: digest(rolesDoc ?? null),
    evaluationsDigest: digest(evaluations ?? null),
    policy: { ...policy },
  };
  const abstain = (reasons, extra = {}) => ({ ...base, decision: 'abstain', roleId: null, roleVersion: null, evidence: null, requiredReviewers: [], reasons, ...extra });
  if (invalid.length) return abstain(invalid.map((p) => ({ code: 'invalid-input', detail: `${p.code}: ${p.detail}` })));

  const forbidden = task.actions.filter((a) => FORBIDDEN_ACTIONS.includes(a));
  if (forbidden.length) return abstain(forbidden.map((a) => ({ code: 'forbidden-action', detail: `${a} is never delegated to a specialist` })));
  const unknown = task.actions.filter((a) => !Object.hasOwn(TOOLS, a));
  if (unknown.length) return abstain(unknown.map((a) => ({ code: 'unknown-action', detail: a })));

  const roles = rolesDoc.roles;
  const unowned = task.paths.filter((p) => !roles.some((r) => owns(r, p)));
  if (unowned.length) return abstain(unowned.map((p) => ({ code: 'unowned-path', detail: p })));

  const owners = roles
    .filter((r) => task.paths.every((p) => owns(r, p)))
    .filter((r) => task.domains.length === 0 || task.domains.includes(r.domain))
    .sort((a, b) => (a.id < b.id ? -1 : 1));
  const candidates = owners.filter((r) => task.actions.every((a) => withinBounds(r, a, task.paths)));
  if (owners.length && !candidates.length)
    return abstain(owners.map((r) => ({ code: 'outside-tool-bounds', detail: `${r.id} owns these paths but may not ${task.actions.filter((a) => !withinBounds(r, a, task.paths)).join(', ')} on all of them` })));
  if (!candidates.length) {
    const spanning = Array.from(new Set(task.paths.flatMap((p) => roles.filter((r) => owns(r, p)).map((r) => r.id)))).sort();
    return abstain([{ code: 'needs-decomposition', detail: `no single role owns every path with every action; owners: ${spanning.join(', ')}` }]);
  }

  const classes = requiredClasses(task, roles);
  const measured = candidates.map((role) => {
    const each = classes.map((c) => measure(role, c, evaluations, policy));
    return { role, ok: each.every((m) => m.ok), each, lower: each[0].worst?.lower ?? 0 };
  });
  const qualified = measured.filter((x) => x.ok).sort((a, b) => b.lower - a.lower || (a.role.id < b.role.id ? -1 : 1));
  if (!qualified.length) return abstain(measured.flatMap((x) => x.each.filter((m) => !m.ok).map((m) => ({ code: m.code, detail: m.detail }))));
  // One session runs one model, so every class and every rival must have been measured with the same one.
  const seen = measured.flatMap((x) => x.each.filter((m) => m.worst).map((m) => canonical([m.worst.e.model, m.worst.e.runtime])));
  if (new Set(seen).size > 1) return abstain([{ code: 'mixed-models', detail: `the results of ${measured.map((x) => x.role.id).join(', ')} for ${classes.join(' and ')} measured different models or runtimes; give those of the one that will run` }]);
  // Roles are only comparable when they were measured with the same budget, including the ones that fell short.
  for (const [i, c] of classes.entries()) {
    const rivals = measured.filter((x) => x.each[i].worst);
    if (new Set(rivals.map((x) => canonical(x.each[i].worst.e.budget))).size > 1)
      return abstain([{ code: 'budget-mismatch', detail: `${rivals.map((x) => x.role.id).join(' and ')} were measured under different ${c} budgets` }]);
  }
  if (qualified.length > 1 && qualified[0].lower - qualified[1].lower < policy.tieMargin)
    return abstain([{ code: 'ambiguous', detail: `${qualified[0].role.id} and ${qualified[1].role.id} are within ${policy.tieMargin}` }]);

  const { role, each } = qualified[0];
  const required = requiredReviewers(task, role, roles);
  if (!required.length) return abstain([{ code: 'no-independent-reviewer', detail: `${role.id} has no reviewer able to check this task` }]);
  return {
    ...base,
    decision: 'route',
    roleId: role.id,
    roleVersion: role.version,
    evidence: each.map((m) => cite(m.worst)),
    requiredReviewers: required,
    reasons: [],
  };
}

/**
 * Reviewers a routed task needs: the author role's first listed reviewer, plus
 * every role whose `mustReview` globs cover a touched path (security for CI,
 * auth and migrations). Never the author.
 */
export function requiredReviewers(task, author, roles) {
  const need = new Set();
  const first = (author.reviews ?? []).find((id) => id !== author.id);
  if (first) need.add(first);
  for (const r of roles)
    if (r.id !== author.id && (r.mustReview ?? []).some((g) => task.paths.some((p) => globMatcher(g)(p)))) need.add(r.id);
  return Array.from(need).sort();
}

// ---- independent review -----------------------------------------------------

/** Problems in a review record; empty when valid. */
export function validateReview(review) {
  const out = [];
  if (!review || typeof review !== 'object') return [problem('not-object', 'review')];
  unknownKeys(review, ['schema', 'taskId', 'reviewerRole', 'reviewerIdentity', 'authorIdentity', 'baseSha', 'patchDigest', 'verdict', 'findings'], 'review', out);
  // Compared with each other below: a missing name, a list or another spelling must not pass for a second person.
  for (const key of ['reviewerRole', 'reviewerIdentity', 'authorIdentity']) if (typeof review[key] !== 'string' || !ID.test(review[key])) out.push(problem('identity', `review.${key}`));
  if (review.schema !== REVIEW_SCHEMA) out.push(problem('schema', `expected ${REVIEW_SCHEMA}`));
  if (!SHA.test(review.baseSha ?? '')) out.push(problem('base-sha', 'review.baseSha'));
  if (!HEX64.test(review.patchDigest ?? '')) out.push(problem('patch-digest', 'review.patchDigest'));
  if (!['approve', 'reject'].includes(review.verdict)) out.push(problem('verdict', 'review.verdict'));
  if (!Array.isArray(review.findings)) out.push(problem('findings', 'review.findings'));
  return out;
}

/**
 * Accepts a routed task's patch only when every required reviewer approved
 * exactly this patch on exactly this base, and no reviewer is the author by
 * role or identity. A patch that changes after review needs a new review.
 */
export function checkReviews(decision, patchText, reviews) {
  const reasons = [];
  const patchDigest = digest(String(patchText));
  if (decision?.decision !== 'route') reasons.push(problem('not-routed', 'only a routed task can be accepted'));
  const approvals = new Set();
  for (const [i, r] of (reviews ?? []).entries()) {
    const bad = validateReview(r);
    if (bad.length) { reasons.push(...bad.map((p) => problem('invalid-review', `[${i}] ${p.code}: ${p.detail}`))); continue; }
    if (r.taskId !== decision.taskId) reasons.push(problem('other-task', `[${i}] reviews ${r.taskId}`));
    else if (r.reviewerRole === decision.roleId) reasons.push(problem('self-review', `[${i}] the author role ${r.reviewerRole} reviewed its own work`));
    else if (r.reviewerIdentity === r.authorIdentity) reasons.push(problem('same-identity', `[${i}] reviewer and author are both ${r.reviewerIdentity}`));
    else if (r.baseSha !== decision.baseSha) reasons.push(problem('other-base', `[${i}] reviewed base ${r.baseSha}`));
    else if (r.patchDigest !== patchDigest) reasons.push(problem('stale-review', `[${i}] reviewed a different patch`));
    else if (r.verdict === 'reject') reasons.push(problem('rejected', `[${i}] ${r.reviewerRole}: ${r.findings.join('; ') || 'rejected'}`));
    else approvals.add(r.reviewerRole);
  }
  for (const req of decision?.requiredReviewers ?? []) if (!approvals.has(req)) reasons.push(problem('missing-review', `${req} has not approved this patch`));
  return { schema: REVIEW_CHECK_SCHEMA, taskId: decision?.taskId ?? null, baseSha: decision?.baseSha ?? null, patchDigest, accepted: reasons.length === 0, approvals: Array.from(approvals).sort(), reasons };
}

// ---- CLI --------------------------------------------------------------------

function main(argv) {
  const args = Object.fromEntries(argv.slice(1).reduce((acc, a, i, all) => (a.startsWith('--') ? [...acc, [a.slice(2), all[i + 1]]] : acc), []));
  const read = (p) => JSON.parse(readFileSync(p, 'utf8'));
  try {
    if (argv[0] === 'validate-roles') {
      const problems = validateRoles(read(args.roles));
      for (const p of problems) console.log(`${p.code}: ${p.detail}`);
      return problems.length ? 1 : 0;
    }
    if (argv[0] === 'route') {
      const d = route(read(args.task), read(args.roles), read(args.evaluations));
      console.log(JSON.stringify(d, null, 2));
      return d.decision === 'route' ? 0 : 3;
    }
  } catch (e) {
    console.error(String(e?.message ?? e));
    return 2;
  }
  console.error('usage: specialists.mjs validate-roles --roles <file> | route --task <file> --roles <file> --evaluations <file>');
  return 2;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) process.exitCode = main(process.argv.slice(2));
