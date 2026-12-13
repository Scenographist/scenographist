// Browser shard count: one value, and the checks that keep everything else on it.
//
// The one value is the `shard` matrix of the `studio-e2e-shard` job in
// .github/workflows/ci.yml. The discovery count, the execution denominator and
// the summary label read `strategy.job-total`, which GitHub derives from that
// matrix; the weight count is checked against it here (on every pull request,
// in workflow-lint) and again by scripts/e2e-shards.mjs before any test runs.
// The aggregation step (scripts/ci/e2e-reconcile.mjs) reads the same matrix.
// No npm dependencies: workflow-lint and studio-e2e run this without `npm ci`.
import { createHash } from 'node:crypto';

export const SHARD_JOB = 'studio-e2e-shard';
const JOB_TOTAL = '${{ strategy.job-total }}';
const SLOT = '${{ matrix.shard }}';

/** `<spec id>|<project id>`, the identity scripts/e2e-shards.mjs lists. Hex and a project name only. */
export const TEST_ID = /^[0-9a-f]{1,64}(?:-[0-9a-f]{1,64})?\|[A-Za-z0-9_-]{0,64}$/;

/** SHA-256 over the complete assignment: the shard total and every slot's sorted ids. */
export function assignmentDigest(total, assignment) {
  const canonical = JSON.stringify({ total, assignment: assignment.map((ids) => [...ids].sort()) });
  return createHash('sha256').update(canonical).digest('hex');
}

