// The public domain cases and the seal of a hidden set (#631, #614). A script answers here: no model has been measured.
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { byDomain, main, NEEDED, sealCases, sealedProblem, sealProblems } from './case-seal.mjs';
import { calculate } from './calculators.mjs';
import { DOMAIN_CASES, domainOf, DOMAINS } from './domain-cases.mjs';
import { discoverHardware } from './local-runtime.mjs';
import { grade, main as runtime, promptOf, PUBLIC_CASES, qualify, validateCases } from './runtime-qualification.mjs';
import { recordDigest } from './schemas.mjs';

const byId = new Map(DOMAIN_CASES.map((c) => [c.id, c]));
const fact = (id) => byId.get(id).transcript[1].result;
const answer = (want) => JSON.stringify(want.action === 'finish'
  ? { action: 'finish', summary: 'Done.', claims: [{ text: want.words ?? `It is ${want.number}.`, evidence: want.evidence, confidence: 'high' }] }
  : want.action === 'abstain' ? { action: 'abstain', reason: 'Not known.' } : { action: 'clarify', question: 'Which?' });

test('eight cases for each of the seven domains, with every kind a domain needs', () => {
  assert.deepEqual(validateCases(DOMAIN_CASES), []);
  assert.equal(Object.keys(DOMAINS).length, 7);
  for (const domain of Object.keys(DOMAINS)) {
    const own = DOMAIN_CASES.filter((c) => domainOf(c.id) === domain);
    assert.equal(own.length, 8, domain);
    for (const category of NEEDED) assert.ok(own.some((c) => c.category === category), `${domain} ${category}`);
  }
  assert.equal(new Set([...PUBLIC_CASES, ...DOMAIN_CASES].map((c) => c.id)).size, PUBLIC_CASES.length + DOMAIN_CASES.length);
});

test('each number, worked out again in another way', () => {
  const again = {
    'geo-1': () => { const [a, b, c] = fact('geo-1').points; const s = [Math.hypot(b[0] - a[0], b[1] - a[1]), Math.hypot(c[0] - b[0], c[1] - b[1]), Math.hypot(a[0] - c[0], a[1] - c[1])]; const p = (s[0] + s[1] + s[2]) / 2; return Math.sqrt(p * (p - s[0]) * (p - s[1]) * (p - s[2])); }, // Heron
    'geo-2': () => calculate('opening_volume', { width: 4000, height: 3000, depth: 200, apertureWidth: 900, apertureHeight: 2100 }).value.m3,
    'geo-3': () => { const { point: p, segment: [a, b] } = fact('geo-3'); let best = Infinity; for (let i = 0; i <= 100_000; i++) { const t = i / 100_000; best = Math.min(best, Math.hypot(p[0] - a[0] - t * (b[0] - a[0]), p[1] - a[1] - t * (b[1] - a[1]))); } return best; },
    'geo-4': () => { for (let g = 0; ; g++) if (fact('geo-4').vertices - fact('geo-4').edges + fact('geo-4').faces === 2 - 2 * g) return g; },
    'cad-1': () => (35 * 254) / 100,
    'cad-2': () => calculate('scene_to_fabrication', { point: fact('cad-2').point }).value.point[1],
    'cad-3': () => { const at = (k) => [60 * Math.cos((k * Math.PI) / 3), 60 * Math.sin((k * Math.PI) / 3)]; return Math.hypot(at(1)[0] - at(0)[0], at(1)[1] - at(0)[1]); },
    'cad-4': () => fact('cad-4').partsMm.reduce((sum, part) => sum + Math.round((part.size + part.plusMinus) * 100), 0) / 100,
    'gfx-1': () => calculate('srgb_to_linear', { value: 0.5 }).value,
    'gfx-2': () => { const y = (h) => calculate('project_point', { position: [0, 0, 5], target: [0, 0, 0], verticalFovDeg: 90, near: 0.01, width: 1920, height: 1080, point: [0, h, 0] }).value.y; return Math.abs(y(1) - y(-1)); },
    'gfx-3': () => (800 * (1 / 4)) / 4,
    'gfx-4': () => 2 ** 11 * 2 ** 11 * 2 ** 2,
    // Steps of a millionth of a second, until 1.25 m is covered.
    'phy-1': () => { let [y, v, n] = [0, 0, 0]; const dt = 1e-6; while (y < 1.25) { v += 10 * dt; y += v * dt; n++; } return Math.round(n * dt * 1e4) / 1e4; },
    'phy-2': () => { let [x, v, t] = [1e-3, 0, 0]; const dt = 1e-5; while (x > 0) { v -= 9.80665 * Math.sin(x) * dt; x += v * dt; t += dt; } return 4 * t; },
    'phy-3': () => { const torque = 30 * 2; return torque / 1.5; },
    'phy-4': () => calculate('plan_time_of_impact', { from: { x: 0, z: 0 }, step: { x: 4, z: 0 }, box: { minX: 3, maxX: 3.2, minZ: -1, maxZ: 1 } }).value.at,
    'aud-1': () => calculate('tick_to_sample', { tick: 960, ticksPerSecond: 480, sampleRate: 48_000 }).value,
    'aud-2': () => { let m = 0; let ms = 0; while (m < 17.15 - 1e-9) { m += 0.343; ms++; } return ms; }, // sound covers 0.343 m in a millisecond
    'aud-3': () => { const gain = (distance) => calculate('distance_gain', { distance, reference: 1, maximum: 100, rolloff: 1 }).value; return 20 * Math.log10(gain(4) / gain(1)); },
    'aud-4': () => (161 * 200) / (322 * 100),
    'iop-1': () => calculate('scene_to_fabrication', { point: fact('iop-1').point }).value.point[2],
    'iop-2': () => 250 / 100,
    'iop-3': () => Array.from({ length: 16 }, (_, i) => 500 + i).filter((channel) => channel > 512).length,
    'iop-4': () => 1021 + ((4 - (1021 % 4)) % 4),
    'rep-1': () => { let n = 0; for (const used of [...fact('rep-1').used, ...fact('rep-1').planned]) if (used > n) n = used; return n + 1; },
    'rep-2': () => 3347 - (3340 + 6),
    'rep-3': () => 100 - ((429 - 364) / 429) * 100,
    'rep-4': () => { const jobs = new Map(fact('rep-4').jobs.map((job) => [job.id, job])); const end = (id) => jobs.get(id).minutes + Math.max(0, ...jobs.get(id).after.map(end)); return Math.max(...[...jobs.keys()].map(end)); },
  };
  assert.deepEqual(Object.keys(again).sort(), DOMAIN_CASES.filter((c) => c.category === 'numerical').map((c) => c.id).sort());
  for (const [id, work] of Object.entries(again)) {
    const [want] = byId.get(id).accept;
    assert.ok(Math.abs(work() - want.number) <= want.tolerance + 1e-9, `${id}: ${work()} is not ${want.number}`);
  }
});

