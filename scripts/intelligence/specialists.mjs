// SCENO-INT-30 (#610): specialist roles, measured routing with abstention, and
// independent review. Offline contracts and checks only: nothing here runs a
// model, calls a network, reads a secret, pushes, merges or deploys.
//
// Inputs are data: a roles document, evaluation results (the port SCENO-INT-29,
// #609, will fill; fixtures stand in until then), a task and a review. Every
// output is a deterministic record naming the inputs' digests.
//
// Schemas are provisional until SCENO-INT-03 (#583). Until then the validate*
// functions below are the closed checks: unknown fields are refused.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

export const ROLES_SCHEMA = 'sceno.intelligence.specialist-roles/v1';
export const EVALUATIONS_SCHEMA = 'sceno.intelligence.role-evaluations/v1';
export const TASK_SCHEMA = 'sceno.intelligence.task/v1';
export const ROUTE_SCHEMA = 'sceno.intelligence.route-decision/v1';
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
});

/** Actions no specialist may take, whatever its role says. External authority stays with people (#611's broker). */
export const FORBIDDEN_ACTIONS = Object.freeze([
  'merge', 'deploy', 'spend', 'provision', 'read_secret', 'network', 'train', 'acquire_model', 'push', 'open_pr', 'post_comment', 'close_issue', 'approve_pr', 'edit_ci_gate',
]);

