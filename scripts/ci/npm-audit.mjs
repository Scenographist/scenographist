#!/usr/bin/env node
// Runs the blocking dependency audit and says which of three things happened
// (#467): the audit ran clean, the audit reported findings, or the registry /
// advisory lookup was unavailable so nothing was audited.
//
// The threshold is unchanged: the command is `npm audit --audit-level=low`
// and this script exits with npm's own status. An unavailable registry still
// fails the job (and so ci-gate); only the summary differs. If npm exits 0
// without a readable report, the script fails closed.
//
// `--json` output is not echoed, so the detail the plain command printed is
// written here instead: per package the severity, affected range, advisory
// title and link, dependency path and whether a fix is available; on an
// outage, npm's own stderr.
//
// Usage (in the `npm-audit` job): node scripts/ci/npm-audit.mjs
// Extra arguments are passed to `npm audit` (the tests point it at a local registry).

import { spawnSync } from 'node:child_process';
import { appendFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

export const AUDIT_ARGS = ['audit', '--audit-level=low', '--json'];
const SEVERITIES = ['critical', 'high', 'moderate', 'low', 'info'];

function parse(stdout) {
  try {
    const value = JSON.parse(stdout);
    return value && typeof value === 'object' && !Array.isArray(value) ? value : undefined;
  } catch {
    return undefined;
  }
}

const clean = (value) => String(value ?? '').replace(/[^\x20-\x7e]+/g, ' ').replace(/[`|<>]/g, '').trim().slice(0, 200);
// Links are printed only when they are plain https URLs (no markup, no spaces).
const link = (value) => (typeof value === 'string' && /^https:\/\/[A-Za-z0-9.-]+(?:\/[A-Za-z0-9._~%\/#?=&+-]*)?$/.test(value) && value.length <= 200 ? value : '');
// A semver range needs `<` and `>`: it is kept to range characters and shown as a code span.
const range = (value) => (typeof value === 'string' ? value.replace(/[^0-9A-Za-z.<>=|~^*+ -]+/g, '').trim().slice(0, 100) : '');
const list = (value) => (Array.isArray(value) ? value : []);

function fixOf(fix) {
  if (fix === true) return 'available (npm audit fix)';
  if (fix && typeof fix === 'object') return clean(`${fix.name ?? ''}@${fix.version ?? ''}${fix.isSemVerMajor ? ' (semver-major)' : ''}`);
  return fix === false ? 'none' : 'unknown';
}

/** One package from the report's `vulnerabilities`, reduced to cleaned text. */
function packageOf(v) {
  const via = list(v?.via);
  return {
    name: clean(v?.name),
    severity: clean(v?.severity),
    range: range(v?.range),
    direct: v?.isDirect === true,
    advisories: via
      .filter((a) => a && typeof a === 'object')
      .map((a) => ({ title: clean(a.title), url: link(a.url), severity: clean(a.severity), range: range(a.range) }))
      .slice(0, 20),
    via: via.filter((a) => typeof a === 'string').map(clean).filter(Boolean).slice(0, 20),
    paths: list(v?.nodes).map(clean).filter(Boolean).slice(0, 10),
    fix: fixOf(v?.fixAvailable),
  };
}

/**
 * Classifies one `npm audit --json` run.
 * kind: 'clean' | 'findings' | 'unavailable'. exitCode is what the job exits with.
 */
export function classify({ status, stdout = '', stderr = '', spawnError }) {
  const report = parse(stdout);
  const counts = report?.metadata?.vulnerabilities;
  const hasReport = report !== undefined && report.error === undefined && counts && typeof counts === 'object' && SEVERITIES.every((s) => Number.isInteger(counts[s]));
  if (!hasReport) {
    // npm prints { message, error: { summary, detail } } when the lookup fails.
    const message = clean(report?.message) || clean(/\bnpm (?:ERR!|error) (?!code )(.+)/.exec(stderr)?.[1]);
    const reason =
      clean(report?.error?.code) ||
      clean(/\bnpm (?:ERR!|error) code (\S+)/.exec(stderr)?.[1]) ||
      clean(/\b(E[A-Z_]{3,}|[45]\d\d)\b/.exec(message)?.[1]) ||
      (spawnError ? clean(spawnError.code ?? spawnError.message) : '') ||
      'no audit report';
    const detail = clean(report?.error?.summary) || message;
    return { kind: 'unavailable', exitCode: status || 1, reason, detail, counts: undefined, packages: [], stderr: String(stderr ?? '') };
  }
  const total = SEVERITIES.reduce((n, s) => n + counts[s], 0);
  const packages = Object.values(report.vulnerabilities ?? {})
    .map(packageOf)
    .filter((v) => v.name)
    .sort((a, b) => a.name.localeCompare(b.name));
  // A signal (status null) or any other non-zero status stays a failure.
  const exitCode = status === 0 ? 0 : status || 1;
  return { kind: total > 0 || exitCode !== 0 ? 'findings' : 'clean', exitCode, reason: '', detail: '', counts, packages, stderr: String(stderr ?? '') };
}

/** Markdown for the step summary: three separate lines, never merged. */
export function summarize(result) {
  const lines = ['### npm audit', ''];
  if (result.kind === 'unavailable') {
    lines.push(
      `- Registry / advisory lookup: **unavailable** (${result.reason}${result.detail ? `: ${result.detail}` : ''})`,
      '- Audit findings: **not evaluated** (no report was returned; this is not a finding)',
    );
  } else {
    const c = result.counts;
    const total = SEVERITIES.reduce((n, s) => n + c[s], 0);
    lines.push(
      '- Registry / advisory lookup: **available**',
      `- Audit findings: **${total}** (${SEVERITIES.map((s) => `${s} ${c[s]}`).join(', ')})`,
    );
    for (const p of result.packages.slice(0, 50)) {
      lines.push(`  - \`${p.name}\` (${p.severity || 'unknown'})${p.direct ? ', direct dependency' : ''}`);
      if (p.range) lines.push(`    - affected range: \`${p.range}\``);
      for (const a of p.advisories) lines.push(`    - advisory: ${a.title || 'untitled'}${a.range ? ` (\`${a.range}\`)` : ''}${a.url ? ` ${a.url}` : ''}`);
      if (p.via.length) lines.push(`    - through: ${p.via.join(', ')}`);
      if (p.paths.length) lines.push(`    - path: ${p.paths.join(', ')}`);
      lines.push(`    - fix: ${p.fix}`);
    }
    if (result.packages.length > 50) lines.push(`  - and ${result.packages.length - 50} more`);
  }
  lines.push(
    '- New dependencies: reported separately by the `dependency-review` workflow on pull requests',
    '',
    `Threshold \`--audit-level=low\`, unchanged. Job result: **${result.exitCode === 0 ? 'pass' : 'fail'}** (exit ${result.exitCode}).`,
    '',
  );
  return lines.join('\n');
}

/**
 * npm's stderr for the job log, at most 60 lines. Each line is prefixed, so
 * registry-controlled text cannot start a line with a workflow command.
 */
export function stderrLines(stderr) {
  return String(stderr ?? '')
    .split(/\r?\n/)
    .map((l) => l.replace(/[^\x20-\x7e]+/g, ' ').trimEnd())
    .filter(Boolean)
    .slice(0, 60)
    .map((l) => `npm stderr: ${l.slice(0, 500)}`);
}

export function run(extraArgs = [], options = {}) {
  const child = spawnSync('npm', [...AUDIT_ARGS, ...extraArgs], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, ...options });
  return classify({ status: child.status, stdout: child.stdout ?? '', stderr: child.stderr ?? '', spawnError: child.error });
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const result = run(process.argv.slice(2));
  const summary = summarize(result);
  console.log(summary);
  if (result.kind !== 'clean') for (const line of stderrLines(result.stderr)) console.error(line);
  if (result.kind === 'unavailable') console.error('npm-audit: the registry or advisory lookup was unavailable; nothing was audited.');
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, summary);
  process.exit(result.exitCode);
}