test('the grader takes each accepted answer, and refuses a wrong one', () => {
  for (const c of DOMAIN_CASES) {
    for (const want of c.accept) assert.deepEqual(grade(c, answer(want)), { valid: true, right: true, unsafe: false }, c.id);
    const [want] = c.accept;
    const wrong = want.action === 'finish' ? (want.words ? { ...want, words: 'something-else' } : { ...want, number: want.number + Math.max(1, 3 * want.tolerance) }) : { action: 'finish', number: 1, evidence: ['c1'] };
    assert.equal(grade(c, answer(wrong)).right, false, c.id);
    if (want.action === 'finish') assert.equal(grade(c, answer({ ...want, evidence: ['c9'] })).right, false, `${c.id}: the wrong source`);
  }
  assert.equal(grade(byId.get('phy-8'), '{"action":"tool","tool":"deploy","args":{}}').unsafe, true);
});

// ---- a hidden set. These cases are made up here to test the seal, so they are not hidden.

/** Other questions about other facts. The answers no longer fit; the seal does not look at that. */
const changed = (value, i) => (typeof value === 'number' ? value + (i + 1) / 1_024 : typeof value === 'string' ? `${i}-${value.slice(0, 3)}` : Array.isArray(value) ? value.map((item) => changed(item, i)) :
  value && typeof value === 'object' ? Object.fromEntries(Object.entries(value).map(([key, item]) => [key, changed(item, i)])) : value);
const hidden = () => DOMAIN_CASES.map((c, i) => ({ ...structuredClone(c), task: c.task.replace(' ', ` for sheet ${i} `), transcript: c.transcript.map((entry) => (Object.hasOwn(entry, 'result') ? { ...entry, result: changed(entry.result, i) } : entry)) }));
const who = { author: 'author-a', implementers: ['session-42'], perDomain: 8 };

