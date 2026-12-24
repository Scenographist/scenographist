#!/usr/bin/env node
// Dependency findings and deltas (SCENO-INT-27, #607).
//
// Normalizes the two dependency checks CI already runs (#467) into one
// evidence shape, dependency-findings/v1:
//
//   npm-audit          `npm audit --json`, read through classify() from
//                      scripts/ci/npm-audit.mjs, so the outage-versus-finding
//                      decision is the gate's own, not a second copy
//   dependency-review  the `vulnerable-changes` output of
//                      actions/dependency-review-action on a pull request
//
// An outage is never an empty list of findings. A document is either
//   evaluated      findings (possibly none) and counts per severity, or
//   not-evaluated  a reason code, no findings and no counts (null, not zero).
//
// delta(base, head) classifies findings as new, persisting or resolved. Two
// documents are comparable only when both were evaluated by the same source:
// a finding that vanished because the lookup failed is not resolved.
// remediations(delta, ...) binds each resolved finding to the revision that
// resolved it and, optionally, to a SCENO-INT-25 repair record (#605).
//
// Nothing here changes the npm-audit job, its threshold, dependency-review.yml
// or ci-gate; #467 remains the authority for the gate. Free text from the
// registry (titles, messages) is not stored: findings keep a package name,
// version or range, severity, GHSA ID and advisory URL.
//
// #583 has no dependency kind, so validateFindings() and validateDelta() are
// the closed checks of these documents.
//
// Usage:
//   node scripts/intelligence/dependency-findings.mjs audit <out.json> --sha <40-hex> [--repository o/n] [-- <extra npm audit args>]
//   node scripts/intelligence/dependency-findings.mjs review <vulnerable-changes.json|-> <out.json> --sha <40-hex> [--repository o/n] [--unavailable <reason>]
//   node scripts/intelligence/dependency-findings.mjs delta <base.json> <head.json> <out.json>
// Exit: 0 written; 1 written but not evaluated or not comparable; 2 nothing written.
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { classify, run as runAudit } from '../ci/npm-audit.mjs';
import { recordDigest, validate } from './schemas.mjs';

export const SCHEMA = 'sceno.intelligence.dependency-findings/v1';
export const DELTA_SCHEMA = 'sceno.intelligence.dependency-delta/v1';
export const SOURCES = ['npm-audit', 'dependency-review'];
export const SEVERITIES = ['critical', 'high', 'moderate', 'low', 'info'];
export const NOT_EVALUATED = ['registry-unavailable', 'no-report', 'report-incomplete', 'review-unavailable', 'review-output-invalid', 'unsupported-ecosystem'];
export const NOT_COMPARABLE = ['source-mismatch', 'repository-mismatch', 'base-not-evaluated', 'head-not-evaluated', 'change-report-only', 'same-revision'];

const SHA1 = /^[0-9a-f]{40}$/;
const SHA256 = /^[0-9a-f]{64}$/;
const FINDING = /^d_[0-9a-f]{32}$/;
const REPOSITORY = /^[A-Za-z0-9-]{1,39}\/[A-Za-z0-9._-]{1,100}$/;
const GHSA = /^GHSA(?:-[23456789cfghjmpqrvwx]{4}){3}$/;
// npm package names: optional @scope/, lowercase URL-safe characters.
const PACKAGE = /^(?:@[a-z0-9][a-z0-9._~-]{0,213}\/)?[a-z0-9][a-z0-9._~-]{0,213}$/;
const VERSION = /^[0-9A-Za-z.<>=|~^*+ -]{1,100}$/;
const JOB = /^[A-Za-z0-9_-]{1,100}$/;
const MAX_FINDINGS = 5_000;

