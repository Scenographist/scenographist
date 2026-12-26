// Pin and checkout-credential checks for scripts/ci/action-pins.mjs (#466).
// Run with `node --test scripts/ci/*.test.mjs` (no npm install needed).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkAll, checkWorkflow, readWorkflows } from './action-pins.mjs';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const SCRIPT = fileURLToPath(new URL('./action-pins.mjs', import.meta.url));
const SHA = 'a'.repeat(40);
const OTHER = 'b'.repeat(40);

/** A one-job workflow around the given step lines (six-space step indent). */
const wf = (...steps) => ['name: T', 'on: push', 'jobs:', '  j:', '    runs-on: ubuntu-latest', '    steps:', ...steps, ''].join('\n');
const GOOD_CHECKOUT = [`      - uses: actions/checkout@${SHA} # v4.4.0`, '        with:', '          persist-credentials: false'];
const problems = (...steps) => checkWorkflow(wf(...steps), 't.yml').problems;

test('the repository workflows: every reference pinned, every checkout without credentials', () => {
  const workflows = readWorkflows(join(ROOT, '.github/workflows'));
  const names = workflows.map((w) => w.file.split('/').pop());
  const tracked = ['ci.yml', 'design-acceptance.yml', 'draw-input.yml', 'experience-geometry.yml', 'experience-studio.yml', 'review-walkthrough.yml'];
  for (const f of [...tracked, 'receiver-compatibility.yml']) assert.ok(names.includes(f), f);
  const r = checkAll(workflows);
  assert.deepEqual(r.problems, []);
  // #466 counted 53 references and 20 checkouts in those six files; #467
  // then added setup-node and setup-python to workflow-lint (53 + 2).
  // Merging main added the studio-e2e reconcile job: one checkout and one
  // download-artifact (55 + 2).
  const six = r.refs.filter((x) => tracked.includes(x.file.split('/').pop()));
  const receiver = r.refs.filter((x) => x.file.endsWith('/receiver-compatibility.yml'));
  assert.equal(receiver.length, 5);
  assert.equal(receiver.filter((x) => x.action === 'actions/checkout').length, 2);
  // #478 adds exactly one checkout and one setup-node for device-software.
  // #588 adds two pinned upload-artifact steps (intelligence sidecars) (59 + 2).
  assert.equal(six.length, 61);
  const ciText = workflows.find((w) => w.file.endsWith('/ci.yml')).text;
  const lint = ciText.slice(ciText.indexOf('\n  workflow-lint:\n'), ciText.indexOf('\n  mvr-interop:\n'));
  assert.deepEqual(lint.match(/uses: actions\/setup-(node|python)@/g), ['uses: actions/setup-node@', 'uses: actions/setup-python@']);
  assert.equal(six.length - 8, 53);
  assert.equal(six.filter((x) => x.action === 'actions/checkout').length, 22);
  // Nothing was missed by the reader: every `uses:` line is one recognised reference.
  const raw = workflows.reduce((n, w) => n + w.text.split('\n').filter((l) => /^\s*(-\s+)?uses:/.test(l)).length, 0);
  assert.equal(r.refs.length, raw);
  assert.equal(r.checkouts, r.refs.filter((x) => x.action === 'actions/checkout').length);
});

test('pass: pinned references, with and without a step name', () => {
  assert.deepEqual(problems(...GOOD_CHECKOUT, `      - uses: actions/setup-node@${SHA} # v4`, '        with:', '          node-version: 22'), []);
  assert.deepEqual(problems('      - name: Checkout', `        uses: "actions/checkout@${SHA}" # v4.4.0`, '        with:', '          fetch-depth: 2', '          persist-credentials: false # no token on disk'), []);
  assert.deepEqual(problems(`      - uses: owner/repo/sub/path@${SHA} # 1.2.3`, '      - uses: ./.github/actions/local', `      - uses: docker://ghcr.io/example/image@sha256:${'c'.repeat(64)}`), []);
  const r = checkWorkflow(wf(...GOOD_CHECKOUT), 't.yml');
  assert.equal(r.refs.length, 1);
  assert.equal(r.checkouts, 1);
  assert.deepEqual({ ...r.refs[0] }, { file: 't.yml', line: 7, action: 'actions/checkout', repo: 'actions/checkout', sha: SHA, tag: 'v4.4.0' });
});