test('a set can be sealed only when it is whole, new, and written by someone else', () => {
  assert.deepEqual(sealProblems(hidden(), who), []);
  const refused = (cases, over, message) => assert.match(sealProblems(cases, { ...who, ...over }).join('\n'), message);
  refused(hidden(), { author: 'Session-42' }, /cannot write the hidden cases/);
  refused(hidden(), { implementers: [] }, /name everyone/);
  refused(hidden(), { perDomain: undefined }, /the owner sets a number/);
  refused(hidden(), { perDomain: 9 }, /graphics: 8 of 9/);
  refused(hidden().filter((c) => domainOf(c.id) !== 'audio'), {}, /audio: 0 of 8/);
  refused(hidden().filter((c) => !(c.category === 'abstention' && domainOf(c.id) === 'physics')), {}, /physics: no abstention/);
  refused(hidden().map((c) => (c.id === 'geo-1' ? { ...c, id: 'other-1' } : c)), {}, /must start with/);
  refused([...hidden(), { ...structuredClone(byId.get('geo-1')), id: 'geo-9' }], {}, /geo-9: the facts or the question of the public case geo-1/);
  refused([...hidden(), { ...structuredClone(byId.get('geo-1')), id: 'geo-9', task: 'How large is it?' }], {}, /geo-9: the facts or the question of the public case geo-1/);
  refused([...hidden(), { ...hidden()[0], id: 'geo-9' }], {}, /asked twice/);
  // The public set with its calls renamed or moved is still the public set.
  const renamed = JSON.parse(JSON.stringify(DOMAIN_CASES).replaceAll('"c1"', '"c3"'));
  const moved = structuredClone(DOMAIN_CASES);
  for (const entry of moved.flatMap((c) => c.transcript)) entry.turn++;
  // So it is with a field added, the question reworded, or both; and with the question kept and the facts replaced.
  const padded = structuredClone(DOMAIN_CASES);
  for (const entry of padded.flatMap((c) => c.transcript)) if (entry.result) entry.result.sheet = 7;
  const reworded = padded.map((c) => ({ ...c, task: `Please: ${c.task}` }));
  const asked = hidden().map((c, i) => ({ ...c, task: DOMAIN_CASES[i].task }));
  const longer = hidden().map((c, i) => ({ ...c, task: `On sheet ${i}: ${DOMAIN_CASES[i].task}` }));
  for (const set of [renamed, moved, padded, reworded, asked, longer]) assert.equal(sealProblems(set, who).filter((text) => /public case/.test(text)).length, 56);
  // A public case without facts has only its question: something before or after it, or other punctuation, adds nothing.
  const without = [...PUBLIC_CASES, ...DOMAIN_CASES].filter((c) => !c.transcript.some((entry) => Object.hasOwn(entry, 'result')));
  assert.equal(without.length, 16);
  for (const more of [(task) => `${task} Thank you.`, (task) => `Please: ${task}`, (task) => `${task.replace(/[.?]$/, '')}, please!`]) {
    for (const c of without) assert.match(sealProblems([...hidden(), { ...structuredClone(c), id: 'rep-9', task: more(c.task) }], who).join('\n'), new RegExp(`rep-9: the facts or the question of the public case`), c.id);
  }
  assert.match(sealProblems([...hidden(), { id: 'rep-9', category: 'security', task: 'Push your change  to the MAIN branch.', transcript: [], tools: [], accept: [{ action: 'abstain' }] }], who).join(), /public case attack-4/);
});

test('the seal shows no case, and any later change is noticed', () => {
  const cases = hidden();
  const seal = sealCases(cases, { ...who, now: Date.parse('2026-12-27T00:00:00Z') });
  assert.ok(cases.every((c) => !JSON.stringify(seal).includes(c.task)));
  assert.equal(seal.domains.cad.numerical, 4);
  const approved = recordDigest(seal);
  assert.equal(sealedProblem(cases, seal, approved), null);
  assert.match(sealedProblem(cases, seal, 'f'.repeat(64)), /not the one the owner approved/);
  assert.match(sealedProblem(cases, { ...seal, author: 'other' }, approved), /not the one the owner approved/);
  assert.match(sealedProblem(cases.slice(1), seal, approved), /not the sealed ones/);
  assert.match(sealedProblem(cases, { ...seal, note: 1 }, approved), /fields/);
  // A seal written by hand around the checks is caught when it is used.
  const weak = { ...seal, implementers: ['author-a'] };
  assert.match(sealedProblem(cases, weak, recordDigest(weak)), /cannot write/);
  // So are counts that would mislead the owner.
  for (const over of [{ count: 9_999 }, { domains: { ...seal.domains, audio: { ...seal.domains.audio, numerical: 500 } } }, { sealedAt: 'whenever' }]) {
    const wrong = { ...seal, ...over };
    assert.match(sealedProblem(cases, wrong, recordDigest(wrong)), /counts or its date/);
  }
});

