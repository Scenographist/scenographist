import { describe, expect, it } from 'vitest';
import { attachJourneyCompletion, evaluateJourneyEvidence, gradeBlindJourney } from '../../shared/acceptance/journey-evidence';
import { summarizeRevisionPilot } from '../../shared/acceptance/revision-pilot';
import { hashRecord } from '../../shared/venue/operations';

const digest = (digit: string) => digit.repeat(64);
const now = new Date('2026-12-22T10:30:00Z');
const claim = { id: 'four-handoffs', scope: 'deployed', writer: 'build-agent', reviewer: 'release-reviewer', oracle: digest('c'),
  context: { frontend: 'a'.repeat(40), api: 'b'.repeat(40), input: digest('1'), configuration: digest('2'),
    runtime: 'workerd', browser: 'chromium', receiver: null },
  shards: ['one', 'two'], releasedAt: '2026-12-22T08:00:00Z' };
const result = (shard: string, over = {}) => ({
  claim: claim.id, shard, scope: claim.scope, context: claim.context, oracle: claim.oracle,
  writer: claim.writer, reviewer: claim.reviewer, artifact: digest('3'), observedAt: '2026-12-22T09:00:00Z',
  expiresAt: '2026-12-23T08:00:00Z', attempt: 1, result: 'pass', ...over,
});
const check = (attempts: ReturnType<typeof result>[], known = new Set([digest('3')])) =>
  evaluateJourneyEvidence([claim], { version: 1, attempts }, known, now);

describe('a claim must have matching, fresh evidence from every required shard', () => {
  it('keeps the first failure when an attributable retry passes', async () => {
    expect(await check([result('one', { result: 'fail' }), result('two'), result('one', { attempt: 2 })]))
      .toMatchObject([{ status: 'pass', shards: [{ firstFailure: { attempt: 1, result: 'fail' }, latest: { attempt: 2 } }, { firstFailure: null }] }]);
  });
  it.each([
    ['partial path-selected run', [result('one')], 'missing shard'],
    ['skipped shard', [result('one'), result('two', { result: 'skipped' })], 'skipped'],
    ['dependency outage', [result('one'), result('two', { result: 'outage' })], 'outage'],
    ['expired artifact', [result('one'), result('two', { expiresAt: '2026-12-22T09:30:00Z' })], 'latest evidence expired'],
    ['old attempt from another release', [result('one'), result('two', { context: { ...claim.context, frontend: '3'.repeat(40) } })], 'scope or build differs'],
    ['simulated release claim', [result('one'), result('two', { scope: 'local' })], 'scope or build differs'],
    ['missing initial attempt', [result('one'), result('two', { attempt: 2 })], 'missing or duplicate attempt'],
    ['duplicate attempt', [result('one'), result('two'), result('two')], 'missing or duplicate attempt'],
    ['future observation', [result('one'), result('two', { observedAt: '2026-12-22T10:31:00Z' })], 'observation timing differs'],
  ])('holds a %s', async (_label, rows, reason) => {
    expect(await check(rows)).toMatchObject([{ status: 'hold', shards: [{ hold: null }, { hold: reason }] }]);
  });
  it('requires admitted artifacts and refuses an invented shard and self-review', async () => {
    expect(await check([result('one'), result('two')], new Set())).toMatchObject([{ status: 'hold', shards: [{ hold: 'missing admitted artifact' }, { hold: 'missing admitted artifact' }] }]);
    await expect(check([result('three')])).rejects.toThrow('unknown claim or shard');
    await expect(evaluateJourneyEvidence([{ ...claim, reviewer: claim.writer }], { version: 1, attempts: [] }, new Set(), now)).rejects.toThrow();
  });
});

describe('changed door concurrency and independent grading protocol', () => {
  it('refuses stale contributions in 100 seeded schedules and preserves valid results from the new input only', () => {
    const take = { projectId: 'museum', takeId: 'take-b', revision: 2, sha256: digest('b') };
    const kinds = ['geometry', 'caption', 'emitter', 'render', 'package'] as const;
    const inputs = Object.fromEntries(kinds.map((kind, i) => [kind, digest(String(i + 1))]));
    const correct = kinds.map(kind => ({ take, kind, input: inputs[kind], sha256: digest('c') }));
    const oldInput = correct.map(row => ({ ...row, input: digest('f'), sha256: digest('1') }));
    const oldSnapshot = correct.map(row => ({ ...row, sha256: digest('2'), take: { ...take, revision: 1, takeId: 'take-a' } }));
    for (let seed = 1; seed <= 100; seed++) {
      let x = seed;
      const items = [...correct, ...oldInput, ...oldSnapshot];
      for (let i = items.length - 1; i > 0; i--) {
        x = (Math.imul(x, 1664525) + 1013904223) >>> 0;
        const j = x % (i + 1);
        [items[i], items[j]] = [items[j], items[i]];
      }
      let attached = Object.fromEntries(oldSnapshot.map(row => [row.kind, row]));
      for (const item of items) attached = attachJourneyCompletion(take, inputs, attached, item);
      expect(attached).toEqual(Object.fromEntries(correct.map(row => [row.kind, row])));
      expect(() => attachJourneyCompletion(take, inputs, attached, { ...correct[0], sha256: digest('a') })).toThrow('conflicting outputs');
    }
  });
  it('exercises 12 fault/equivalent pairs with a visible synthetic key and rejects tampered input and self-review', async () => {
    const names = ['units', 'parent-transform', 'quaternion', 'identity', 'mute', 'approval', 'mixed-archive',
      'stale-build', 'missing-shard', 'failed-attempt', 'expiry', 'wrong-purpose'];
    const cases = names.flatMap((family, i) => ['detect', 'accept'].map((expected, j) => ({
      id: family + '-' + j, input: (i * 2 + j).toString(16).padStart(64, '0'), family, expected,
    })));
    const key = { version: 1, reviewer: 'reviewer', cases };
    const pin = await hashRecord(key);
    const submitted = cases.map(({ id, input, expected }) => ({ id, input, result: expected }));
    expect((await gradeBlindJourney('writer', submitted, key, pin)).filter(row => row.pass)).toHaveLength(24);
    const tampered = submitted.map((row, i) => i === 0 ? { ...row, input: digest('e') } : row);
    expect((await gradeBlindJourney('writer', tampered, key, pin)).filter(row => row.pass)).toHaveLength(23);
    await expect(gradeBlindJourney('reviewer', submitted, key, pin)).rejects.toThrow('Independent answer key');
    await expect(gradeBlindJourney('writer', submitted, key, digest('f'))).rejects.toThrow('Independent answer key');
  });
});