test('fail: an unpinned reference, in every mutable form', () => {
  for (const ref of ['actions/setup-node@v4', 'actions/setup-node@v4.4.0', 'actions/setup-node@main', 'actions/setup-node', `actions/setup-node@${SHA.slice(0, 7)}`, `actions/setup-node@${SHA.toUpperCase()}`, 'docker://alpine:3.20', "'actions/setup-node@v4'"]) {
    const p = problems(`      - uses: ${ref}`);
    assert.equal(p.length, 1, ref);
    assert.match(p[0], /^t\.yml:7: .*not pinned/, ref);
  }
  // A SHA-looking comment after a tag does not make it pinned.
  assert.equal(problems(`      - uses: actions/setup-node@v4 # ${SHA}`).length, 1);
  // Reusable workflows at job level count too.
  assert.equal(checkWorkflow(['jobs:', '  call:', '    uses: owner/repo/.github/workflows/x.yml@main', ''].join('\n')).problems.length, 1);
});

test('fail: a pinned reference without its tag comment', () => {
  for (const tail of ['', ' #', ' # latest', ' # pinned', ' # v4 extra words']) {
    const p = problems(`      - uses: actions/setup-node@${SHA}${tail}`);
    assert.equal(p.length, 1, JSON.stringify(tail));
    assert.match(p[0], /release tag as a trailing comment/, JSON.stringify(tail));
  }
});

test('fail: checkout without persist-credentials: false', () => {
  const checkout = `      - uses: actions/checkout@${SHA} # v4.4.0`;
  const cases = {
    'no with': [checkout],
    'with, key absent': [checkout, '        with:', '          fetch-depth: 2'],
    'true': [checkout, '        with:', '          persist-credentials: true'],
    'expression': [checkout, '        with:', '          persist-credentials: ${{ false }}'],
    'commented out': [checkout, '        with:', '          # persist-credentials: false', '          fetch-depth: 2'],
    'under env, not with': [checkout, '        env:', '          persist-credentials: false'],
    'on the next step only': [checkout, `      - uses: actions/setup-node@${SHA} # v4`, '        with:', '          persist-credentials: false'],
    'named step, key absent': ['      - name: Checkout', `        uses: actions/checkout@${SHA} # v4.4.0`, '        with:', '          fetch-depth: 2'],
  };
  for (const [name, steps] of Object.entries(cases)) {
    const p = problems(...steps);
    assert.equal(p.length, 1, name);
    assert.match(p[0], /persist-credentials: false/, name);
  }
  // The text inside a block scalar is a value, not a key of `with:`.
  const hidden = {
    'inside a sparse-checkout block scalar': [checkout, '        with:', '          sparse-checkout: |', '            scripts/ci', '            persist-credentials: false'],
    'inside a block scalar that comes first': [checkout, '        with:', '          sparse-checkout: |', '            persist-credentials: false', '          fetch-depth: 2'],
    'inside a folded scalar': [checkout, '        with:', '          ref: >-', '            persist-credentials: false'],
    'set false, then set true': [checkout, '        with:', '          persist-credentials: false', '          persist-credentials: true'],
    'quoted key': [checkout, '        with:', '          "persist-credentials": false'],
    'a sub-path of the checkout repository': [`      - uses: actions/checkout/.@${SHA} # v4.4.0`],
  };
  for (const [name, steps] of Object.entries(hidden)) {
    const p = problems(...steps);
    assert.equal(p.length, 1, name);
    assert.match(p[0], /persist-credentials: false/, name);
  }
  assert.equal(checkWorkflow(wf(`      - uses: actions/checkout/.@${SHA} # v4.4.0`), 't.yml').checkouts, 1);
  // Negative control: a real sparse checkout with the key beside the block scalar passes.
  assert.deepEqual(problems(checkout, '        with:', '          sparse-checkout: |', '            scripts/ci', '            docs', '          persist-credentials: false'), []);
  assert.deepEqual(problems(checkout, '        with:', '          persist-credentials: false', '          sparse-checkout: |', '            scripts/ci'), []);
  // Unpinned and credential-persisting: both are reported.
  assert.equal(problems('      - uses: actions/checkout@v4').length, 2);
  // Negative control: the key on a later step's `with` does not hide a second bad checkout.
  assert.equal(problems(...GOOD_CHECKOUT, checkout).length, 1);
});