/** Default routing policy. Every field is recorded in each decision. */
export const DEFAULT_POLICY = Object.freeze({ minTrials: 20, minLowerBound: 0.7, tieMargin: 0.02, z: 1.96 });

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
      unknownKeys(bounds, ['maxFiles', 'maxSeconds', 'commands', 'paths'], `${r.id}.tools.${name}`, out);
      if (!Number.isSafeInteger(bounds.maxSeconds) || bounds.maxSeconds < 1 || bounds.maxSeconds > 3600) out.push(problem('tool-bounds', `${r.id}.${name}.maxSeconds must be 1–3600`));
      if (name === 'run_tests' && (!Array.isArray(bounds.commands) || bounds.commands.length === 0)) out.push(problem('tool-bounds', `${r.id}.run_tests needs an exact command allowlist`));
      if (name === 'run_tests') for (const c of bounds.commands ?? []) if (typeof c !== 'string' || /[;&|`$<>]/.test(c)) out.push(problem('unsafe-command', `${r.id}: ${c}`));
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

const EVAL_FIELDS = ['roleId', 'roleVersion', 'suiteId', 'suiteDigest', 'startingSha', 'model', 'runtime', 'seed', 'budget', 'trials', 'passes', 'scorerId', 'contamination'];

/** Problems in an evaluations document; empty when valid. */
export function validateEvaluations(doc) {
  const out = [];
  if (!doc || typeof doc !== 'object') return [problem('not-object', 'evaluations')];
  unknownKeys(doc, ['schema', 'results'], 'evaluations', out);
  if (doc.schema !== EVALUATIONS_SCHEMA) out.push(problem('schema', `expected ${EVALUATIONS_SCHEMA}`));
  if (!Array.isArray(doc.results)) return [...out, problem('results', 'results must be an array')];
  for (const [i, e] of doc.results.entries()) {
    const at = `results[${i}]`;
    unknownKeys(e, EVAL_FIELDS, at, out);
    if (!ID.test(e.roleId ?? '') || !Number.isSafeInteger(e.roleVersion)) out.push(problem('role', at));
    if (!HEX64.test(e.suiteDigest ?? '')) out.push(problem('suite-digest', at));
    if (!SHA.test(e.startingSha ?? '')) out.push(problem('starting-sha', at));
    if (!Number.isSafeInteger(e.trials) || !Number.isSafeInteger(e.passes) || e.trials < 0 || e.passes < 0 || e.passes > e.trials) out.push(problem('counts', at));
    if (!['clean', 'suspected'].includes(e.contamination)) out.push(problem('contamination', at));
    if (typeof e.scorerId !== 'string' || !e.scorerId) out.push(problem('scorer', at));
  }
  return out;
}

// ---- tasks and routing ------------------------------------------------------

/** Problems in a task; empty when valid. */
export function validateTask(task) {
  const out = [];
  if (!task || typeof task !== 'object') return [problem('not-object', 'task')];
  unknownKeys(task, ['schema', 'id', 'baseSha', 'paths', 'domains', 'actions'], 'task', out);
  if (task.schema !== TASK_SCHEMA) out.push(problem('schema', `expected ${TASK_SCHEMA}`));
  if (!ID.test(task.id ?? '')) out.push(problem('id', 'task.id'));
  if (!SHA.test(task.baseSha ?? '')) out.push(problem('base-sha', 'task.baseSha must be a 40-hex commit'));
  if (!Array.isArray(task.paths) || task.paths.length === 0) out.push(problem('paths', 'task.paths'));
  else for (const p of task.paths) if (!safePath(p)) out.push(problem('unsafe-path', String(p)));
  if (!Array.isArray(task.domains) || task.domains.some((d) => !DOMAINS.includes(d))) out.push(problem('domains', 'task.domains'));
  if (!Array.isArray(task.actions)) out.push(problem('actions', 'task.actions'));
  return out;
}

/** The best usable measurement of one role, or why there is none. */
function measure(role, evaluations, policy) {
  const all = evaluations.results.filter((e) => e.roleId === role.id);
  if (!all.length) return { ok: false, code: 'unmeasured', detail: `${role.id} has no evaluation` };
  const current = all.filter((e) => e.roleVersion === role.version);
  if (!current.length) return { ok: false, code: 'stale-evaluation', detail: `${role.id} v${role.version} has evaluations only for other versions` };
  const clean = current.filter((e) => e.contamination === 'clean');
  if (!clean.length) return { ok: false, code: 'contaminated', detail: `${role.id}: every evaluation is suspected of contamination` };
  const independent = clean.filter((e) => e.scorerId !== role.id);
  if (!independent.length) return { ok: false, code: 'self-scored', detail: `${role.id} scored itself` };
  const enough = independent.filter((e) => e.trials >= policy.minTrials);
  if (!enough.length) return { ok: false, code: 'too-few-trials', detail: `${role.id}: fewer than ${policy.minTrials} trials` };
  const scored = enough
    .map((e) => ({ e, lower: wilsonLower(e.passes, e.trials, policy.z) }))
    .sort((a, b) => b.lower - a.lower || (a.e.suiteDigest < b.e.suiteDigest ? -1 : 1));
  const best = scored[0];
  if (best.lower < policy.minLowerBound)
    return { ok: false, code: 'below-threshold', detail: `${role.id}: lower bound ${best.lower.toFixed(4)} < ${policy.minLowerBound}`, best };
  return { ok: true, best };
}

/**
 * Routes one task to one specialist role, or abstains with reasons.
 * Abstention is a normal outcome: a task nobody is measured to do well, or one
 * that needs decomposition (#611), goes to a person.
 */
export function route(task, rolesDoc, evaluations, policy = DEFAULT_POLICY) {
  const invalid = [...validateTask(task), ...validateRoles(rolesDoc), ...validateEvaluations(evaluations)];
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
  const unknown = task.actions.filter((a) => !TOOLS[a]);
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

  const measured = candidates.map((r) => ({ role: r, m: measure(r, evaluations, policy) }));
  const qualified = measured.filter((x) => x.m.ok).sort((a, b) => b.m.best.lower - a.m.best.lower || (a.role.id < b.role.id ? -1 : 1));
  if (!qualified.length) return abstain(measured.map((x) => ({ code: x.m.code, detail: x.m.detail })));
  if (qualified.length > 1 && qualified[0].m.best.lower - qualified[1].m.best.lower < policy.tieMargin)
    return abstain([{ code: 'ambiguous', detail: `${qualified[0].role.id} and ${qualified[1].role.id} are within ${policy.tieMargin}` }]);

  const { role, m } = qualified[0];
  const required = requiredReviewers(task, role, roles);
  if (!required.length) return abstain([{ code: 'no-independent-reviewer', detail: `${role.id} has no reviewer able to check this task` }]);
  const e = m.best.e;
  return {
    ...base,
    decision: 'route',
    roleId: role.id,
    roleVersion: role.version,
    evidence: { suiteId: e.suiteId, suiteDigest: e.suiteDigest, startingSha: e.startingSha, scorerId: e.scorerId, trials: e.trials, passes: e.passes, lowerBound: Number(m.best.lower.toFixed(6)) },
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
