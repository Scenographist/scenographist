// SCENO-INT-30 (#610). Run with `node --test scripts/intelligence/*.test.mjs`.
// Fixtures: fixtures/specialists/roles.json defines the nine roles over real
// repository paths; fixtures/specialists/evaluations.json stands in for the
// sealed evaluation results of SCENO-INT-29 (#609); scorecards.test.mjs covers the real link.
// Every Wilson lower bound asserted below was also computed independently
// with Python's math module (see docs/intelligence/specialists.md).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  CLASS_BARS, DEFAULT_POLICY, DOMAINS, FORBIDDEN_ACTIONS, REVIEW_SCHEMA, TASK_SCHEMA, TOOLS,
  checkReviews, digest, globMatcher, route, safePath, validateEvaluations, validatePolicy, validateRoles, validateTask, wilsonLower,
} from './specialists.mjs';

const here = (p) => fileURLToPath(new URL(p, import.meta.url));
const load = (name) => JSON.parse(readFileSync(here(`./fixtures/specialists/${name}`), 'utf8'));
const roles = () => load('roles.json');
const evals = () => load('evaluations.json');
const BASE = '9f0cde63ad632c58d2c03a0cfa8896b4de8438ce';
const task = (over = {}) => ({ schema: TASK_SCHEMA, id: 'task-1', baseSha: BASE, taskClass: 'routine', paths: ['shared/sound/portal.ts'], domains: [], actions: ['read_repo', 'run_tests', 'propose_patch'], ...over });
const codes = (d) => d.reasons.map((r) => r.code);

const PATCH = 'diff --git a/shared/sound/portal.ts b/shared/sound/portal.ts\n+// fixture change\n';
const review = (over = {}) => ({ schema: REVIEW_SCHEMA, taskId: 'task-1', reviewerRole: 'interop', reviewerIdentity: 'agent-b', authorIdentity: 'agent-a', baseSha: BASE, patchDigest: digest(PATCH), verdict: 'approve', findings: [], ...over });

test('contracts: the fixture roles document is valid and covers all nine domains exactly', () => {
  assert.deepEqual(validateRoles(roles()), []);
  assert.deepEqual(validateEvaluations(evals()), []);
  assert.deepEqual(roles().roles.map((r) => r.domain).sort(), [...DOMAINS].sort());
  for (const r of roles().roles) for (const t of Object.keys(r.tools)) assert.ok(TOOLS[t], `${r.id} ${t}`);
});

test('contracts: unknown fields, forbidden or unknown tools, unsafe commands and over-broad patches are refused', () => {
  const bad = roles();
  bad.extra = 1;
  bad.roles[0].tools.deploy = { maxSeconds: 1 };
  bad.roles[1].tools.shell = { maxSeconds: 1 };
  bad.roles[2].tools.run_tests.commands = ['npm test; curl example.com'];
  bad.roles[3].tools.propose_patch.paths = ['worker/**'];
  bad.roles[4].reviews = ['physics'];
  bad.roles[5].owns = ['../outside/**'];
  bad.roles.push({ ...bad.roles[6] });
  const found = validateRoles(bad).map((p) => p.code);
  for (const c of ['unknown-field', 'forbidden-tool', 'unknown-tool', 'unsafe-command', 'patch-outside-owned', 'self-review', 'unsafe-glob', 'duplicate-id']) assert.ok(found.includes(c), c);
  const missing = roles();
  missing.roles = missing.roles.filter((r) => r.domain !== 'physics');
  assert.deepEqual(validateRoles(missing).filter((p) => p.code === 'missing-domain'), [{ code: 'missing-domain', detail: 'physics' }]);
  for (const a of FORBIDDEN_ACTIONS) assert.equal(TOOLS[a], undefined, a);
});

