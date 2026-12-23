// SCENO-INT-32 (#612). Run with `node --test scripts/intelligence/*.test.mjs`.
// Fixtures: fixtures/memory/admission.json holds one positive or negative
// repair/review pair per case with its expected status and problem codes;
// fixtures/memory/longitudinal.json holds fresh-task scenarios over the
// generations the tests build from the admitted entries.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  admitRepair,
  buildGeneration,
  canonical,
  consolidate,
  digest,
  emptyStore,
  evaluateLongitudinal,
  freshTasks,
  install,
  lineage,
  revoke,
  rollback,
  validateEntry,
  validateGeneration,
  SCHEMAS,
} from './memory.mjs';

const load = (name) => JSON.parse(readFileSync(new URL(`./fixtures/memory/${name}`, import.meta.url), 'utf8'));
const admission = load('admission.json').cases;
const longitudinal = load('longitudinal.json');
const caseNamed = (prefix) => admission.find((c) => c.repair.id === prefix);
const admit = (id) => {
  const c = caseNamed(id);
  return admitRepair(c.repair, c.review);
};
const BASE = 'a'.repeat(40);

for (const c of admission) {
  test(`admission: ${c.name}`, () => {
    const before = canonical([c.repair, c.review]);
    const r = admitRepair(c.repair, c.review);
    assert.equal(r.status, c.expect.status, JSON.stringify(r.problems));
    for (const code of c.expect.codes) assert.ok(r.problems.some((p) => p.code === code), `expected ${code}, got ${r.problems.map((p) => p.code)}`);
    if (c.expect.status === 'refused') assert.equal(r.entry, undefined, 'a refused repair produces no knowledge');
    else assert.deepEqual(validateEntry(r.entry), []);
    assert.equal(canonical([c.repair, c.review]), before, 'inputs are not mutated');
  });
}

test('admission: a rejected approach is negative knowledge and never a repair entry', () => {
  for (const c of admission.filter((x) => x.expect.status === 'negative')) {
    const r = admitRepair(c.repair, c.review);
    assert.equal(r.entry.kind, 'negative');
    assert.equal(r.entry.sha, c.repair.beforeSha, 'negative knowledge is anchored to the failing commit');
  }
});

test('admission: entry ids are SHA-256 of the canonical entry and stable across runs', () => {
  const a = admit('rep-door-width');
  const b = admit('rep-door-width');
  assert.equal(a.entry.id, b.entry.id);
  const { id, ...body } = a.entry;
  assert.equal(id, digest(body));
  assert.match(id, /^[0-9a-f]{64}$/);
});

test('consolidate: duplicates collapse, tampering is refused, contradictions are held back', () => {
  const door = admit('rep-door-width').entry;
  const route = admit('rep-route-loop').entry;
  const tampered = { ...route, summary: 'Rewritten after admission.' };
  // The same patch for the same failure recorded as not working.
  const contradiction = { ...door, kind: 'negative' };
  const { id, ...body } = contradiction;
  const negDoor = { ...body, id: digest(body) };

  const r = consolidate([door, route, door, tampered]);
  assert.deepEqual(r.entries.map((e) => e.id), [door, route].sort((a, b) => a.fingerprint.localeCompare(b.fingerprint)).map((e) => e.id));
  assert.equal(r.duplicates, 1);
  assert.deepEqual(r.problems.map((p) => p.code), ['tampered']);

  const c = consolidate([door, route, negDoor]);
  assert.deepEqual(c.entries.map((e) => e.id), [route.id]);
  assert.deepEqual(c.conflicts, [`${door.fingerprint}:${door.patchDigest}`]);
});

test('consolidate: order of input does not change the result', () => {
  const es = ['rep-door-width', 'rep-route-loop', 'rep-door-width-round', 'rep-route-timeout'].map((id) => admit(id).entry);
  assert.equal(canonical(consolidate(es)), canonical(consolidate([...es].reverse())));
});

function generations() {
  const door = admit('rep-door-width').entry;
  const route = admit('rep-route-loop').entry;
  const negRound = admit('rep-door-width-round').entry;
  const g1 = buildGeneration({ parent: null, round: 1, baseSha: BASE, entries: [door] }).generation;
  const g2 = buildGeneration({ parent: g1.digest, round: 2, baseSha: BASE, entries: [door, route] }).generation;
  const g3 = buildGeneration({ parent: g2.digest, round: 3, baseSha: BASE, entries: [door, route, negRound] }).generation;
  return { entries: [door, route, negRound], g: { g1, g2, g3 } };
}