const sha256 = (s) => createHash('sha256').update(s).digest('hex');
/** RegExp.test turns an array or number into text first, so the type is checked too. */
const matches = (pattern, v) => typeof v === 'string' && pattern.test(v);
const plain = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const keysAre = (v, keys) => plain(v) && Object.keys(v).length === keys.length && keys.every((k) => Object.hasOwn(v, k));
export function canonical(value) {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (plain(value))
    return `{${Object.keys(value)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${canonical(value[k])}`)
      .join(',')}}`;
  return JSON.stringify(value) ?? 'null';
}
const digestOf = (doc) => {
  const { digest: _d, ...rest } = doc;
  return sha256(canonical(rest));
};
const seal = (body) => ({ ...body, digest: digestOf(body) });

/** The GHSA ID in an advisory URL or field, or null. */
export function ghsaOf(value) {
  const m = /(GHSA(?:-[23456789cfghjmpqrvwx]{4}){3})/.exec(String(value ?? ''));
  return m ? m[1] : null;
}
/**
 * A finding's stable ID: package and advisory. The advisory is its GHSA ID;
 * without one, the transitive package it comes through ("via:<name>"). The
 * source is not part of the ID, so npm audit and dependency review name the
 * same advisory on the same package alike.
 */
export function findingId(pkg, advisory) {
  return `d_${sha256(`${pkg}\0${advisory}`).slice(0, 32)}`;
}
const REGISTRY_ERRORS = new Set(['EAI_AGAIN', 'ECONNABORTED', 'ECONNREFUSED', 'ECONNRESET', 'EHOSTUNREACH', 'ENETUNREACH',
  'ENOTFOUND', 'EPIPE', 'ETIMEDOUT', 'ERR_SOCKET_TIMEOUT', 'E401', 'E403', 'E404', 'E429', 'E500', 'E502', 'E503', 'E504']);
const advisoryUrl = (ghsa) => `https://github.com/advisories/${ghsa}`;
const severityOf = (s) => (SEVERITIES.includes(s) ? s : null);
const countsOf = (findings) => Object.fromEntries(SEVERITIES.map((s) => [s, findings.filter((f) => f.severity === s).length]));

/** A run identity is null or three checked fields: it is copied into exports, so it must not carry free text. */
const validRun = (run) => run === null || (keysAre(run, ['id', 'attempt', 'job']) && matches(/^\d{1,20}$/, run.id) &&
  Number.isSafeInteger(run.attempt) && run.attempt >= 1 && matches(JOB, run.job));

function document({ source, repository, sha, run, evaluation, reason, findings }) {
  if (!SOURCES.includes(source)) throw new Error('unknown source');
  if (!REPOSITORY.test(repository ?? '')) throw new Error('repository must be owner/name');
  if (!SHA1.test(sha ?? '')) throw new Error('sha must be 40 lowercase hex characters');
  if (!validRun(run))
    throw new Error('run must be null or { id, attempt, job }');
  const byId = new Map();
  for (const finding of findings) {
    const prior = byId.get(finding.id);
    if (prior && canonical(prior) !== canonical(finding)) {
      evaluation = 'not-evaluated';
      reason = source === 'npm-audit' ? 'report-incomplete' : 'review-output-invalid';
      break;
    }
    byId.set(finding.id, finding);
  }
  const unique = [...byId.values()].sort((a, b) => (a.id < b.id ? -1 : 1));
  if (unique.length > MAX_FINDINGS) throw new Error('too many findings');
  return seal({
    schema: SCHEMA,
    source,
    repository,
    sha,
    run,
    evaluation,
    reason: evaluation === 'evaluated' ? null : reason,
    counts: evaluation === 'evaluated' ? countsOf(unique) : null,
    findings: evaluation === 'evaluated' ? unique : [],
  });
}

/** The ranges of one advisory, sorted and joined as npm writes alternatives; the package's own range if one is unusable or the list is too long. */
function rangesOf(entries, fallback) {
  const joined = [...new Set(entries.map((a) => a.range))].sort().join(' || ');
  return entries.every((a) => VERSION.test(a.range ?? '')) && VERSION.test(joined) ? joined : fallback;
}

/**
 * From classify()'s result (scripts/ci/npm-audit.mjs). An "unavailable" result
 * is not evaluated; a "findings" result with packages but no advisories keeps
 * each package with its transitive path as the advisory key.
 */
