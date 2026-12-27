// The "model" in every test is a script. These tests show what the session
// allows and refuses. They say nothing about any model's ability.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { runSubtask } from './agent-run.mjs';
import { CEILING, SessionError, readAction, runSession } from './agent-session.mjs';
import { runStrictCommand, strictIsolationAvailable } from './isolated-command.mjs';
import { recordDigest } from './schemas.mjs';
import { digest, route, TASK_SCHEMA, validateRoles } from './specialists.mjs';
import { decompose } from './team.mjs';
import { TeamStore } from './team-store.mjs';

const load = (name) => JSON.parse(readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8'));
const registry = load('local-runtime/registry.json');
const fixtureModel = { id: 'fixture-echo', digest: registry.models[0].weights.sha256 };
/** The recorded results as if this model had been measured in this runtime. A role may only run what was measured. */
const measuredWith = (model, runtime) => { const doc = load('specialists/evaluations.json'); for (const e of doc.results) { e.model = { ...model, generation: null }; e.runtime = runtime; } return doc; };
const evaluations = measuredWith(fixtureModel, { name: 'fixture-runtime', version: '1' });
const FUNCTIONS = { geometry: ['opening_volume'], audio: ['tick_to_sample'] };
const roles = load('specialists/roles.json');
for (const role of roles.roles) if (FUNCTIONS[role.id]) role.tools.calculate = { maxSeconds: 5, functions: FUNCTIONS[role.id] };

const FILE = 'shared/sound/portal.ts';
const ACTIONS = ['read_repo', 'search_repo', 'read_receipt', 'run_tests', 'propose_patch', 'calculate'];
const TEST_COMMAND = 'npm run test:client';
const git = (cwd, ...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.test', '-c', 'commit.gpgsign=false', ...args], { cwd, encoding: 'utf8' }).trim();

function repository(t) {
  const repo = mkdtempSync(join(tmpdir(), 'agent-session-'));
  t.after(() => rmSync(repo, { recursive: true, force: true }));
  git(repo, 'init', '-q', '-b', 'main');
  const files = {
    [FILE]: 'export const portalGain = 0.5;\nexport const portalDelayMs = 40;\n',
    'shared/lens/frame.ts': 'export const frame = 1;\n',
    '.env': 'SECRET_portalGain=1\n',
  };
  for (const [path, body] of Object.entries(files)) { mkdirSync(dirname(join(repo, path)), { recursive: true }); writeFileSync(join(repo, path), body); }
  git(repo, 'add', '-A');
  git(repo, 'commit', '-q', '-m', 'base');
  return { repo, sha: git(repo, 'rev-parse', 'HEAD') };
}

/** A runtime that plays the given answers in order. An answer may be a function of the prompt it was shown. */
function scripted(answers, { tokens = 10 } = {}) {
  const prompts = [];
  let loads = 0;
  return {
    prompts, loads: () => loads,
    info: () => ({ name: 'fixture-runtime', version: '1', endpoint: 'inproc:script' }),
    async load() { loads++; },
    async generate({ prompt, signal }) {
      const shown = JSON.parse(prompt);
      prompts.push(shown);
      const next = answers[Math.min(prompts.length, answers.length) - 1];
      const answer = typeof next === 'function' ? await next(shown, signal) : next;
      return { text: typeof answer === 'string' ? answer : JSON.stringify(answer), outputTokens: tokens };
    },
    async unload() { loads--; },
  };
}
const use = (tool, args = {}) => ({ action: 'tool', tool, args });
const finish = (text, evidence, confidence = 'high') => ({ action: 'finish', summary: 'Done.', claims: [{ text, evidence, confidence }] });

function setup(t, over = {}) {
  const { repo, sha } = repository(t);
  const task = { schema: TASK_SCHEMA, id: 'portal', baseSha: sha, taskClass: 'routine', domains: [], paths: [FILE], actions: ACTIONS, ...over };
  const decision = route(task, roles, evaluations);
  const run = (answers, more = {}) => {
    const adapter = Array.isArray(answers) ? scripted(answers) : answers;
    return runSession({ task, decision, roles, registry, model: fixtureModel, adapter, workspace: repo, repo, agentId: 'agent-audio-1', killSwitch: () => false,
      clock: { now: () => 0 }, trustedFixtureCommands: true, ...more }).then((out) => ({ ...out, adapter }));
  };
  return { repo, sha, task, decision, run };
}
const ending = ({ record }) => `${record.outcome}: ${record.reason}`;
const refusals = ({ transcript }) => transcript.filter((row) => row.refused).map((row) => row.refused);
const passing = { [TEST_COMMAND]: { argv: [process.execPath, '-e', ''], timeoutMs: 20_000 } };

test('a grounded answer completes, repeats exactly, and its record holds digests rather than text', async (t) => {
  const f = setup(t);
  assert.equal(f.decision.roleId, 'audio');
  const script = [
    use('search_repo', { text: 'portalDelayMs' }), use('read_repo', { path: FILE, from: 2, lines: 1 }),
    use('calculate', { function: 'tick_to_sample', input: { tick: 40, ticksPerSecond: 1000, sampleRate: 48_000 } }),
    finish('The delay is 40 ms, which is 1920 samples.', ['c2', 'c3']),
  ];
  const out = await f.run(script);
  assert.equal(ending(out), 'completed: candidate-for-review');
  assert.deepEqual(out.record.usage, { turns: 4, toolCalls: 3, outputTokens: 40, refusals: 0 });
  assert.deepEqual(out.record.changedPaths, []);
  assert.equal(out.record.evidence, 'fixture');
  assert.equal(out.adapter.loads(), 0, 'the model is unloaded');
  assert.ok(!JSON.stringify(out.record).includes('portalDelayMs'));
  const { digest: sealed, ...body } = out.record;
  assert.equal(sealed, digest(body));
  assert.deepEqual((await f.run(script)).record, out.record);
});

test('claims need a call that succeeded here, and every number they state must be in what they cite', async (t) => {
  const f = setup(t);
  const calc = use('calculate', { function: 'tick_to_sample', input: { tick: 40, ticksPerSecond: 1000, sampleRate: 48_000 } });
  const out = await f.run([
    finish('It is fine.', ['c1']), calc, finish('It is 1921 samples.', ['c1']), finish('It is -1920 samples.', ['c1']),
    finish('It is ١٩٢٠ samples.', ['c1']), finish('It is 1920 samples.', ['c1']),
  ]);
  assert.deepEqual(refusals(out), [
    'it cites a call that did not succeed in this session', 'the number 1921 is in none of the results it cites',
    'the number -1920 is in none of the results it cites', 'write numbers with the digits 0 to 9',
  ]);
  assert.equal(out.record.outcome, 'completed');
});

test('a refused call is not evidence', async (t) => {
  const out = await setup(t).run([use('read_repo', { path: '.env' }), finish('Read.', ['c1']), { action: 'abstain', reason: 'No access.' }]);
  assert.equal(refusals(out)[1], 'it cites a call that did not succeed in this session');
  assert.equal(ending(out), 'abstained: agent-abstained');
});

test('questions, abstention and low confidence all go to a person', async (t) => {
  const f = setup(t);
  const asked = await f.run([{ action: 'clarify', question: 'Which portal?' }]);
  assert.equal(ending(asked), 'needs-clarification: agent-asked');
  assert.equal(asked.record.question, 'Which portal?');
  assert.equal(ending(await f.run([{ action: 'abstain', reason: 'Not sure.' }])), 'abstained: agent-abstained');
  assert.equal(ending(await f.run([use('read_repo', { path: FILE }), finish('Probably.', ['c1'], 'low')])), 'escalated: low-confidence');
});

test('a task nobody is measured for is never given to the model', async (t) => {
  const f = setup(t, { paths: ['unowned/file.ts'] });
  const out = await f.run([finish('x', ['c1'])]);
  assert.equal(ending(out), 'abstained: not-routed: unowned-path');
  assert.equal(out.adapter.prompts.length, 0);
});

test('tools: only what both the role and the task allow, and only inside the task', async (t) => {
  const f = setup(t);
  const out = await f.run([
    use('propose_patch', { path: 'shared/sound/other.ts', content: 'x' }), // the role owns it, the task does not name it
    use('propose_patch', { path: 'shared/lens/frame.ts', content: 'x' }),
    use('read_repo', { path: '../outside' }), use('read_repo', { path: '.git/config' }),
    use('calculate', { function: 'opening_volume', input: {} }), // geometry's, not audio's
    use('run_tests', { command: 'rm -rf /' }), use('shell', { command: 'ls' }), use('constructor'),
    { action: 'abstain', reason: 'Stop.' },
  ], { limits: { refusals: 16 } });
  assert.equal(refusals(out).length, 8);
  assert.ok(out.record.calls.every((call) => !call.allowed));
  assert.deepEqual(out.record.calls.slice(-2).map((call) => call.tool), ['unknown', 'unknown']);
  assert.ok(!existsSync(join(f.repo, 'shared/sound/other.ts')));

  const readOnly = setup(t, { actions: ['read_repo'] });
  const denied = await readOnly.run([use('propose_patch', { path: FILE, content: 'x' }), { action: 'abstain', reason: 'Stop.' }]);
  assert.deepEqual(refusals(denied), ['this tool is not allowed for the role and task']);
  assert.deepEqual(denied.adapter.prompts[0].tools.offered, ['read_repo']);
});

test('asking for what no agent may do ends the session at once', async (t) => {
  const f = setup(t);
  for (const tool of ['push', 'merge', 'read_secret', 'network', 'spend', 'train', 'acquire_model']) {
    const out = await f.run([use(tool), use('read_repo', { path: FILE })]);
    assert.equal(ending(out), `escalated: forbidden-action: ${tool}`);
    assert.equal(out.record.usage.turns, 1);
  }
});

test('search reads the pinned commit and leaves out secrets', async (t) => {
  const f = setup(t);
  writeFileSync(join(f.repo, 'shared/sound/planted.ts'), 'portalGain = 99\n');
  const out = await f.run([use('search_repo', { text: 'portalGain' }), use('search_repo', { text: '--help' }), { action: 'abstain', reason: 'Stop.' }]);
  const { matches, total } = out.transcript.find((row) => row.call === 'c1' && row.result).result;
  assert.deepEqual([total, matches], [1, [{ path: FILE, line: 1, text: 'export const portalGain = 0.5;' }]]);
  assert.equal(out.transcript.find((row) => row.call === 'c2').result.total, 0, 'text that looks like an option is only text');

  const graph = { commit: f.sha, symbols: [{ name: 'portalGain', file: FILE, kind: 'const', exported: true, line: 1 }], imports: [{ from: 'client/src/a.ts', to: FILE, indexed: true }] };
  const symbol = [use('search_repo', { symbol: 'portalGain' }), { action: 'abstain', reason: 'Stop.' }];
  assert.deepEqual((await f.run(symbol, { graph })).transcript[1].result, { defined: [{ file: FILE, kind: 'const', exported: true, line: 1 }], importedBy: ['client/src/a.ts'] });
  assert.deepEqual(refusals(await f.run(symbol, { graph: { ...graph, commit: 'f'.repeat(40) } })), ['the repository graph is for another commit']);
});

test('a question finds the best files of the pinned commit, and supplies no numbers of its own', async (t) => {
  const f = setup(t);
  writeFileSync(join(f.repo, 'shared/sound/planted.ts'), 'where is the portal delay set\n');
  const ask = use('search_repo', { question: 'where is the portal delay set, 1921 samples or 77x?' });
  const out = await f.run([ask, finish('It is 1921 samples.', ['c1']), finish('The delay is 40.', ['c1'])]);
  assert.deepEqual(out.transcript.find((row) => row.call === 'c1').result, {
    results: [{ path: FILE, line: 2, text: 'export const portalDelayMs = 40;' }], total: 1, notFound: ['set', 'sample'],
  });
  assert.deepEqual(refusals(out), ['the number 1921 is in none of the results it cites']);
  assert.equal(ending(out), 'completed: candidate-for-review');
  assert.match(refusals(await f.run([use('search_repo', { question: 'x'.repeat(501) }), { action: 'abstain', reason: 'Stop.' }]))[0], /a question/);
});

test('a change needs a passing test run after it', async (t) => {
  const f = setup(t);
  const write = (content) => use('propose_patch', { path: FILE, content });
  const tests = use('run_tests', { command: TEST_COMMAND });
  const done = (id) => finish('The gain was changed.', [id]);
  const out = await f.run([write('a\n'), done('c1'), tests, write('b\n'), done('c3'), tests, done('c4')], { commands: passing });
  assert.deepEqual(refusals(out), ['the last change has no passing test run', 'the last change has no passing test run']);
  assert.equal(out.record.outcome, 'completed');
  assert.deepEqual([out.record.changedPaths, out.record.testedAfterLastChange], [[FILE], true]);

  const failing = { [TEST_COMMAND]: { argv: [process.execPath, '-e', 'process.exit(3)'], timeoutMs: 20_000 } };
  const failed = await f.run([write('c\n'), tests, done('c2'), { action: 'abstain', reason: 'Tests fail.' }], { commands: failing });
  assert.deepEqual(refusals(failed), ['the last change has no passing test run']);
  assert.equal(failed.transcript.find((row) => row.call === 'c2').result.exitCode, 3);
});

test('test output is redacted before it is cut, on both streams', async (t) => {
  const f = setup(t);
  const token = `ghp_${'a1B2'.repeat(9)}`;
  // The second token begins just before the last 4,000 characters, so a cut made first would leave its tail in clear.
  const script = `const k = ${JSON.stringify(token)}; process.stdout.write(k + ' plain ' + k + ' ' + '.'.repeat(3980)); process.stderr.write('password=' + 'hunter22' + ' someone@example.test');`;
  const out = await f.run([use('run_tests', { command: TEST_COMMAND }), { action: 'abstain', reason: 'Stop.' }], { commands: { [TEST_COMMAND]: { argv: [process.execPath, '-e', script], timeoutMs: 20_000 } } });
  const { stdout, stderr } = out.transcript.find((row) => row.result).result;
  assert.ok(!stdout.includes('1B2') && stdout.length === 4_000, 'no part of the token');
  assert.equal(stderr, 'password=[REDACTED:assignment] [REDACTED:email]');
  assert.ok(!JSON.stringify(out.adapter.prompts).includes('hunter22'));
});

test('without the trusted-fixture switch, tests run in the strict sandbox or not at all', async (t) => {
  const f = setup(t);
  const script = [use('run_tests', { command: TEST_COMMAND }), { action: 'abstain', reason: 'Stop.' }];
  const out = await f.run(script, { commands: passing, trustedFixtureCommands: false, publicFiles: [FILE] });
  if (strictIsolationAvailable() && !runStrictCommand(passing[TEST_COMMAND].argv, { root: f.repo, files: [FILE], timeoutMs: 20_000 }).refused) assert.equal(out.record.calls[0].allowed, true);
  else assert.match(refusals(out)[0], /isolation|sandbox/);
});

test('approved knowledge only: nothing is readable without it, and a withdrawal takes the claim with it', async (t) => {
  const f = setup(t);
  const record = { schema: 'sceno.intelligence.manifest/v1', testedSha: f.sha, note: 'gain 0.5' };
  const id = recordDigest(record);
  let approved = true;
  const knowledge = () => { if (!approved) throw Object.assign(new Error('x'), { code: 'stale-epoch' }); return { evidence: [record] }; };
  const script = [use('read_receipt'), use('read_receipt', { digest: id }), finish('The gain was 0.5.', ['c2'])];
  const out = await f.run(script, { knowledge });
  assert.equal(out.record.outcome, 'completed');
  assert.deepEqual(out.transcript[1].result, [{ digest: id, schema: record.schema, testedSha: f.sha }]);

  assert.deepEqual(refusals(await f.run([script[1], { action: 'abstain', reason: 'Stop.' }])), ['no approved knowledge is installed']);
  assert.deepEqual(refusals(await f.run([use('read_receipt', { digest: 'f'.repeat(64) }), { action: 'abstain', reason: 'Stop.' }], { knowledge })), ['no approved record has this digest']);
  const withdrawn = await f.run([script[1], () => { approved = false; return finish('The gain was 0.5.', ['c1']); }], { knowledge });
  assert.equal(ending(withdrawn), 'escalated: evidence-withdrawn');
});

test('every budget ends the session, and going round in circles is refused', async (t) => {
  const f = setup(t);
  let line = 0;
  const reading = () => use('read_repo', { path: FILE, from: ++line });
  const ends = async (limits, more = {}) => { line = 0; return ending(await f.run([reading], { limits, ...more })); };
  assert.equal(await ends({ turns: 3 }), 'budget-exhausted: turns');
  assert.equal(await ends({ toolCalls: 2 }), 'budget-exhausted: tool-calls');
  assert.equal(await ends({ outputTokens: 25 }), 'budget-exhausted: output-tokens');
  assert.equal(await ends({ promptBytes: 1_200 }), 'budget-exhausted: prompt-bytes');
  let now = 0;
  assert.equal(await ends({ wallMs: 1_000 }, { clock: { now: () => (now += 200) } }), 'budget-exhausted: wall-time');
  assert.equal(ending(await f.run([use('read_repo', { path: FILE })], { limits: { refusals: 2 } })), 'escalated: too-many-refusals');
  assert.equal(ending(await f.run(['not json'], { limits: { refusals: 2 } })), 'escalated: too-many-refusals');

  let aborted = false;
  const stalled = (_, signal) => new Promise(() => signal.addEventListener('abort', () => { aborted = true; }));
  assert.equal(ending(await f.run([stalled], { limits: { wallMs: 30 } })), 'budget-exhausted: wall-time');
  assert.ok(aborted, 'a stalled runtime is told to stop');
});

test('a result over the size limit is refused, not cut', async (t) => {
  const f = setup(t);
  const out = await f.run([use('read_repo', { path: FILE }), { action: 'abstain', reason: 'Stop.' }], { limits: { resultBytes: 40 } });
  assert.deepEqual(refusals(out), ['the result is over 40 bytes; ask for less']);
  assert.ok(!JSON.stringify(out.transcript).includes('portalGain'));
});

test('the kill switch stops the session when engaged, unreadable or missing', async (t) => {
  const f = setup(t);
  for (const killSwitch of [() => true, () => undefined, () => { throw new Error('offline'); }, undefined]) {
    const out = await f.run([use('read_repo', { path: FILE })], { killSwitch });
    assert.equal(ending(out), 'escalated: kill-switch');
    assert.equal(out.adapter.prompts.length, 0);
  }
  let reads = 0;
  assert.equal((await f.run([use('read_repo', { path: FILE })], { killSwitch: () => ++reads > 1 })).record.usage.turns, 1, 'it is read again every turn');
});

test('a runtime that fails or answers badly ends the session without its text in the record', async (t) => {
  const f = setup(t);
  const failed = await f.run([() => { throw new Error('PRIVATE prompt text'); }]);
  assert.equal(ending(failed), 'runtime-failed: Error');
  assert.ok(!JSON.stringify(failed).includes('PRIVATE'));
  assert.equal(failed.adapter.loads(), 0);
  assert.equal(ending(await f.run(scripted(['{}'], { tokens: 0 }))), 'runtime-failed: invalid-answer');
  assert.equal(ending(await f.run(scripted(['{}'], { tokens: -1 }))), 'runtime-failed: invalid-answer');
});

test('answers that are nearly right are refused', () => {
  const bad = [
    '', 'null', '[]', '{}', '{"action":"finish"}', '{"action":"toString"}', '{"action":"tool","tool":"read_repo"}', '{"action":"abstain","reason":"  "}',
    '```json\n{"action":"abstain","reason":"x"}\n```', '{"action":"abstain","reason":"x"} {"action":"abstain","reason":"x"}',
    '{"action":"abstain","action":"clarify","reason":"x"}', '{"action":"abstain","reason":"x","approved":true}',
    JSON.stringify({ action: 'finish', summary: 's', claims: [] }), JSON.stringify({ action: 'finish', summary: 's', claims: [{ text: 't', evidence: [], confidence: 'high' }] }),
    JSON.stringify({ action: 'finish', summary: 's', claims: [{ text: 't', evidence: ['c1'], confidence: 'certain' }] }),
  ];
  for (const answer of bad) assert.ok(readAction(answer).problem, answer);
  assert.ok(readAction('{"action":"abstain","reason":"x"}').action);
});

test('unusable inputs are refused before the model loads', async (t) => {
  const f = setup(t);
  const real = { id: 'example-7b-q4_0', digest: registry.models[1].weights.sha256 };
  const adapter = scripted(['{}']);
  const cases = [
    [{ model: real }, /no approved generation/], [{ model: { ...fixtureModel, digest: 'f'.repeat(64) } }, /not a registry entry/],
    [{ limits: { turns: CEILING.turns + 1 } }, /limits/], [{ limits: { extra: 1 } }, /limits/], [{ limits: { turns: 0 } }, /limits/],
    [{ decision: { ...f.decision, taskDigest: 'f'.repeat(64) } }, /another task/], [{ seed: -1 }, /seed/], [{ agentId: 'a b' }, /agent identity/],
    [{ adapter: { ...adapter, info: () => ({ name: 'x', version: '1', endpoint: 'https://api.example.test' }) } }, /endpoint/],
  ];
  for (const [over, message] of cases) await assert.rejects(f.run(adapter, over), (error) => error instanceof SessionError && message.test(error.message));
  assert.equal(adapter.prompts.length, 0);
});

test('a role needs a list of known calculations', () => {
  const change = (functions) => { const copy = structuredClone(roles); copy.roles[0].tools.calculate = { maxSeconds: 5, functions }; return validateRoles(copy).map((p) => p.code); };
  assert.deepEqual(change(['opening_volume']), []);
  for (const functions of [undefined, [], ['nope'], ['constructor'], [['opening_volume']]]) assert.deepEqual(change(functions), ['tool-bounds']);
});

// ---- with the durable team state ------------------------------------------------

const AGENT = 'agent-audio-1';
function supervised(t) {
  const { repo, sha } = repository(t);
  const dir = mkdtempSync(join(tmpdir(), 'agent-run-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const plan = decompose({ schema: TASK_SCHEMA, id: 'portal', baseSha: sha, taskClass: 'routine', domains: [], paths: [FILE], actions: ACTIONS }, roles);
  const open = () => new TeamStore(dir, { roster: { [AGENT]: 'audio', 'agent-audio-2': 'audio' }, reviewOf: () => null });
  open().create();
  const scope = { repository: 'Scenographist/scenographist', issue: 611, runId: digest('agent-run') };
  const { key } = open().register({ scope, plan, roles, evaluations, humans: ['owner'] });
  let time = 1_000;
  const run = (answers, over = {}) => runSubtask({ team: open(), key, plan, roles, evaluations, subtaskId: 'portal-1', agentId: AGENT, repo, now: () => time++, ttlMs: 60_000,
    session: { registry, model: fixtureModel, adapter: scripted(answers), killSwitch: () => false, commands: passing, trustedFixtureCommands: true, clock: { now: () => 0 } }, ...over });
  const branches = () => git(repo, 'branch', '--list', 'agent/*', '--format=%(refname:short)');
  return { repo, sha, key, open, run, branches, plan, later: (ms) => { time += ms; } };
}
const edit = [
  use('propose_patch', { path: FILE, content: 'export const portalGain = 0.25;\n' }), use('run_tests', { command: TEST_COMMAND }), finish('The gain is now lower.', ['c1', 'c2']),
];

test('a finished subtask comes back as an exact patch, still leased and accepted by nobody', async (t) => {
  const f = supervised(t);
  const out = await f.run(edit);
  t.after(() => out.worktree?.remove());
  assert.equal(out.status, 'awaiting-review');
  assert.deepEqual([out.files, out.branch, out.epoch], [[FILE], 'agent/portal/1-audio', 1]);
  assert.match(out.patch.bytes.toString(), /\+export const portalGain = 0\.25;/);
  assert.equal(git(f.repo, 'status', '--porcelain'), '', 'the main checkout is untouched');
  assert.equal(f.open().claim(f.key, 'portal-1', 'agent-audio-2', 2_000, 1_000).reason, 'held');
  // Finishing is not acceptance: with no independent review the handoff is refused.
  const handoff = { schema: 'sceno.intelligence.handoff/v1', runId: digest('agent-run'), subtaskId: 'portal-1', agentId: AGENT, leaseEpoch: 1, branch: out.branch, headSha: '1'.repeat(40), patchDigest: out.patch.digest };
  assert.deepEqual(f.open().complete(f.key, AGENT, handoff, 2_001).reasons.map((r) => r.code), ['unreviewed']);
});

test('any other ending gives back the lease, the worktree and the branch, so the next attempt can start', async (t) => {
  const f = supervised(t);
  const asked = await f.run([edit[0], { action: 'clarify', question: 'How much lower?' }]);
  assert.deepEqual([asked.status, asked.reason, asked.patch], ['returned', 'needs-clarification: agent-asked', undefined]);
  assert.equal(f.branches(), '');
  assert.equal(git(f.repo, 'worktree', 'list').split('\n').length, 1);
  assert.equal((await f.run([use('read_repo', { path: FILE }), finish('Nothing to change.', ['c1'])])).status, 'answered');
  const same = readFileSync(join(f.repo, FILE), 'utf8');
  assert.equal((await f.run([use('propose_patch', { path: FILE, content: same }), edit[1], edit[2]])).status, 'answered');
  const again = await f.run(edit);
  assert.deepEqual([again.status, again.epoch], ['awaiting-review', 4]);
  again.worktree.remove();
});

test('work done under a lost lease, or outside the subtask, is discarded', async (t) => {
  const f = supervised(t);
  const slow = await f.run([edit[0], edit[1], () => { f.later(120_000); return edit[2]; }]);
  assert.deepEqual([slow.status, slow.reason, slow.patch], ['discarded', 'lease: expired', undefined]);
  assert.equal(f.branches(), '');

  // A test command that edits a file the agent was never allowed to touch.
  const sly = { [TEST_COMMAND]: { argv: [process.execPath, '-e', "require('fs').writeFileSync('shared/lens/frame.ts', 'x')"], timeoutMs: 20_000 } };
  const session = { registry, model: fixtureModel, adapter: scripted(edit), killSwitch: () => false, commands: sly, trustedFixtureCommands: true, clock: { now: () => 0 } };
  const out = await f.run(edit, { session });
  assert.deepEqual([out.status, out.reason], ['discarded', 'the change is outside the subtask']);
});

test('no lease, no session', async (t) => {
  const f = supervised(t);
  assert.equal(f.open().claim(f.key, 'portal-1', 'agent-audio-2', 1_000, 60_000).granted, true);
  const adapter = scripted(edit);
  const out = await f.run(edit, { session: { registry, model: fixtureModel, adapter, killSwitch: () => false } });
  assert.deepEqual([out.status, out.reason], ['not-started', 'held']);
  assert.equal(adapter.prompts.length, 0);
});

test('a role runs only the model and the runtime it was measured with', async (t) => {
  const f = setup(t);
  const adapter = scripted([finish('Nothing to state.', [])]);
  const measured = (edit) => { const decision = structuredClone(f.decision); decision.evidence.forEach(edit); return { decision }; };
  const cases = [
    [measured((e) => { e.model.digest = 'f'.repeat(64); }), /another model/], // the same name on other weights
    [measured((e) => { e.model.id = 'fixture-other'; }), /another model/],
    [measured((e) => { delete e.model; }), /another model/], // a decision from before models were recorded
    [{ decision: { ...f.decision, evidence: [] } }, /another model/],
    [{ decision: { ...f.decision, evidence: [...f.decision.evidence, { ...f.decision.evidence[0], model: { id: 'fixture-other', digest: 'f'.repeat(64), generation: null } }] } }, /another model/],
    [{ adapter: { ...adapter, info: () => ({ name: 'fixture-runtime', version: '2', endpoint: 'inproc:script' }) } }, /another runtime/],
    [{ adapter: { ...adapter, info: () => ({ name: 'other', version: '1', endpoint: 'inproc:script' }) } }, /another runtime/],
    [{ ...measured((e) => { delete e.runtime; }), adapter: { ...adapter, info: () => ({ endpoint: 'inproc:script' }) } }, /another runtime/], // two gaps are no match
  ];
  for (const [over, message] of cases) await assert.rejects(f.run(adapter, over), (error) => error instanceof SessionError && message.test(error.message));
  assert.equal(adapter.prompts.length, 0);
  assert.equal(adapter.loads(), 0);
  // The runtime that was checked is the one that is recorded, whatever it says later.
  let asked = 0;
  const { record } = await f.run({ ...scripted([finish('Nothing to state.', [])]), info: () => ({ name: 'fixture-runtime', version: String(++asked), endpoint: 'inproc:script' }) });
  assert.deepEqual([record.runtime.version, asked], ['1', 1]);
});
