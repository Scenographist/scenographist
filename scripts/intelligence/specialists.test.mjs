// SCENO-INT-30 (#610). Run with `node --test scripts/intelligence/*.test.mjs`.
// Fixtures: fixtures/specialists/roles.json defines the nine roles over real
// repository paths; fixtures/specialists/evaluations.json stands in for the
// sealed evaluation results of SCENO-INT-29 (#609), which does not exist yet.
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
  DEFAULT_POLICY, DOMAINS, FORBIDDEN_ACTIONS, REVIEW_SCHEMA, TASK_SCHEMA, TOOLS,
  checkReviews, digest, globMatcher, route, safePath, validateEvaluations, validateRoles, validateTask, wilsonLower,
} from './specialists.mjs';

const here = (p) => fileURLToPath(new URL(p, import.meta.url));
const load = (name) => JSON.parse(readFileSync(here(`./fixtures/specialists/${name}`), 'utf8'));
const roles = () => load('roles.json');
const evals = () => load('evaluations.json');
const BASE = '9f0cde63ad632c58d2c03a0cfa8896b4de8438ce';
const task = (over = {}) => ({ schema: TASK_SCHEMA, id: 'task-1', baseSha: BASE, paths: ['shared/sound/portal.ts'], domains: [], actions: ['read_repo', 'run_tests', 'propose_patch'], ...over });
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
  assert.deepEqual(d.evidence, { suiteId: 'fixture-audio-v1', suiteDigest: evals().results[6].suiteDigest, startingSha: BASE, scorerId: 'scorer-independent', trials: 50, passes: 46, lowerBound: 0.811615 });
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
  const both = route(task(), r, evals());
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