export function fromNpmAudit(result, { repository, sha, run = null }) {
  if (!plain(result) || !['clean', 'findings', 'unavailable'].includes(result.kind)) throw new Error('not an npm-audit classification');
  if (result.kind === 'unavailable')
    return document({ source: 'npm-audit', repository, sha, run, evaluation: 'not-evaluated', reason: (REGISTRY_ERRORS.has(result.reason) || /^[45]\d\d$/.test(result.reason ?? '')) ? 'registry-unavailable' : 'no-report', findings: [] });
  const incomplete = () => document({ source: 'npm-audit', repository, sha, run, evaluation: 'not-evaluated', reason: 'report-incomplete', findings: [] });
  const findings = [];
  const reported = result.packages;
  if (!Array.isArray(reported) || !SEVERITIES.every((s) => Number.isSafeInteger(result.counts?.[s]) && result.counts[s] >= 0) ||
    new Set(reported.map((p) => p?.name)).size !== reported.length ||
    !SEVERITIES.every((s) => reported.filter((p) => p?.severity === s).length === result.counts[s])) return incomplete();
  for (const p of reported) {
    if (!PACKAGE.test(p?.name ?? '') || !Array.isArray(p.advisories) || !Array.isArray(p.via) ||
      p.advisories.length >= 20 || p.via.length >= 20 || p.advisories.some((a) => !ghsaOf(a?.url)) || p.via.some((v) => !PACKAGE.test(v))) return incomplete();
    const range = VERSION.test(p.range ?? '') ? p.range : null;
    // npm lists an advisory once per affected range, so one advisory can appear
    // several times on a package. That is one finding with all of its ranges.
    const byAdvisory = Map.groupBy(p.advisories, (a) => ghsaOf(a.url));
    for (const [ghsa, entries] of byAdvisory)
      findings.push({
        id: findingId(p.name, ghsa),
        package: p.name,
        version: rangesOf(entries, range),
        severity: SEVERITIES.find((s) => entries.some((a) => a.severity === s)) ?? severityOf(p.severity),
        ghsa,
        url: advisoryUrl(ghsa),
        direct: p.direct === true,
        fixAvailable: p.fix === 'none' ? false : p.fix === 'unknown' ? null : true,
      });
    // Transitive paths remain distinct from advisories on this package.
    for (const via of p.via)
      findings.push({
        id: findingId(p.name, `via:${via}`),
        package: p.name,
        version: range,
        severity: severityOf(p.severity),
        ghsa: null,
        url: null,
        direct: p.direct === true,
        fixAvailable: p.fix === 'none' ? false : p.fix === 'unknown' ? null : true,
      });
  }
  // npm counts vulnerable packages. If its count and the packages kept here
  // disagree, or npm failed with nothing counted, the report is not complete
  // enough to call clean.
  const total = SEVERITIES.reduce((n, s) => n + (Number.isSafeInteger(result.counts?.[s]) ? result.counts[s] : 0), 0);
  const kept = new Set(findings.map((f) => f.package)).size;
  if ((result.counts.total !== undefined && result.counts.total !== total) || kept !== total || (result.kind === 'findings' && total === 0))
    return incomplete();
  return document({ source: 'npm-audit', repository, sha, run, evaluation: 'evaluated', reason: null, findings });
}

/**
 * From dependency-review-action's `vulnerable-changes` output (a JSON array).
 * Only `added` changes are findings: a `removed` vulnerable package is what
 * the delta reports as resolved. `null` with a reason means the review did not
 * run or produced no output.
 */
