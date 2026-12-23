#!/usr/bin/env node
// The always-reported CI gate (`ci-gate`). It passes only when every job in
// ci.yml finished as the truth table below allows; see docs/ci.md.
//
//   job class  | route full | route prose (PR, docs Markdown only)
//   -----------+------------+-------------------------------------
//   always     | success    | success
//   routed     | success    | success or skipped
//   any        | failure, cancelled, skipped-when-not-allowed, missing or unknown => gate fails
//
// The route comes from the `changes` job: it must have succeeded and said
// full=true or full=false; a push must be full. Usage (in ci-gate):
//   NEEDS_JSON='${{ toJSON(needs) }}' EVENT_NAME=... node scripts/ci/gate.mjs

import { appendFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

/** Jobs that must succeed on every run. */
export const ALWAYS = ['changes', 'npm-audit', 'workflow-lint', 'studio-e2e'];
/** Jobs that may be skipped, but only when the route is prose. */
export const ROUTED = [
  'mvr-interop',
  'validate',
  'studio-e2e-shard',
  'device-software',
  'cad-readback',
  'export-parsers',
  'receiving-blender',
  // Owned by the receiving lane: skipped exactly when receiving-blender is.
  'receiving-blender-artifact',
  'publication-readback',
  'sam3d-cpu',
  'sam3d-container-check',
  'deployment-preflight',
];

/** The verdict for one job result: 'pass' or a reason it fails. */
export function verdict(kind, result, route) {
  if (result === 'success') return 'pass';
  if (result === 'skipped' && kind === 'routed' && route === 'prose') return 'pass';
  if (result === 'skipped') return kind === 'routed' ? 'skipped but the route is full' : 'skipped but must always run';
  return result ? `result ${result}` : 'missing';
}

/** Decides the route the jobs should have followed, or a reason it is unknown. */
export function routeFrom(needs, event) {
  const ch = needs?.changes;
  if (!ch || ch.result !== 'success') return { error: `changes ${ch?.result ?? 'missing'}` };
  const full = ch.outputs?.full;
  if (full === 'true') return { route: 'full' };
  if (full === 'false') {
    if (event !== 'pull_request') return { error: `route prose on ${event || '(no event)'}` };
    return { route: 'prose' };
  }
  return { error: `changes output full=${JSON.stringify(full)}` };
}

export function decide(needs, { event } = {}) {
  const rows = [];
  const { route, error } = routeFrom(needs, event);
  if (error) rows.push({ job: '(route)', result: '-', verdict: error });
  const known = new Set([...ALWAYS, ...ROUTED]);
  for (const job of Object.keys(needs ?? {})) {
    if (!known.has(job)) rows.push({ job, result: needs[job]?.result ?? '-', verdict: 'not in the gate table' });
  }
  for (const [kind, jobs] of [['always', ALWAYS], ['routed', ROUTED]]) {
    for (const job of jobs) {
      const result = needs?.[job]?.result;
      rows.push({ job, kind, result: result ?? '-', verdict: verdict(kind, result, route) });
    }
  }
  return { ok: rows.every((r) => r.verdict === 'pass'), route: route ?? 'unknown', rows };
}

function main() {
  let needs;
  try {
    needs = JSON.parse(process.env.NEEDS_JSON ?? '');
  } catch {
    needs = null;
  }
  const { ok, route, rows } = needs ? decide(needs, { event: process.env.EVENT_NAME }) : { ok: false, route: 'unknown', rows: [{ job: '(needs)', result: '-', verdict: 'NEEDS_JSON unreadable' }] };
  const table = ['| job | result | verdict |', '|---|---|---|', ...rows.map((r) => `| ${r.job} | ${r.result} | ${r.verdict} |`)];
  const head = `ci-gate: ${ok ? 'pass' : 'FAIL'} (route ${route})`;
  console.log([head, ...rows.map((r) => `  ${r.job.padEnd(24)} ${String(r.result).padEnd(10)} ${r.verdict}`)].join('\n'));
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `### ${head}\n\n${table.join('\n')}\n`);
  process.exitCode = ok ? 0 : 1;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) main();