test('helpers: globs, path safety and the Wilson bound match hand values', () => {
  assert.equal(globMatcher('shared/sound/**')('shared/sound/a/b.ts'), true);
  assert.equal(globMatcher('shared/sound/**')('shared/sound-effects/a.ts'), false);
  assert.equal(globMatcher('scripts/ci/*.test.mjs')('scripts/ci/x/y.test.mjs'), false);
  assert.equal(globMatcher('**/x.ts')('x.ts'), true);
  for (const p of ['../a', '/etc/passwd', 'a//b', 'a\\b', './a', 'a/./b']) assert.equal(safePath(p), false, p);
  // Python: 46/50 → 0.811615, 45/50 → 0.786395, 30/50 → 0.461812, 17/18 → 0.742422, 0/0 → 0.
  assert.equal(Number(wilsonLower(46, 50).toFixed(6)), 0.811615);
  assert.equal(Number(wilsonLower(45, 50).toFixed(6)), 0.786395);
  assert.equal(Number(wilsonLower(30, 50).toFixed(6)), 0.461812);
  assert.equal(Number(wilsonLower(17, 18).toFixed(6)), 0.742422);
  assert.equal(wilsonLower(0, 0), 0);
});

test('routing: a measured specialist is chosen, with its evidence, digests and required reviewers', () => {
  const d = route(task(), roles(), evals());
  assert.equal(d.decision, 'route');
  assert.equal(d.roleId, 'audio');
  assert.equal(d.roleVersion, 1);
const e = evals().results[6];
  assert.deepEqual(d.evidence, [{ taskClass: 'routine', suiteId: 'fixture-audio-v1', suiteDigest: e.suiteDigest, planDigest: e.planDigest, runDigest: e.runDigest, startingSha: BASE, scorerId: 'scorer-independent', model: e.model, runtime: e.runtime, budget: e.budget, trials: 50, passes: 46, interventions: 5, lowerBound: 0.811615 }]);
  assert.deepEqual(d.requiredReviewers, ['interop']);
  assert.equal(d.taskDigest, digest(task()));
  assert.equal(d.rolesDigest, digest(roles()));
  assert.deepEqual(d.policy, { ...DEFAULT_POLICY });
  assert.deepEqual(route(task(), roles(), evals()), d, 'deterministic');
});

test('routing: overlapping owners are decided by measurement, and a near tie abstains', () => {
  // client/src/components/sound is owned by audio (0.8116) and frontend (0.7864): margin 0.0252.
  const t = task({ paths: ['client/src/components/sound/sound-panel.tsx'] });
  assert.equal(route(t, roles(), evals()).roleId, 'audio');
  const tight = route(t, roles(), evals(), { ...DEFAULT_POLICY, tieMargin: 0.03 });
  assert.equal(tight.decision, 'abstain');
  assert.deepEqual(codes(tight), ['ambiguous']);
});

test('abstention: each unmeasured or untrustworthy evaluation gives its own reason', () => {
  const cases = [
    ['shared/native-cad/planar.ts', 'below-threshold'],
    ['native/render/x.ts', 'stale-evaluation'],
    ['gpu/sam3d/x.py', 'contaminated'],
    ['shared/xr/calibration.ts', 'self-scored'],
    ['shared/export/usd.ts', 'too-few-trials'],
  ];
  for (const [path, code] of cases) {
    const d = route(task({ paths: [path] }), roles(), evals());
    assert.equal(d.decision, 'abstain', path);
    assert.deepEqual(codes(d), [code], path);
    assert.equal(d.roleId, null);
  }
  const none = evals();
  none.results = none.results.filter((e) => e.roleId !== 'audio');
  assert.deepEqual(codes(route(task(), roles(), none)), ['unmeasured']);
});

test('class bars: the proposal\'s L3 rates apply per class of work, on top of the Wilson floor', () => {
  assert.deepEqual({ ...CLASS_BARS }, { routine: 0.9, 'isolated-feature': 0.85, ci: 0.85, numerical: 0.85, 'cross-file': 0.8, security: 1, provenance: 1 });
  const at = (taskClass, passes, trials) => {
    const e = evals();
    Object.assign(e.results[6], { taskClass, passes, trials });
    const d = route(task({ taskClass }), roles(), e);
    return d.decision === 'route' ? 'route' : codes(d).join();
  };
  // Just under and exactly at each bar. 42/50 was routed before the bars existed.
  for (const [c, under, met] of [['routine', 89, 90], ['isolated-feature', 84, 85], ['ci', 84, 85], ['numerical', 84, 85], ['cross-file', 79, 80], ['security', 99, 100], ['provenance', 99, 100]]) {
    assert.equal(at(c, under, 100), 'below-class-bar', c);
    assert.equal(at(c, met, 100), 'route', c);
  }
  assert.equal(at('routine', 42, 50), 'below-class-bar');
  // The floor still applies: 40/50 is 80%, but its lower bound is 0.67.
  assert.equal(at('cross-file', 40, 50), 'below-threshold');
  // A result for one class says nothing about another.
  assert.deepEqual(codes(route(task({ taskClass: 'numerical' }), roles(), evals())), ['unmeasured-class']);
  assert.deepEqual(codes(route(task({ taskClass: 'easy' }), roles(), evals())), ['invalid-input']);
});