export function fromDependencyReview(changes, { repository, sha, run = null, unavailable = null }) {
  const base = { source: 'dependency-review', repository, sha, run };
  if (unavailable !== null) {
    if (!NOT_EVALUATED.includes(unavailable)) throw new Error('unknown not-evaluated reason');
    return document({ ...base, evaluation: 'not-evaluated', reason: unavailable, findings: [] });
  }
  const invalid = () => document({ ...base, evaluation: 'not-evaluated', reason: 'review-output-invalid', findings: [] });
  if (!Array.isArray(changes) || !changes.every((c) => plain(c) && ['added', 'removed'].includes(c.change_type) &&
    typeof c.ecosystem === 'string' && c.ecosystem.length > 0)) return invalid();
  const findings = [];
  for (const c of changes) {
    if (c.change_type !== 'added') continue;
    if (c.ecosystem !== 'npm') {
      // Only npm changes can be normalized here. A vulnerable package of another
      // ecosystem must not leave a document that reads as a clean review.
      if (Array.isArray(c.vulnerabilities) && c.vulnerabilities.length === 0) continue;
      return document({ ...base, evaluation: 'not-evaluated', reason: 'unsupported-ecosystem', findings: [] });
    }
    if (!PACKAGE.test(c.name ?? '') || !Array.isArray(c.vulnerabilities) || c.vulnerabilities.length === 0) return invalid();
    for (const v of c.vulnerabilities) {
      const fromUrl = ghsaOf(v?.advisory_url);
      const fromId = GHSA.test(v?.advisory_ghsa_id ?? '') ? v.advisory_ghsa_id : null;
      if ((fromId && fromUrl && fromId !== fromUrl) || (!fromId && !fromUrl) || !severityOf(v?.severity)) return invalid();
      const ghsa = fromId ?? fromUrl;
      findings.push({
        id: findingId(c.name, ghsa),
        package: c.name,
        version: VERSION.test(c.version ?? '') ? c.version : null,
        severity: severityOf(v.severity),
        ghsa,
        url: advisoryUrl(ghsa),
        direct: null,
        fixAvailable: null,
      });
    }
  }
  return document({ ...base, evaluation: 'evaluated', reason: null, findings });
}

const FINDING_KEYS = ['id', 'package', 'version', 'severity', 'ghsa', 'url', 'direct', 'fixAvailable'];
const nullableBool = (v) => v === null || typeof v === 'boolean';

/** Problem codes for a findings document; empty when valid. */
export function validateFindings(doc) {
  if (!plain(doc)) return ['not-an-object'];
  const p = [];
  if (!keysAre(doc, ['schema', 'source', 'repository', 'sha', 'run', 'evaluation', 'reason', 'counts', 'findings', 'digest'])) p.push('fields');
  if (doc.schema !== SCHEMA) p.push('schema');
  if (!SOURCES.includes(doc.source)) p.push('source');
  if (!matches(REPOSITORY, doc.repository)) p.push('repository');
  if (!matches(SHA1, doc.sha)) p.push('sha');
  if (!validRun(doc.run)) p.push('run');
  const findings = Array.isArray(doc.findings) ? doc.findings : null;
  if (!findings) p.push('findings');
  else {
    for (const f of findings)
      if (
        !keysAre(f, FINDING_KEYS) ||
        !matches(FINDING, f.id) ||
        !matches(PACKAGE, f.package) ||
        !(f.version === null || matches(VERSION, f.version)) ||
        !(f.severity === null || SEVERITIES.includes(f.severity)) ||
        !(f.ghsa === null || matches(GHSA, f.ghsa)) ||
        f.url !== (f.ghsa === null ? null : advisoryUrl(f.ghsa)) ||
        !nullableBool(f.direct) ||
        !nullableBool(f.fixAvailable)
      )
        p.push('finding');
      else if (f.ghsa !== null && f.id !== findingId(f.package, f.ghsa)) p.push('finding-id');
    const ids = findings.map((f) => f?.id);
    if (new Set(ids).size !== ids.length || canonical(ids) !== canonical([...ids].sort())) p.push('finding-order');
  }
  if (doc.evaluation === 'evaluated') {
    if (doc.reason !== null) p.push('reason');
    if (!keysAre(doc.counts, SEVERITIES) || !SEVERITIES.every((s) => Number.isSafeInteger(doc.counts[s]) && doc.counts[s] >= 0)) p.push('counts');
    else if (findings && canonical(doc.counts) !== canonical(countsOf(findings))) p.push('counts-mismatch');
  } else if (doc.evaluation === 'not-evaluated') {
    // An outage carries no findings and no counts: zero would read as "clean".
    if (!NOT_EVALUATED.includes(doc.reason)) p.push('reason');
    if (doc.counts !== null) p.push('outage-with-counts');
    if (findings && findings.length) p.push('outage-with-findings');
  } else p.push('evaluation');
  if (!matches(SHA256, doc.digest)) p.push('digest');
  else if (digestOf(doc) !== doc.digest) p.push('digest-mismatch');
  return [...new Set(p)];
}

