#!/usr/bin/env node
// CI sidecar for intelligence evidence (SCENO-INT-08, #588).
//
// Runs after a job's own test step, from what that step already wrote, and
// never instead of it. It runs the existing adapters as child processes, each
// with its own exit code:
//   vitest  test-events.mjs (#584), once per Vitest JSON report;
//   e2e     browser-receipt.mjs receipt (#585), for this shard slot.
// Then it builds manifest.json over everything it wrote (manifest.mjs build,
// #586) and writes the manifest digest to GITHUB_STEP_SUMMARY.
//
// Generation and upload use short advisory steps. Upload also requires a
// built manifest and the separate mandatory artifact safety check.
//
// Trust: in a pull_request run this script, and so the digest it prints, is the
// pull request's own code. The digest is a pointer for people, not a trust
// anchor. A trusted digest comes from outside the run (#595, collector.md).
//
// Usage:
//   node scripts/intelligence/sidecar.mjs vitest --out <dir> --name <artifact> --sha <40-hex>
//     --report <suite>=<vitest.json> [--report ...] [--root <dir>]
//   node scripts/intelligence/sidecar.mjs e2e --out <dir> --name <artifact> --sha <40-hex>
//     --results <results.json> --plan <plan.json> --shard <slot> [--approved <skips.json>]
// Needs GITHUB_RUN_ID, GITHUB_RUN_ATTEMPT, GITHUB_JOB and GITHUB_REPOSITORY,
// as in Actions; manifest build refuses to run without a run identity.
// Exit: 0 every record written, consistent, and the manifest built; 1 written,
// but some record has problems or an input was missing; 2 nothing written.
// Test failures are content, not sidecar failures: a failing suite gives exit 0
// from the vitest mode, and a failed or unverified shard gives exit 1 from e2e,
// as browser-receipt.mjs itself does.

import { spawnSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = fileURLToPath(new URL('.', import.meta.url));
const SUITE = /^(worker|client)$/;
const SHA = /^[0-9a-f]{40}$/;
const NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const DIGEST_LINE = /^manifest-digest=([0-9a-f]{64})$/m;

/** Parses argv after the mode. Repeated --report collects; other flags are single. */
export function parseArgs(argv) {
  const flags = { report: [] };
  for (let i = 0; i < argv.length; i += 2) {
    const key = argv[i];
    const value = argv[i + 1];
    if (!key?.startsWith('--') || value === undefined) return null;
    const name = key.slice(2);
    if (name === 'report') flags.report.push(value);
    else if (name in flags) return null;
    else flags[name] = value;
  }
  return flags;
}

const node = (script, args, env) => spawnSync(process.execPath, [join(HERE, script), ...args], { env, encoding: 'utf8', timeout: 120_000 });

/**
 * Runs one sidecar. Returns { status, steps, digest } and writes nothing to
 * stdout itself; `steps` are [{ step, status }] for the summary. Child output
 * is not echoed: the adapters already keep messages and paths out of it, and
 * the summary carries only fixed text, names and exit codes.
 */
export function runSidecar(mode, flags, env = process.env) {
  if (!flags || !['vitest', 'e2e'].includes(mode) || !SHA.test(flags.sha ?? '') || !NAME.test(flags.name ?? '') || !flags.out) return { status: 2, steps: [], digest: null };
  const steps = [];
  const out = flags.out;
  mkdirSync(out, { recursive: true });
  if (readdirSync(out).length) return { status: 2, steps: [{ step: 'output directory is not empty', status: 2 }], digest: null };

  if (mode === 'vitest') {
    if (!flags.report.length) return { status: 2, steps: [], digest: null };
    for (const spec of flags.report) {
      const [suite, path, ...rest] = spec.split('=');
      if (!SUITE.test(suite ?? '') || !path || rest.length) return { status: 2, steps: [{ step: 'bad --report', status: 2 }], digest: null };
      if (!existsSync(path)) {
        steps.push({ step: `test-events ${suite}: no report`, status: 2 });
        continue;
      }
      const args = [path, join(out, `test-events-${suite}.json`), '--suite', suite, '--sha', flags.sha, ...(flags.root ? ['--root', flags.root] : [])];
      steps.push({ step: `test-events ${suite}`, status: node('test-events.mjs', args, env).status ?? 2 });
    }
  } else {
    if (flags.report.length || !flags.results || !flags.plan || !/^[1-9][0-9]{0,1}$/.test(flags.shard ?? '')) return { status: 2, steps: [], digest: null };
    if (!existsSync(flags.results)) steps.push({ step: `browser-receipt ${flags.shard}: no results`, status: 2 });
    else {
      const args = ['receipt', flags.results, join(out, `browser-receipt-${flags.shard}.json`), '--plan', flags.plan, '--shard', flags.shard, '--sha', flags.sha, ...(flags.approved ? ['--approved', flags.approved] : [])];
      steps.push({ step: `browser-receipt ${flags.shard}`, status: node('browser-receipt.mjs', args, env).status ?? 2 });
    }
  }

  if (!readdirSync(out).length) return { status: 2, steps, digest: null };
  const built = node('manifest.mjs', ['build', out, '--name', flags.name, '--sha', flags.sha], env);
  const digest = built.status === 0 ? (DIGEST_LINE.exec(built.stdout)?.[1] ?? null) : null;
  steps.push({ step: 'manifest', status: digest ? 0 : (built.status ?? 2) || 2 });
  // Exit 2 from an adapter means it wrote nothing (a missing or unreadable input).
  const status = !digest ? 2 : steps.every((s) => s.status === 0) ? 0 : 1;
  return { status, steps, digest };
}

/** Markdown for GITHUB_STEP_SUMMARY: fixed text, the artifact name, exit codes and the digest. */
export function summary(name, { status, steps, digest }) {
  const rows = steps.map((s) => `| ${s.step} | ${s.status} |`).join('\n');
  return [
    `### Intelligence sidecar: ${name}`,
    '',
    'Advisory evidence (SCENO-INT-08). Generation and upload do not affect this job or any required check.',
    '',
    '| Step | Exit |',
    '|---|---|',
    rows,
    '',
    digest
      ? `Manifest digest: \`${digest}\`. Written by this run's own code: in a pull request run, check it against a trusted source (docs/intelligence/ci-sidecars.md).`
      : 'No manifest was built.',
    `Sidecar exit: ${status}.`,
    '',
  ].join('\n');
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const [mode, ...rest] = process.argv.slice(2);
  const flags = parseArgs(rest);
  const result = runSidecar(mode, flags);
  const name = NAME.test(flags?.name ?? '') ? flags.name : 'unnamed';
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, summary(name, result));
  if (result.digest) {
    if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, 'manifest-ready=true\n');
    console.log(`manifest-digest=${result.digest}`);
  }
  console.log(`sidecar ${name}: exit ${result.status} (${result.steps.map((s) => `${s.step}=${s.status}`).join(', ') || 'no steps'})`);
  process.exitCode = result.status;
}