test('generation: content-addressed, order-independent, tamper-evident, closed', () => {
  const { entries, g } = generations();
  const again = buildGeneration({ parent: g.g1.digest, round: 2, baseSha: BASE, entries: [entries[1], entries[0]] }).generation;
  assert.equal(again.digest, g.g2.digest);
  assert.deepEqual(validateGeneration(g.g2), []);
  assert.deepEqual(validateGeneration({ ...g.g2, round: 9 }).map((p) => p.code), ['tampered']);
  assert.deepEqual(validateGeneration({ ...g.g2, loraWeights: 'x' }).map((p) => p.code), ['training-not-allowed']);
  assert.deepEqual(buildGeneration({ parent: null, round: 1, baseSha: BASE, entries: [entries[0], entries[0]] }).problems.map((p) => p.code), ['duplicate-entry']);
});

for (const s of longitudinal.scenarios) {
  test(`longitudinal: ${s.name}`, () => {
    const { entries, g } = generations();
    const results = Object.entries(s.results).flatMap(([label, rows]) =>
      Object.entries(rows).map(([task, [passed, score]]) => ({ generation: g[label].digest, task, passed, score })),
    );
    const d = evaluateLongitudinal({
      candidate: g[s.candidate],
      entries,
      references: s.references.map((label) => ({ label, digest: g[label].digest })),
      tasks: longitudinal.tasks,
      results,
      limits: s.limits,
    });
    assert.equal(d.outcome, s.expect.outcome, JSON.stringify(d.reasons));
    assert.deepEqual([...new Set(d.reasons.map((r) => r.code))].sort(), [...s.expect.codes].sort());
    if (s.expect.fresh) assert.equal(d.fresh.length, s.expect.fresh);
    for (const [task, reason] of Object.entries(s.expect.excluded ?? {})) assert.ok(d.excluded.some((x) => x.task === task && x.reason === reason), `${task} ${reason}`);
    assert.equal(d.schema, SCHEMAS.decision);
  });
}

// The root is the owner's baseline and is not evaluated; every later
// generation passes one fresh task its parent fails.
function promoted(candidate, entries) {
  if (candidate.parent === null) return { schema: SCHEMAS.decision, candidate: candidate.digest, outcome: 'promote' };
  const rows = (generation, failing) => longitudinal.tasks.map((t) => ({ generation, task: t.id, passed: t.id !== failing, score: t.id === failing ? 0 : 1 }));
  return evaluateLongitudinal({
    candidate,
    entries,
    references: [{ label: 'parent', digest: candidate.parent }],
    tasks: longitudinal.tasks,
    results: [...rows(candidate.digest, null), ...rows(candidate.parent, 'task-open-01')],
  });
}

test('store: installs only a promoted child of the active generation', () => {
  const { entries, g } = generations();
  let s = emptyStore();
  const skip = install(s, g.g2, promoted(g.g2, entries), entries);
  assert.deepEqual(skip.problems.map((p) => p.code), ['stale'], 'g2 is not a child of an empty store');
  const r1 = install(s, g.g1, promoted(g.g1, entries), entries);
  assert.deepEqual(r1.problems, []);
  s = r1.store;
  assert.deepEqual(install(s, g.g2, { ...promoted(g.g2, entries), outcome: 'hold' }, entries).problems.map((p) => p.code), ['not-promoted']);
  assert.deepEqual(install(s, g.g2, promoted(g.g1, entries), entries).problems.map((p) => p.code), ['decision-subject']);
  assert.deepEqual(install(s, { ...g.g2, entries: [] }, promoted(g.g2, entries), entries).problems.map((p) => p.code), ['tampered']);
  s = install(s, g.g2, promoted(g.g2, entries), entries).store;
  assert.equal(s.active, g.g2.digest);
  assert.equal(s.approvedRoot, g.g1.digest, 'the first installed generation stays the longitudinal anchor');
  assert.deepEqual(install(s, g.g2, promoted(g.g2, entries), entries).problems.map((p) => p.code), ['stale'], 'reinstalling is refused');
});

test('store: revocation epochs only go up, and revoking rolls back to the newest valid ancestor', () => {
  const { entries, g } = generations();
  let s = emptyStore();
  for (const gen of [g.g1, g.g2, g.g3]) s = install(s, gen, promoted(gen, entries), entries).store;
  assert.deepEqual(lineage(s), [g.g3.digest, g.g2.digest, g.g1.digest]);

  const [door, route] = entries;
  const r = revoke(s, route, 1, 'Visited-set repair masked a second loop; see review.');
  assert.deepEqual(r.problems, []);
  assert.equal(r.store.active, g.g1.digest, 'g3 and g2 hold the revoked entry');
  assert.equal(r.rolledBackFrom, g.g3.digest);
  assert.deepEqual(revoke(r.store, door, 1, 'replayed').problems.map((p) => p.code), ['stale-epoch']);
  assert.deepEqual(revoke(r.store, door, 0, 'older').problems.map((p) => p.code), ['stale-epoch']);
  assert.deepEqual(revoke(r.store, door, 2, '').problems.map((p) => p.code), ['reason']);

  const all = revoke(r.store, door, 2, 'Unit conversion moved into the schedule parser.');
  assert.equal(all.store.active, null, 'with every generation revoked nothing is active');
  // A generation holding a revoked entry can never be installed again.
  assert.deepEqual(install(all.store, g.g1, promoted(g.g1, entries), entries).problems.map((p) => p.code), ['revoked-entry']);
  assert.equal(s.active, g.g3.digest, 'revoke returns a new store and leaves the old one unchanged');
});