/** New, persisting and resolved findings between a base and a head document. */
export function delta(base, head) {
  for (const d of [base, head]) if (validateFindings(d).length) throw new Error('invalid findings document');
  let reason = null;
  if (base.source !== head.source) reason = 'source-mismatch';
  else if (base.repository !== head.repository) reason = 'repository-mismatch';
  else if (base.evaluation !== 'evaluated') reason = 'base-not-evaluated';
  else if (head.evaluation !== 'evaluated') reason = 'head-not-evaluated';
  else if (base.source === 'dependency-review') reason = 'change-report-only';
  else if (base.sha === head.sha) reason = 'same-revision';
  const baseIds = new Set(base.findings.map((f) => f.id));
  const headIds = new Set(head.findings.map((f) => f.id));
  const sorted = (s) => [...s].sort();
  return seal({
    schema: DELTA_SCHEMA,
    source: base.source,
    repository: base.repository,
    base: { sha: base.sha, digest: base.digest },
    head: { sha: head.sha, digest: head.digest },
    comparable: reason === null,
    reason,
    new: reason ? [] : sorted([...headIds].filter((id) => !baseIds.has(id))),
    persisting: reason ? [] : sorted([...headIds].filter((id) => baseIds.has(id))),
    resolved: reason ? [] : sorted([...baseIds].filter((id) => !headIds.has(id))),
    remediations: [],
  });
}

/**
 * Binds resolved findings to the revision that resolved them. `repairs` maps
 * a finding ID to a verified repair supplied by the trusted qualification caller.
 */
export function withRemediations(d, repairs = {}) {
  if (validateDelta(d).length) throw new Error('invalid delta');
  if (!d.comparable) throw new Error('a delta that is not comparable resolves nothing');
  for (const [id, repair] of Object.entries(repairs)) {
    if (!d.resolved.includes(id)) throw new Error('a repair can only be bound to a resolved finding');
    if (validate('repair', repair).length || repair.status !== 'verified' || repair.repository !== d.repository ||
      repair.testedSha !== d.head.sha || repair.failure.beforeSha !== d.base.sha)
      throw new Error('repair must be verified for the same repository and revision pair');
  }
  const { digest: _d, ...rest } = d;
  return seal({
    ...rest,
    remediations: d.resolved.map((findingId) => ({ findingId, resolvedAt: d.head.sha, repair: Object.hasOwn(repairs, findingId) ? recordDigest(repairs[findingId]) : null })),
  });
}