test('fail closed: a `uses` this reader cannot place', () => {
  assert.equal(problems(`      - { uses: actions/setup-node@${SHA} }`).length, 1);
  assert.equal(problems(`      - "uses": actions/setup-node@${SHA} # v4`).length, 1);
  assert.equal(problems('      - uses:').length, 1);
  assert.equal(problems(`      - steps: [uses: actions/setup-node@${SHA}]`).length, 1);
  // Spellings of the key that do not contain the plain word at line start.
  const spelled = {
    'complex key': ['      - ? uses', '        : actions/setup-node@v4'],
    'complex key on the dash line': ['      -', '        ? uses', '        : actions/setup-node@v4'],
    'escaped quoted key': ['      - "u\\x73es": actions/setup-node@v4'],
    'escaped quoted key, named step': ['      - name: Node', '        "\\u0075ses": actions/setup-node@v4'],
    'escaped quoted key in a flow mapping': ['      - {"u\\x73es": actions/setup-node@v4}'],
    'tagged key': ['      - !!str uses: actions/setup-node@v4'],
    'anchored key': ['      - &k uses: actions/setup-node@v4'],
  };
  for (const [name, steps] of Object.entries(spelled)) assert.ok(problems(...steps).length >= 1, name);
  assert.match(problems(...spelled['complex key'])[0], /^t\.yml:7: complex mapping key/);
  assert.match(problems(...spelled['escaped quoted key'])[0], /^t\.yml:7: double-quoted key with an escape/);
  // Negative control: a quoted key without an escape, and escapes in values, are fine.
  assert.deepEqual(problems('      - "name": Plain', '        run: echo "a\\tb"', '      - name: "tab\\there"', '        run: \'printf "%s\\n" "$X"\''), []);
  // Negative control: the word in a comment or a run script is not a reference.
  assert.deepEqual(problems('      # uses: actions/setup-node@v4', '      - run: echo "this job uses node"'), []);
});

test('fail: one action at two SHAs, or one SHA under two tags', () => {
  const a = { file: 'a.yml', text: wf(`      - uses: actions/setup-node@${SHA} # v4.4.0`) };
  assert.deepEqual(checkAll([a, { file: 'b.yml', text: a.text }]).problems, []);
  const twoShas = checkAll([a, { file: 'b.yml', text: wf(`      - uses: actions/setup-node@${OTHER} # v4.4.0`) }]).problems;
  assert.equal(twoShas.length, 1);
  assert.match(twoShas[0], /^b\.yml:7: actions\/setup-node is pinned to b{40} here but a{40} at a\.yml:7$/);
  const twoTags = checkAll([a, { file: 'b.yml', text: wf(`      - uses: actions/setup-node@${SHA} # v4.3.0`) }]).problems;
  assert.equal(twoTags.length, 1);
  assert.match(twoTags[0], /commented v4\.3\.0 here but v4\.4\.0/);
});