/** The lines of one top-level job block (two-space job id), without the id line. */
export function jobBlock(workflow, job) {
  const lines = String(workflow).split('\n');
  const start = lines.findIndex((l) => l === `  ${job}:`);
  if (start < 0) return null;
  const rest = lines.slice(start + 1);
  const end = rest.findIndex((l) => /^ {0,2}\S/.test(l) && !/^\s*#/.test(l));
  return (end < 0 ? rest : rest.slice(0, end)).filter((l) => !/^\s*#/.test(l));
}

/** The matrix slots of the shard job, e.g. [1, 2], or null when there is no literal list. */
export function shardMatrix(workflow) {
  const block = jobBlock(workflow, SHARD_JOB);
  if (!block) return null;
  const rows = block.filter((l) => /^ {8}shard:/.test(l));
  if (rows.length !== 1) return null;
  const m = /^ {8}shard:\s*\[([0-9,\s]*)\]\s*$/.exec(rows[0]);
  if (!m) return null;
  const slots = m[1].split(',').map((s) => s.trim()).filter(Boolean).map(Number);
  return slots.every((n) => Number.isSafeInteger(n)) ? slots : null;
}

/** The keys written under the shard job's `matrix:` (an inline `matrix: <value>` is one key, the value itself). */
export function matrixKeys(block) {
  const start = block.findIndex((l) => /^ {6}matrix:/.test(l));
  if (start < 0) return [];
  const inline = block[start].replace(/^ {6}matrix:\s*/, '').trim();
  if (inline) return [inline];
  const keys = [];
  for (const line of block.slice(start + 1)) {
    if (!line.trim()) continue;
    if (line.search(/\S/) <= 6) break;
    keys.push(/^ {8}([A-Za-z0-9_-]+):/.exec(line)?.[1] ?? line.trim());
  }
  return keys;
}

/**
 * The consistency check. Passes only when the matrix is exactly 1..N and every
 * other place a shard count appears is derived from it. Returns the reasons it
 * does not.
 */
export function checkShardConfig(workflow) {
  const errors = [];
  const block = jobBlock(workflow, SHARD_JOB);
  if (!block) return { ok: false, total: null, errors: [`job ${SHARD_JOB} not found`] };
  const slots = shardMatrix(workflow);
  const total = slots?.length ?? null;
  if (!slots || total < 1 || total > 8 || slots.some((n, i) => n !== i + 1))
    errors.push(`matrix: shard must be the literal list [1..N] with N from 1 to 8, found ${JSON.stringify(slots)}`);
  // Nothing else in the matrix may change strategy.job-total: no second
  // dimension, no include or exclude.
  for (const key of matrixKeys(block))
    if (key !== 'shard') errors.push(`matrix: ${JSON.stringify(key)} is not allowed beside shard (it changes ${JOB_TOTAL})`);
  const text = block.join('\n');

  // Weight count: one weight per matrix slot, set once, in the job's env.
  // An inline assignment on a step would split that step differently.
  const mentions = String(workflow).split('\n').filter((l) => !/^\s*#/.test(l) && l.includes('PWTEST_SHARD_WEIGHTS'));
  const weights = block.map((l) => /^ {6}PWTEST_SHARD_WEIGHTS:\s*(\S+)\s*$/.exec(l)?.[1]).filter(Boolean).map((w) => w.replace(/^['"]|['"]$/g, ''));
  if (weights.length > 1) errors.push('weights: PWTEST_SHARD_WEIGHTS is set more than once');
  if (mentions.length > weights.length)
    errors.push(`weights: PWTEST_SHARD_WEIGHTS may appear only as the env of job ${SHARD_JOB}, found ${mentions.length - weights.length} other mention(s)`);
  for (const w of weights) {
    if (!/^\d{1,3}(?::\d{1,3}){0,7}$/.test(w)) errors.push(`weights: ${JSON.stringify(w)} is not colon-separated integers`);
    else if (total !== null && w.split(':').length !== total)
      errors.push(`weights: ${w.split(':').length} weight(s) for ${total} matrix slot(s)`);
  }

  // Execution: every --shard=<slot>/<total> reads the matrix slot and job-total.
  const runs = [...text.matchAll(/--shard=(\$\{\{[^}]*\}\}|[^\s/]*)\/(\$\{\{[^}]*\}\}|[^\s'"]*)/g)];
  if (!runs.length) errors.push('execution: no --shard=<slot>/<total> argument');
  for (const [, slot, denominator] of runs) {
    if (slot !== SLOT) errors.push(`execution: shard slot ${JSON.stringify(slot)} is not ${SLOT}`);
    if (denominator !== JOB_TOTAL) errors.push(`execution: denominator ${JSON.stringify(denominator)} is not ${JOB_TOTAL}`);
  }

  // Discovery: scripts/e2e-shards.mjs is told the same total.
  const discovery = [...text.matchAll(/scripts\/e2e-shards\.mjs(?:[ \t]+(\$\{\{[^}]*\}\}|[^\s'"&|;]+))?/g)];
  if (!discovery.length) errors.push('discovery: scripts/e2e-shards.mjs is not run');
  for (const [, arg] of discovery)
    if (arg !== JOB_TOTAL) errors.push(`discovery: count ${JSON.stringify(arg ?? '')} is not ${JOB_TOTAL}`);

  // Diagnostics: the planned ids are compared for this job's own slot.
  const diagnostics = [...text.matchAll(/--shard[ \t]+(\$\{\{[^}]*\}\}|[^\s'"]+)/g)];
  if (!diagnostics.length) errors.push('diagnostics: no --shard <slot> for the planned-id comparison');
  for (const [, slot] of diagnostics) if (slot !== SLOT) errors.push(`diagnostics: slot ${JSON.stringify(slot)} is not ${SLOT}`);

  // Any other "<slot>/<count>" (a label, say) must not carry its own count.
  for (const [, denominator] of text.matchAll(/\$\{\{ matrix\.shard \}\}\/(\$\{\{[^}]*\}\}|[^\s'"]*)/g))
    if (denominator !== JOB_TOTAL) errors.push(`label: "${SLOT}/${denominator}" does not use ${JOB_TOTAL}`);

  return { ok: errors.length === 0, total, errors: [...new Set(errors)] };
}