test('class bars: a security-guarded path also needs perfect security evidence, whatever class the task claims', () => {
  const t = task({ paths: ['worker/auth/session.ts'] });
  assert.deepEqual(route(t, roles(), evals()).evidence.map((e) => [e.taskClass, e.passes]), [['routine', 48], ['security', 50]]);
  const e = evals();
  e.results.at(-1).passes = 49;
  assert.deepEqual(codes(route(t, roles(), e)), ['below-class-bar']);
  e.results.pop();
  assert.deepEqual(codes(route(t, roles(), e)), ['unmeasured-class']);
});

test('repeated runs: the worst usable result counts, so retrying until one passes does not route', () => {
  const e = evals();
  e.results.push({ ...e.results[6], runDigest: digest('a second run'), passes: 44 });
  assert.deepEqual(codes(route(task(), roles(), e)), ['below-class-bar']);
  e.results.at(-1).passes = 45;
  assert.equal(route(task(), roles(), e).evidence[0].passes, 45);
  e.results.push({ ...e.results[6] });
  assert.match(route(task(), roles(), e).reasons[0].detail, /duplicate-result/);
});

test('budgets: results under different budgets are never ranked or combined', () => {
  const t = task({ paths: ['client/src/components/sound/sound-panel.tsx'] }); // audio and frontend both own it
  const e = evals();
  const frontend = e.results.find((x) => x.roleId === 'frontend');
  frontend.budget.maxToolCalls = 200;
  assert.deepEqual(codes(route(t, roles(), e)), ['budget-mismatch']);
  frontend.passes = 30; // a rival that falls short was still measured under another budget
  assert.deepEqual(codes(route(t, roles(), e)), ['budget-mismatch']);
  const own = evals();
  own.results.push({ ...own.results[6], runDigest: digest('a second run'), budget: { ...own.results[6].budget, maxWallMs: 1 } });
  assert.deepEqual(codes(route(task(), roles(), own)), ['budget-mismatch']);
  for (const budget of [undefined, {}, { maxSeconds: 900 }, { ...e.results[6].budget, extra: 1 }]) {
    const x = evals();
    x.results[6].budget = budget;
    assert.deepEqual(validateEvaluations(x).map((p) => p.code), ['budget']);
  }
});

test('models: results of two models, two builds or two runtimes are never pooled', () => {
  for (const edit of [(x) => { x.model.id = 'other'; }, (x) => { x.model.digest = digest('another file'); }, (x) => { x.runtime.version = '2'; }, (x) => { x.runtime.name = 'other'; }]) {
    const e = evals();
    const again = structuredClone(e.results[6]);
    edit(again);
    e.results.push({ ...again, runDigest: digest('a second run') });
    assert.deepEqual(validateEvaluations(e), []);
    assert.deepEqual(codes(route(task(), roles(), e)), ['mixed-models']);
    // The results of the model that will run are enough on their own.
    e.results.splice(6, 1);
    const { model, runtime } = route(task(), roles(), e).evidence[0];
    assert.deepEqual({ model, runtime }, { model: again.model, runtime: again.runtime });
  }
});

test('models: two classes or two rival roles measured with different models do not route', () => {
  const other = (match) => { const e = evals(); for (const x of e.results.filter(match)) x.model = { ...x.model, id: 'other' }; return e; };
  const sound = task({ paths: ['client/src/components/sound/sound-panel.tsx'] }); // audio and frontend both own it
  assert.equal(route(sound, roles(), evals()).decision, 'route');
  assert.deepEqual(codes(route(sound, roles(), other((x) => x.roleId === 'frontend'))), ['mixed-models']);
  // A path that security must review needs a security result as well.
  const e = evals();
  const [routine] = e.results.filter((x) => x.roleId === 'audio' && x.taskClass === 'routine');
  e.results.push({ ...structuredClone(routine), taskClass: 'security', runDigest: digest('security'), passes: routine.trials });
  const guarded = roles();
  guarded.roles.find((r) => r.domain === 'security').mustReview.push('shared/sound/**');
  const both = route(task(), guarded, e);
  assert.equal(both.decision, 'route', JSON.stringify(both.reasons));
  e.results.at(-1).model.id = 'other';
  assert.deepEqual(codes(route(task(), guarded, e)), ['mixed-models']);
});

