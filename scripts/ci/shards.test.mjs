// #484: the browser shard count comes from one value, the studio-e2e-shard
// matrix. The current workflow must pass the consistency check; the altered
// copies the audit showed passing unnoticed must fail it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { assignmentDigest, checkShardConfig, matrixKeys, shardMatrix, TEST_ID } from './shards.mjs';

const ci = readFileSync(new URL('../../.github/workflows/ci.yml', import.meta.url), 'utf8');
const JOB_TOTAL = '${{ strategy.job-total }}';
/** A copy of ci.yml with one exact edit; fails if the text to edit is not there once. */
function altered(from, to) {
  assert.equal(ci.split(from).length, 2, `expected exactly one ${JSON.stringify(from)} in ci.yml`);
  return ci.replace(from, to);
}

test('the current workflow passes: matrix, discovery, execution and weights agree', () => {
  const result = checkShardConfig(ci);
  assert.deepEqual(result.errors, []);
  assert.equal(result.ok, true);
  assert.deepEqual(shardMatrix(ci), [1, 2, 3, 4, 5]);
  assert.equal(result.total, 5);
});

test('altered copy: a matrix slot removed fails', () => {
  const result = checkShardConfig(altered('shard: [1, 2, 3, 4, 5]', 'shard: [1, 2, 3, 4]'));
  assert.equal(result.ok, false);
  assert.match(result.errors.join('\n'), /weights: 5 weight\(s\) for 4 matrix slot\(s\)/);
  // Dropping the first slot instead leaves a list that is not 1..N.
  assert.match(checkShardConfig(altered('shard: [1, 2, 3, 4, 5]', 'shard: [2, 3, 4, 5]')).errors.join('\n'), /matrix: shard must be the literal list \[1\.\.N\]/);
});

test('altered copy: the execution denominator changed to 2 fails', () => {
  const result = checkShardConfig(altered(`--shard=\${{ matrix.shard }}/${JOB_TOTAL}`, '--shard=${{ matrix.shard }}/2'));
  assert.equal(result.ok, false);
  assert.match(result.errors.join('\n'), /execution: denominator "2" is not/);
});

test('altered copies: a literal discovery count, a missing weight, a fixed slot or a literal label fail', () => {
  const cases = [
    [altered(`scripts/e2e-shards.mjs ${JOB_TOTAL}`, 'scripts/e2e-shards.mjs 4'), /discovery: count "4"/],
    [altered(`scripts/e2e-shards.mjs ${JOB_TOTAL} `, 'scripts/e2e-shards.mjs '), /discovery: count/],
    [altered("PWTEST_SHARD_WEIGHTS: '19:18:20:20:23'", "PWTEST_SHARD_WEIGHTS: '45:55'"), /weights: 2 weight\(s\) for 5 matrix slot\(s\)/],
    [altered('shard: [1, 2, 3, 4, 5]', 'shard: [1, 2, 3, 4, 5, 6]'), /weights: 5 weight\(s\) for 6 matrix slot\(s\)/],
    [altered(`--shard=\${{ matrix.shard }}/${JOB_TOTAL}`, `--shard=1/${JOB_TOTAL}`), /execution: shard slot "1"/],
    [altered('--shard ${{ matrix.shard }} --summary', '--shard 1 --summary'), /diagnostics: slot "1"/],
    [altered(`"studio-e2e \${{ matrix.shard }}/${JOB_TOTAL}"`, '"studio-e2e ${{ matrix.shard }}/4"'), /label: /],
    [altered('shard: [1, 2, 3, 4, 5]', 'shard: ${{ fromJSON(needs.changes.outputs.shards) }}'), /matrix: /],
  ];
  for (const [workflow, reason] of cases) {
    const result = checkShardConfig(workflow);
    assert.equal(result.ok, false, String(reason));
    assert.match(result.errors.join('\n'), reason);
  }
  assert.deepEqual(checkShardConfig('jobs:\n  other:\n    runs-on: x\n'), { ok: false, total: null, errors: ['job studio-e2e-shard not found'] });
});