test('CLI: exit 0 on the repository, 1 when an unpinned reference is added', () => {
  const run = (args, cwd = ROOT) => {
    try {
      execFileSync(process.execPath, [SCRIPT, ...args], { cwd, stdio: 'pipe', env: { ...process.env, GITHUB_STEP_SUMMARY: '' } });
      return 0;
    } catch (error) {
      return error.status;
    }
  };
  assert.equal(run([]), 0);
  const dir = mkdtempSync(join(tmpdir(), 'action-pins-test-'));
  try {
    const ci = readFileSync(join(ROOT, '.github/workflows/ci.yml'), 'utf8');
    const copy = join(dir, 'ci.yml');
    writeFileSync(copy, ci);
    assert.equal(run([copy]), 0);
    // The real ci.yml with one unpinned step appended to its last job.
    writeFileSync(copy, `${ci.trimEnd()}\n      - uses: actions/setup-node@v4\n`);
    assert.equal(run([copy]), 1);
    // The real ci.yml with one checkout's credentials line removed.
    const stripped = ci.replace('          persist-credentials: false\n', '');
    assert.notEqual(stripped, ci);
    writeFileSync(copy, stripped);
    assert.equal(run([copy]), 1);
    assert.equal(run([join(dir, 'missing.yml')]), 1);
    assert.equal(run([], dir), 1, 'no workflow directory');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('composite actions under .github/actions are read with the workflows', () => {
  const dir = mkdtempSync(join(tmpdir(), 'action-pins-test-'));
  const run = () => {
    try {
      execFileSync(process.execPath, [SCRIPT], { cwd: dir, stdio: 'pipe', env: { ...process.env, GITHUB_STEP_SUMMARY: '' } });
      return 0;
    } catch (error) {
      return error.status;
    }
  };
  const composite = (ref) => ['name: Local', 'runs:', '  using: composite', '  steps:', `    - uses: ${ref}`, ''].join('\n');
  try {
    mkdirSync(join(dir, '.github/workflows'), { recursive: true });
    mkdirSync(join(dir, '.github/actions/setup/nested'), { recursive: true });
    writeFileSync(join(dir, '.github/workflows/ci.yml'), wf(...GOOD_CHECKOUT));
    assert.equal(run(), 0, 'no composite actions');
    writeFileSync(join(dir, '.github/actions/setup/action.yml'), composite(`actions/setup-node@${SHA} # v4.4.0`));
    assert.equal(run(), 0, 'pinned composite action');
    assert.deepEqual(readWorkflows(join(dir, '.github/workflows')).map((w) => w.file.slice(dir.length + 1)), ['.github/workflows/ci.yml', '.github/actions/setup/action.yml']);
    writeFileSync(join(dir, '.github/actions/setup/nested/action.yaml'), composite('actions/setup-node@v4'));
    assert.equal(run(), 1, 'unpinned reference in a nested composite action');
    const r = checkAll(readWorkflows(join(dir, '.github/workflows')));
    assert.equal(r.problems.length, 1);
    assert.match(r.problems[0], /\.github\/actions\/setup\/nested\/action\.yaml:5: actions\/setup-node@v4 is not pinned/);
    // Negative control: another YAML file beside an action is not an action definition.
    rmSync(join(dir, '.github/actions/setup/nested/action.yaml'));
    writeFileSync(join(dir, '.github/actions/setup/nested/notes.yml'), composite('actions/setup-node@v4'));
    assert.equal(run(), 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('workflow-lint runs this check and dependabot keeps the pins maintained', () => {
  const ci = readFileSync(join(ROOT, '.github/workflows/ci.yml'), 'utf8');
  const lint = ci.slice(ci.indexOf('\n  workflow-lint:\n'), ci.indexOf('\n  mvr-interop:\n'));
  assert.ok(lint.includes('      - run: node scripts/ci/action-pins.mjs\n'));
  const dependabot = readFileSync(join(ROOT, '.github/dependabot.yml'), 'utf8');
  assert.match(dependabot, /^version: 2$/m);
  assert.match(dependabot, /^ {2}- package-ecosystem: github-actions$/m);
  assert.match(dependabot, /^ {6}interval: weekly$/m);
  assert.match(dependabot, /^ {4}groups:$/m);
});

test('dependency review is pinned, pull-request only and outside ci-gate', () => {
  const text = readFileSync(join(ROOT, '.github/workflows/dependency-review.yml'), 'utf8');
  assert.match(text, /^on:\n {2}pull_request:\npermissions:\n {2}contents: read$/m);
  assert.match(text, /^ {6}- uses: actions\/dependency-review-action@[0-9a-f]{40} # v\d+\.\d+\.\d+\n {8}with:\n {10}fail-on-severity: low\n(?: {10}#.*\n)* {10}fail-on-scopes: runtime, development, unknown\n {10}comment-summary-in-pr: never\n$/m);
  // The threshold matches the blocking audit's (`--audit-level=low`), the scopes are pinned above, and nothing softens the step.
  assert.equal(text.match(/fail-on-severity:/g).length, 1);
  for (const key of ['continue-on-error', 'allow-ghsas', 'allow-dependencies-licenses', 'warn-only', 'config-file']) assert.ok(!text.includes(key), key);
  const ci = readFileSync(join(ROOT, '.github/workflows/ci.yml'), 'utf8');
  assert.ok(!ci.includes('dependency-review'));
});