test('interventions: always recorded, and enforced once the owner sets a limit', () => {
  assert.equal(DEFAULT_POLICY.maxInterventionRate, null);
  assert.equal(route(task(), roles(), evals()).evidence[0].interventions, 5);
  const limit = (maxInterventionRate) => route(task(), roles(), evals(), { ...DEFAULT_POLICY, maxInterventionRate });
  assert.equal(limit(0.1).decision, 'route'); // 5/50 is exactly 0.1
  assert.deepEqual(codes(limit(0.09)), ['too-many-interventions']);
  for (const interventions of [undefined, -1, 51]) {
    const x = evals();
    x.results[6].interventions = interventions;
    assert.deepEqual(validateEvaluations(x).map((p) => p.code), ['interventions']);
  }
});

test('policy and record versions: a missing bar, an unknown field or a v1 record abstains', () => {
  assert.deepEqual(validatePolicy(DEFAULT_POLICY), []);
  const { routine, ...noRoutine } = CLASS_BARS;
  const { maxInterventionRate, ...noLimit } = DEFAULT_POLICY;
  for (const p of [{ ...DEFAULT_POLICY, classBars: noRoutine }, noLimit, { ...DEFAULT_POLICY, extra: 1 }, { ...DEFAULT_POLICY, minLowerBound: NaN }, null])
    assert.ok(codes(route(task(), roles(), evals(), p)).every((c) => c === 'invalid-input'));
  assert.deepEqual(codes(route(task(), roles(), { ...evals(), schema: 'sceno.intelligence.role-evaluations/v1' })), ['invalid-input']);
  assert.deepEqual(validateEvaluations({ ...evals(), results: [null] }).map((p) => p.code), ['not-object']);
  const own = evals();
  own.results[6].scorerId = own.results[6].producedBy;
  assert.deepEqual(codes(route(task(), roles(), own)), ['self-scored']);
});

test('abstention: forbidden, unknown, unowned, spanning and out-of-bounds work is never routed', () => {
  assert.deepEqual(codes(route(task({ actions: ['propose_patch', 'merge'] }), roles(), evals())), ['forbidden-action']);
  assert.deepEqual(codes(route(task({ actions: ['deploy', 'spend', 'read_secret'] }), roles(), evals())), ['forbidden-action', 'forbidden-action', 'forbidden-action']);
  assert.deepEqual(codes(route(task({ actions: ['shell'] }), roles(), evals())), ['unknown-action']);
  assert.deepEqual(route(task({ paths: ['replit.md'] }), roles(), evals()).reasons, [{ code: 'unowned-path', detail: 'replit.md' }]);
  const spanning = route(task({ paths: ['shared/sound/portal.ts', 'shared/export/usd.ts'] }), roles(), evals());
  assert.deepEqual(spanning.reasons, [{ code: 'needs-decomposition', detail: 'no single role owns every path with every action; owners: audio, interop' }]);
  // Security owns CI workflows for review but may not patch them: production CI is never weakened by a specialist.
  const ci = route(task({ paths: ['.github/workflows/ci.yml'] }), roles(), evals());
  assert.deepEqual(codes(ci), ['outside-tool-bounds']);
  assert.equal(route(task({ paths: ['.github/workflows/ci.yml'], actions: ['read_repo'] }), roles(), evals()).roleId, 'security');
  const tooMany = task({ paths: Array.from({ length: 21 }, (_, i) => `shared/sound/f${i}.ts`) });
  assert.deepEqual(codes(route(tooMany, roles(), evals())), ['outside-tool-bounds']);
});

test('abstention: invalid input is refused before any routing', () => {
  for (const t of [task({ baseSha: 'main' }), task({ paths: ['../x'] }), task({ domains: ['music'] }), task({ extra: true }), null])
    assert.ok(codes(route(t, roles(), evals())).every((c) => c === 'invalid-input'));
  const tampered = evals();
  tampered.results[6].passes = 60;
  assert.equal(route(task(), roles(), tampered).decision, 'abstain');
});