test('store: a revoked claim stays revoked under new wording or evidence; the opposite claim and other patches do not', () => {
  const { entries, g } = generations();
  const [door] = entries;
  let s = install(emptyStore(), g.g1, promoted(g.g1, entries), entries).store;
  s = revoke(s, door, 1, 'Wrong advice.').store;
  const c = caseNamed('rep-door-width');
  const child = (repair, review = c.review) => {
    const { entry } = admitRepair(repair, review);
    const generation = buildGeneration({ parent: s.active, round: 2, baseSha: BASE, entries: [entry] }).generation;
    const decision = { schema: SCHEMAS.decision, candidate: generation.digest, outcome: 'promote' };
    return { entry, codes: install(s, generation, decision, [entry]).problems.map((p) => p.code) };
  };
  const reworded = child({ ...c.repair, summary: `${c.repair.summary} Reworded.` });
  assert.notEqual(reworded.entry.id, door.id);
  assert.deepEqual(reworded.codes, ['revoked-entry']);
  const reevidenced = child({ ...c.repair, regression: { ...c.repair.regression, receiptDigest: '9'.repeat(64) } });
  assert.deepEqual(reevidenced.codes, ['revoked-entry']);
  assert.deepEqual(child(c.repair, { ...c.review, decision: 'reject', reason: 'Does not work.' }).codes, [], 'recording that the patch does not work is allowed');
  assert.deepEqual(child({ ...c.repair, patchDigest: '8'.repeat(64) }).codes, [], 'a different patch is a different claim');
});

test('store: revoking one entry invalidates every installed copy of the claim, and rollback cannot restore it', () => {
  const c = caseNamed('rep-door-width');
  const door = admit('rep-door-width').entry;
  const copy = admitRepair({ ...c.repair, summary: 'Same patch, other words.' }, c.review).entry;
  const g1 = buildGeneration({ parent: null, round: 1, baseSha: BASE, entries: [] }).generation;
  const g2 = buildGeneration({ parent: g1.digest, round: 2, baseSha: BASE, entries: [copy] }).generation;
  const g3 = buildGeneration({ parent: g2.digest, round: 3, baseSha: BASE, entries: [] }).generation;
  let s = emptyStore();
  for (const g of [g1, g2, g3]) s = install(s, g, promoted(g, [copy]), [copy]).store;
  s = revoke(s, door, 1, 'Wrong advice.').store;
  assert.equal(s.active, g3.digest, 'the active generation does not hold the claim');
  assert.deepEqual(rollback(s, g2.digest).problems.map((p) => p.code), ['revoked-entry']);
  assert.equal(rollback(s, g1.digest).store.active, g1.digest);
});

test('store: install and revoke need the entries themselves, untampered', () => {
  const { entries, g } = generations();
  const [door] = entries;
  const s = emptyStore();
  assert.deepEqual(install(s, g.g1, promoted(g.g1, entries)).problems.map((p) => p.code), ['unknown-entry']);
  assert.deepEqual(install(s, g.g1, promoted(g.g1, entries), [{ ...door, patchDigest: '8'.repeat(64) }]).problems.map((p) => p.code), ['unknown-entry']);
  assert.deepEqual(revoke(s, { ...door, summary: 'changed' }, 1, 'x').problems.map((p) => p.code), ['tampered']);
});

test('store: rollback only to a valid ancestor in the active lineage', () => {
  const { entries, g } = generations();
  let s = emptyStore();
  for (const gen of [g.g1, g.g2, g.g3]) s = install(s, gen, promoted(gen, entries), entries).store;
  assert.equal(rollback(s, g.g1.digest).store.active, g.g1.digest);
  assert.deepEqual(rollback(s, 'f'.repeat(64)).problems.map((p) => p.code), ['not-ancestor']);
});

test('no training: no exported operation or record carries weights or a training step', async () => {
  const mod = await import('./memory.mjs');
  const names = Object.keys(mod).join(' ');
  assert.doesNotMatch(names, /train|weight|fine.?tune/i);
  const { g } = generations();
  assert.doesNotMatch(canonical(g), /weight|train|checkpoint/i);
});

test('freshTasks: fresh for every generation given, so a comparison never uses a task either side has seen', () => {
  const { entries, g } = generations();
  const one = freshTasks([g.g1], entries, longitudinal.tasks);
  const both = freshTasks([g.g1, g.g3], entries, longitudinal.tasks);
  assert.ok(one.fresh.some((t) => t.id === 'task-route-01'), 'g1 never learned from task-route-01');
  assert.ok(both.excluded.some((x) => x.task === 'task-route-01' && x.reason === 'contaminated'));
});