test('a consistent workflow with another shard count passes (the check has no count of its own)', () => {
  const four = altered('shard: [1, 2, 3, 4, 5]', 'shard: [1, 2, 3, 4]').replace("'19:18:20:20:23'", "'25:25:25:25'");
  assert.deepEqual(checkShardConfig(four), { ok: true, total: 4, errors: [] });
});

test('no step outside the matrix states a shard count', () => {
  // The aggregation step reads the matrix through shardMatrix; a literal count there would be a second value.
  assert.doesNotMatch(ci, /e2e-reconcile\.mjs[^\n]*\b\d+\b/);
  assert.doesNotMatch(ci, /--shard=[^\n]*\/\d/);
});

test('the assignment digest covers the total and every slot, in any id order', () => {
  const a = 'aa-01|', b = 'bb-02|', c = 'cc-03|';
  for (const id of [a, b, c]) assert.match(id, TEST_ID);
  const base = assignmentDigest(2, [[a, b], [c]]);
  assert.match(base, /^[0-9a-f]{64}$/);
  assert.equal(assignmentDigest(2, [[b, a], [c]]), base);
  assert.notEqual(assignmentDigest(2, [[a], [b, c]]), base);
  assert.notEqual(assignmentDigest(2, [[c], [a, b]]), base);
  assert.notEqual(assignmentDigest(3, [[a, b], [c]]), base);
  assert.doesNotMatch('PRIVATE title|', TEST_ID);
});

test('altered copies: an include, an exclude or a second matrix dimension fail (each changes job-total)', () => {
  const row = '        shard: [1, 2, 3, 4, 5]\n';
  const cases = [
    [altered(row, `${row}        include:\n          - shard: 5\n`), /matrix: "include" is not allowed beside shard/],
    [altered(row, `${row}        exclude:\n          - shard: 2\n`), /matrix: "exclude" is not allowed beside shard/],
    [altered(row, `${row}        os: [a, b]\n`), /matrix: "os" is not allowed beside shard/],
    [altered(`      matrix:\n${row}`, '      matrix: { shard: [1, 2, 3, 4, 5], os: [a, b] }\n'), /matrix: /],
  ];
  for (const [workflow, reason] of cases) {
    const result = checkShardConfig(workflow);
    assert.equal(result.ok, false, String(reason));
    assert.match(result.errors.join('\n'), reason);
  }
  assert.deepEqual(matrixKeys(['      matrix:', row.trimEnd(), '    env:']), ['shard']);
});

test('altered copies: weights set anywhere but the job env fail (an inline value would split one step differently)', () => {
  const run = `      - run: npm run test:e2e -- --shard=\${{ matrix.shard }}/${JOB_TOTAL}\n`;
  const cases = [
    altered(run, run.replace('npm run', 'PWTEST_SHARD_WEIGHTS=10:20:70 npm run')),
    altered(run, `${run}        env:\n          PWTEST_SHARD_WEIGHTS: '70:30'\n`),
    ci.replace(/^jobs:\n/m, "env:\n  PWTEST_SHARD_WEIGHTS: '70:30'\njobs:\n"),
    altered("      PWTEST_SHARD_WEIGHTS: '19:18:20:20:23'\n", "      PWTEST_SHARD_WEIGHTS: '19:18:20:20:23'\n      PWTEST_SHARD_WEIGHTS: '30:30:40'\n"),
  ];
  for (const [i, workflow] of cases.entries()) {
    assert.notEqual(workflow, ci, `case ${i}`);
    const result = checkShardConfig(workflow);
    assert.equal(result.ok, false, `case ${i}`);
    assert.match(result.errors.join('\n'), /weights: PWTEST_SHARD_WEIGHTS (?:may appear only as the env of job studio-e2e-shard|is set more than once)/);
  }
});