test('security review is required wherever a task touches auth, migrations or CI', () => {
  const t = task({ paths: ['worker/auth/session.ts'] });
  const d = route(t, roles(), evals());
  assert.equal(d.roleId, 'security');
  assert.deepEqual(d.requiredReviewers, ['frontend']);
  const fe = route(task({ paths: ['client/src/pages/home.tsx'] }), roles(), evals());
  assert.equal(fe.roleId, 'frontend');
  assert.deepEqual(fe.requiredReviewers, ['security']);
  // A mustReview glob adds its role on top of the author's own reviewer.
  const r = roles();
  r.roles.find((x) => x.id === 'security').mustReview.push('shared/sound/**');
  // Guarding the path also asks audio for security evidence, which it does not have.
  assert.deepEqual(codes(route(task(), r, evals())), ['unmeasured-class']);
  const e = evals();
  e.results.push({ ...e.results.at(-1), roleId: 'audio' });
  const both = route(task(), r, e);
  assert.equal(both.roleId, 'audio');
  assert.deepEqual(both.requiredReviewers, ['interop', 'security']);
  assert.equal(checkReviews(both, PATCH, [review()]).accepted, false);
  assert.equal(checkReviews(both, PATCH, [review(), review({ reviewerRole: 'security', reviewerIdentity: 'agent-c' })]).accepted, true);
});

test('independent review: an exact-patch approval by the required reviewer is accepted', () => {
  const d = route(task(), roles(), evals());
  const r = checkReviews(d, PATCH, [review()]);
  assert.deepEqual(r, { schema: 'sceno.intelligence.review-check/v1', taskId: 'task-1', baseSha: BASE, patchDigest: digest(PATCH), accepted: true, approvals: ['interop'], reasons: [] });
});

test('independent review: self-review, same identity, stale patch, other base, rejection and missing reviewers are refused', () => {
  const d = route(task(), roles(), evals());
  const cases = [
    [[review({ reviewerRole: 'audio' })], 'self-review'],
    [[review({ reviewerIdentity: 'agent-a' })], 'same-identity'],
    [[review({ patchDigest: digest(`${PATCH}+// later edit\n`) })], 'stale-review'],
    [[review({ baseSha: '0'.repeat(40) })], 'other-base'],
    [[review({ verdict: 'reject', findings: ['changes gain units'] })], 'rejected'],
    [[review({ taskId: 'task-2' })], 'other-task'],
    [[review({ extra: 1 })], 'invalid-review'],
    [[], 'missing-review'],
  ];
  for (const [reviews, code] of cases) {
    const r = checkReviews(d, PATCH, reviews);
    assert.equal(r.accepted, false, code);
    assert.ok(r.reasons.some((x) => x.code === code), `${code}: ${JSON.stringify(r.reasons)}`);
  }
  // Approving the old patch does not carry over to an edited one.
  assert.equal(checkReviews(d, `${PATCH}+// edit\n`, [review()]).accepted, false);
  // An abstention can never be accepted, whatever reviews say.
  assert.equal(checkReviews(route(task({ actions: ['merge'] }), roles(), evals()), PATCH, [review()]).accepted, false);
});

test('CLI: route exits 0 when routed, 3 on abstention and 2 on unreadable input', () => {
  const dir = mkdtempSync(join(tmpdir(), 'specialists-'));
  const write = (name, v) => { const p = join(dir, name); writeFileSync(p, JSON.stringify(v)); return p; };
  const rolesPath = here('./fixtures/specialists/roles.json');
  const evalsPath = here('./fixtures/specialists/evaluations.json');
  const run = (taskPath) => spawnSync(process.execPath, [here('./specialists.mjs'), 'route', '--task', taskPath, '--roles', rolesPath, '--evaluations', evalsPath], { encoding: 'utf8' });
  const ok = run(write('t.json', task()));
  assert.equal(ok.status, 0);
  assert.equal(JSON.parse(ok.stdout).roleId, 'audio');
  assert.equal(run(write('a.json', task({ actions: ['deploy'] }))).status, 3);
  assert.equal(run(join(dir, 'missing.json')).status, 2);
  const v = spawnSync(process.execPath, [here('./specialists.mjs'), 'validate-roles', '--roles', rolesPath], { encoding: 'utf8' });
  assert.equal(v.status, 0);
});