/** Problem codes for a delta; empty when valid. */
export function validateDelta(d) {
  if (!plain(d)) return ['not-an-object'];
  const p = [];
  if (!keysAre(d, ['schema', 'source', 'repository', 'base', 'head', 'comparable', 'reason', 'new', 'persisting', 'resolved', 'remediations', 'digest'])) p.push('fields');
  if (d.schema !== DELTA_SCHEMA) p.push('schema');
  if (!SOURCES.includes(d.source)) p.push('source');
  if (!matches(REPOSITORY, d.repository)) p.push('repository');
  for (const k of ['base', 'head']) if (!keysAre(d[k], ['sha', 'digest']) || !matches(SHA1, d[k].sha) || !matches(SHA256, d[k].digest)) p.push(k);
  const lists = ['new', 'persisting', 'resolved'];
  for (const k of lists)
    if (!Array.isArray(d[k]) || !d[k].every((id) => matches(FINDING, id)) || canonical(d[k]) !== canonical([...new Set(d[k])].sort())) p.push(k);
  if (lists.every((k) => Array.isArray(d[k]))) {
    const all = lists.flatMap((k) => d[k]);
    if (new Set(all).size !== all.length) p.push('overlap');
  }
  if (d.comparable === true) {
    if (d.source === 'dependency-review' || d.base?.sha === d.head?.sha) p.push('not-comparable-source');
    if (d.reason !== null) p.push('reason');
  } else if (d.comparable === false) {
    if (!NOT_COMPARABLE.includes(d.reason)) p.push('reason');
    if (lists.some((k) => Array.isArray(d[k]) && d[k].length) || (Array.isArray(d.remediations) && d.remediations.length)) p.push('not-comparable-with-results');
  } else p.push('comparable');
  if (!Array.isArray(d.remediations)) p.push('remediations');
  else
    for (const r of d.remediations)
      if (
        !keysAre(r, ['findingId', 'resolvedAt', 'repair']) ||
        !Array.isArray(d.resolved) ||
        !d.resolved.includes(r.findingId) ||
        r.resolvedAt !== d.head?.sha ||
        !(r.repair === null || matches(SHA256, r.repair))
      )
        p.push('remediation');
  if (Array.isArray(d.remediations)) {
    const ids = d.remediations.map((r) => r?.findingId);
    if (canonical(ids) !== canonical([...new Set(ids)].sort())) p.push('remediation-order');
  }
  if (!matches(SHA256, d.digest)) p.push('digest');
  else if (digestOf(d) !== d.digest) p.push('digest-mismatch');
  return [...new Set(p)];
}

export { classify };

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const all = process.argv.slice(2);
  const dash = all.indexOf('--');
  const extra = dash >= 0 ? all.slice(dash + 1) : [];
  const argv = dash >= 0 ? all.slice(0, dash) : all;
  const option = (name) => {
    const i = argv.indexOf(name);
    return i >= 0 ? argv.splice(i, 2)[1] : undefined;
  };
  const sha = option('--sha');
  const repository = option('--repository') ?? 'Scenographist/scenographist';
  const unavailable = option('--unavailable') ?? null;
  const run = /^\d{1,20}$/.test(process.env.GITHUB_RUN_ID ?? '') && /^\d{1,6}$/.test(process.env.GITHUB_RUN_ATTEMPT ?? '') && /^[A-Za-z0-9_-]{1,100}$/.test(process.env.GITHUB_JOB ?? '')
    ? { id: process.env.GITHUB_RUN_ID, attempt: Number(process.env.GITHUB_RUN_ATTEMPT), job: process.env.GITHUB_JOB }
    : null;
  const write = (out, v) => writeFileSync(resolve(out), `${JSON.stringify(v, null, 2)}\n`);
  try {
    const [command, a, b, c] = argv;
    let out;
    if (command === 'audit' && a) {
      out = fromNpmAudit(runAudit(extra), { repository, sha, run });
      write(a, out);
      process.exitCode = out.evaluation === 'evaluated' ? 0 : 1;
    } else if (command === 'review' && a && b) {
      let changes = null;
      if (unavailable === null) {
        try {
          changes = JSON.parse(readFileSync(a === '-' ? 0 : resolve(a), 'utf8'));
        } catch {
          changes = undefined;
        }
      }
      out = fromDependencyReview(changes, { repository, sha, run, unavailable });
      write(b, out);
      process.exitCode = out.evaluation === 'evaluated' ? 0 : 1;
    } else if (command === 'delta' && a && b && c) {
      out = delta(JSON.parse(readFileSync(resolve(a), 'utf8')), JSON.parse(readFileSync(resolve(b), 'utf8')));
      write(c, out);
      process.exitCode = out.comparable ? 0 : 1;
    } else {
      console.error('Usage: dependency-findings.mjs audit <out> --sha <sha> | review <changes.json|-> <out> --sha <sha> [--unavailable <reason>] | delta <base> <head> <out>');
      process.exitCode = 2;
    }
  } catch {
    console.error('dependency-findings: nothing written (invalid arguments, commit or input document).');
    process.exitCode = 2;
  }
}