describe('counterbalanced pilot ledger rehearsal', () => {
  const effort = { activeSeconds: 100, waitingSeconds: 300, reviewSeconds: 12, repairSeconds: 15, supportSeconds: 20,
    corrections: 1, misunderstoodSuggestions: 1, inaccessibleSteps: 0 };
  const grade = { reviewer: 'grader', a: digest('a'), b: digest('b'), receiver: 'parser', accepted: true, hardViolations: 0 };
  const task = { state: 'complete', grade, effort, costMinor: 30 };
  const row = { studio: 's1', author: 'designer', assignment: 'r1', industry: 'game', order: 'usual-first', assignedAt: '2026-12-01T10:00:00Z',
    usual: task, scenographist: { ...task, effort: { ...effort, activeSeconds: 60 } }, purchase: 'settled', firstProject: 'p1', secondProject: null };
  const base = { version: 1, kind: 'synthetic', currency: 'CAD' };
  it('tracks abandoned work and incomplete windows without counting synthetic effort as observed adoption', () => {
    const converted = { ...row, studio: 'studio-2', assignment: 'r2', firstProject: 'p2', secondProject: { id: 'p3', createdAt: '2026-12-20T10:00:00Z' },
      purchase: 'refunded', scenographist: { ...task, state: 'withdrawn', grade: null, costMinor: 20 } };
    const summary = summarizeRevisionPilot({ ...base, assignments: [row, converted] }, now);
    expect(summary).toMatchObject({ kind: 'synthetic', assigned: 2, completePairs: 1, acceptedPairs: 1, timedPairs: 1,
      medianPairedActiveSaving: .4, settledUnrefunded: 1, secondProjects: 1, overlap: 0, incompleteWindows: 1, disposition: 'hold' });
    expect(summary.byIndustry[0].scenographist).toEqual({
      started: { cases: 2, costsKnown: 2, costMinor: 50 }, accepted: { cases: 1, costsKnown: 1, costMinor: 30 },
    });
  });
  it('rejects self-grading and duplicate projects and holds acceptance on a hard violation', () => {
    expect(() => summarizeRevisionPilot({ ...base, assignments: [{ ...row, author: 'grader' }] }, now)).toThrow('Independent');
    expect(() => summarizeRevisionPilot({ ...base, assignments: [row, { ...row, studio: 's2', assignment: 'r2' }] }, now)).toThrow('Duplicate project');
    expect(summarizeRevisionPilot({ ...base, assignments: [{ ...row, usual: { ...task, grade: { ...grade, hardViolations: 1 } } }] }, now))
      .toMatchObject({ acceptedViolation: true, disposition: 'hold' });
  });
  it('continues only on the planned allocation, and never on a withdrawn studio', () => {
    // Order and brief per row, as in docs/pilot-study-procedure.md. Made-up results.
    const plan = ['uX', 'uY', 'sX', 'uY', 'sX', 'sY', 'sX', 'sY', 'uX', 'sY', 'uX', 'uY'];
    const rows = plan.map((cell, i) => ({ ...row, studio: 's' + i, assignment: 'p' + i, industry: ['game', 'film', 'stage', 'architecture'][Math.floor(i / 3)],
      order: cell[0] === 'u' ? 'usual-first' : 'scenographist-first', usualBrief: cell[1], purchase: i < 4 ? 'settled' : 'none',
      firstProject: 'first-' + i, secondProject: i < 3 ? { id: 'second-' + i, createdAt: '2026-12-10T10:00:00Z' } : null }));
    const run = (assignments: unknown[]) => summarizeRevisionPilot({ ...base, kind: 'participant', assignments }, now).disposition;
    const change = (at: number, over: object) => rows.map((r, i) => i === at ? { ...r, ...over } : r);
    expect(run(rows)).toBe('continue');
    expect(run(rows.map(r => ({ ...r, industry: 'game' })))).toBe('hold');
    expect(run(change(0, { usualBrief: 'Y' }))).toBe('hold');
    expect(run(change(0, { usualBrief: undefined }))).toBe('hold');
    expect(run(rows.slice(1))).toBe('hold');
    const gone = { state: 'withdrawn', effort: null, grade: null, costMinor: null };
    expect(() => run(change(0, { usual: gone, scenographist: gone }))).toThrow('withdrawn studio');
    expect(run(change(0, { usual: gone, scenographist: gone, purchase: 'none', firstProject: null, secondProject: null }))).not.toBe('continue');
  });
});