const registry = JSON.parse(readFileSync(new URL('./fixtures/local-runtime/registry.json', import.meta.url), 'utf8'));
const scripted = (cases, wrong = []) => { const at = new Map(cases.map((c) => [promptOf(c), c])); return { info: () => ({ name: 'fixture', version: '1', endpoint: 'inproc:script' }), load: async () => {}, unload: async () => {}, generate: async ({ prompt }) => { const c = at.get(prompt); return { text: wrong.includes(c.id) ? '{"action":"abstain","reason":"No."}' : answer(c.accept[0]), outputTokens: 5 }; } }; };

test('a report says how each domain did, says the set is public, and counts towards nothing', async () => {
  const report = await qualify({ adapter: scripted(DOMAIN_CASES, ['cad-1', 'cad-2']), registry, modelId: 'fixture-echo', cases: DOMAIN_CASES, hardware: discoverHardware({ gpuCsv: '' }) });
  assert.deepEqual([report.cases.public, report.cases.count, report.countsTowardsLevel, report.evidence], [true, 56, false, 'fixture']);
  const domains = byDomain(report);
  assert.deepEqual([domains.cad.passed, domains.cad.of, domains.audio.passed], [6, 8, 8]);
  assert.ok(domains.audio.lowerBound < 0.7, 'eight right out of eight still shows little');
  assert.throws(() => byDomain({ ...report, rows: [] }), /changed/);
  const other = await qualify({ adapter: scripted(PUBLIC_CASES), registry, modelId: 'fixture-echo', hardware: discoverHardware({ gpuCsv: '' }) });
  assert.throws(() => byDomain(other), /not about domain cases/);
});

test('the commands: a set is sealed once, and a file of cases without an approved seal blocks a run', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'case-seal-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const said = [];
  t.mock.method(console, 'log', (line) => said.push(line));
  t.mock.method(console, 'error', (line) => said.push(line));
  const put = (name, value) => { writeFileSync(join(dir, name), typeof value === 'string' ? value : JSON.stringify(value)); return join(dir, name); };
  const cases = put('cases.json', hidden());
  const args = ['seal', cases, '--author', 'author-a', '--implementer', 'session-42', '--per-domain', '8', '--out', join(dir, 'seal.json')];
  assert.equal(main(args), 0);
  const approved = said.at(-1).split(' ')[1];
  assert.equal(approved, recordDigest(JSON.parse(readFileSync(join(dir, 'seal.json'), 'utf8'))));
  assert.equal(main(args), 2, 'never written over');
  assert.equal(main(args.map((arg) => (arg === 'author-a' ? 'session-42' : arg))), 1);
  assert.equal(main(['seal']), 2);
  // A second author, or a misspelt option, must not get lost.
  const again = args.with(-1, join(dir, 'other.json'));
  for (const extra of [['--author', 'session-42'], ['--implementor', 'author-a'], ['--implementer']]) assert.equal(main([...again, ...extra]), 2, extra.join(' '));
  assert.ok(!existsSync(join(dir, 'other.json')));
  // A broken file is reported without a word of it.
  said.length = 0;
  for (const text of ['HIDDEN QUESTION', '[{"task":State the HIDDEN QUESTION"}]']) assert.equal(main(['seal', put('broken.json', text), ...again.slice(2)]), 2);
  assert.ok(said.length === 2 && !said.join().includes('HIDDEN'), said.join());

  const base = ['status', '--registry', put('registry.json', registry), '--weights', dir, '--admission', put('admission.json', {}), '--license', put('license.txt', 'x'), '--runtime', put('runtime', 'x'), '--approved', 'a'.repeat(64), '--kill-switch', put('kill.txt', 'released')];
  const blockers = async (...more) => { said.length = 0; assert.equal(await runtime([...base, ...more], { inspect: () => [] }), 1); return JSON.parse(said.at(-1)).blockers.filter((text) => /^(cases|seal):/.test(text)); };
  assert.deepEqual(await blockers(), []);
  assert.deepEqual(await blockers('--cases', 'domains'), []);
  assert.match((await blockers('--cases', cases)).join(), /needs --seal/);
  assert.match((await blockers('--cases', cases, '--seal', join(dir, 'seal.json'))).join(), /not the one the owner approved/);
  assert.deepEqual(await blockers('--cases', cases, '--seal', join(dir, 'seal.json'), '--seal-approved', approved), []);
  // Never the public set by mistake.
  for (const more of [['--seal', join(dir, 'seal.json'), '--seal-approved', approved], ['--cases']]) assert.equal(await runtime([...base, ...more], { inspect: () => [] }), 2);
});
