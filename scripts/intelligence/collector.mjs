#!/usr/bin/env node
// Trusted local pull collector (SCENO-INT-15, #595).
//
// Collects one GitHub Actions run attempt from outside the run: its metadata
// and its artifacts, read-only, through the REST API. Nothing from the run is
// executed, imported or rendered. Each artifact is:
//   1. listed by the API, with GitHub's recorded zip digest;
//   2. downloaded with a byte cap. The redirect is followed once, only to an
//      allow-listed storage host, and the token is never sent there;
//   3. refused unless the zip bytes hash to the recorded digest;
//   4. read in memory by readZip (#587): no traversal, symlink, executable,
//      bomb or duplicate gets through;
//   5. bound to the run by its manifest.json (#586), against a manifest digest
//      and job the caller holds, never against anything in the zip;
//   6. reduced to a record, and its JSON and JSONL members are redacted
//      (#587) before anything is persisted.
//
// The run's provenance decides trust: a run from a fork or from an event that
// runs base-branch code on pull-request content (pull_request_target,
// workflow_run) is collected but never "verified".
//
// The outcome is never a pass for a missing, expired, unreadable or
// unverifiable artifact.

import { createHash, randomBytes } from 'node:crypto';
import { mkdirSync, openSync, readFileSync, writeFileSync, fsyncSync, closeSync, renameSync, rmSync, existsSync, readdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { pathToFileURL } from 'node:url';
import { BoundedInputError, safePath, readBounded, decodeUtf8, parseJson, parseJsonl, readZip } from './bounded-input.mjs';
import { redactValue, redactString, assertNoSecrets, prepareJsonl } from './redact.mjs';
import { validate as validateSchema } from './json-schema.mjs';
import { MANIFEST_FILE, validateManifest, manifestDigest } from './manifest.mjs';

export const SCHEMA = 'sceno.intelligence.collection/v1';

export const LIMITS = Object.freeze({
  metadataBytes: 4 * 1024 ** 2, // one API JSON response
  artifactPages: 10, // 100 artifacts a page
  artifacts: 1000,
  attempts: 20, // other attempts read to tell whose artifact it is
  zipBytes: 64 * 1024 ** 2, // the readZip in-memory limit of #587
});

/** Hosts GitHub redirects artifact downloads to. A suffix match on a whole label. */
export const DOWNLOAD_HOSTS = Object.freeze(['.blob.core.windows.net', '.actions.githubusercontent.com']);

/**
 * Events whose runs execute code from the repository itself. Anything else
 * (pull_request_target, workflow_run, unknown) may run base-branch
 * credentials over pull-request content, so it is not trusted.
 */
export const TRUSTED_EVENTS = Object.freeze(['push', 'pull_request', 'merge_group', 'workflow_dispatch', 'schedule']);

/** Trusted events that run only code already on a branch of the repository, not a pull request's. */
export const REPOSITORY_EVENTS = Object.freeze(['push', 'workflow_dispatch', 'schedule']);

export const OUTCOMES = Object.freeze(['verified', 'unbound', 'untrusted', 'refused', 'missing']);

export const PROBLEMS = Object.freeze([
  // metadata
  'bad-request', 'metadata-unreadable', 'metadata-mismatch', 'too-many-artifacts', 'not-listed', 'duplicate-artifact', 'ambiguous-attempt', 'secret-in-name',
  // download
  'expired', 'no-artifact-digest', 'too-large', 'download-failed', 'redirect-refused', 'size-mismatch', 'zip-digest-mismatch',
  // content (readZip codes are reported as zip:<code>)
  'zip-refused',
  // manifest binding
  'no-manifest', 'invalid-manifest', 'no-trusted-manifest', 'manifest-digest-mismatch', 'identity-mismatch',
  'missing-member', 'member-mismatch', 'extra-member',
  // provenance
  'fork', 'untrusted-event',
  // persistence
  'already-collected', 'invalid-record',
]);

const REPOSITORY = /^[A-Za-z0-9-]{1,39}\/[A-Za-z0-9._-]{1,100}$/;
const RUN_ID = /^[1-9]\d{0,19}$/;
const SHA = /^[0-9a-f]{40}$/;
const HEX64 = /^[0-9a-f]{64}$/;
const DIGEST = /^sha256:([0-9a-f]{64})$/;
export const ARTIFACT_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const ARTIFACT = ARTIFACT_NAME;
const JOB = /^[A-Za-z0-9_-]{1,100}$/;
const WORKFLOW = /^\.github\/workflows\/[A-Za-z0-9_.-]{1,100}\.ya?ml$/;

export class CollectorError extends Error {
  /** @param {string} code @param {string} [detail] @param {number|null} [status] the HTTP status, null when the request itself failed */
  constructor(code, detail, status) {
    super(detail ? `${code}: ${detail}` : code);
    this.name = 'CollectorError';
    this.code = code;
    if (status !== undefined) this.status = status;
  }
}
const fail = (code, detail, status) => {
  throw new CollectorError(code, detail, status);
};

/** A failure worth retrying: the request failed outright, was rate-limited, or the server erred. */
export const isTransient = (e) => e instanceof CollectorError && (e.status === null || e.rateLimited === true || e.status === 429 || (e.status >= 500 && e.status <= 599));

/**
 * The error for a non-success HTTP answer. GitHub's primary and secondary
 * rate limits usually answer 403 with x-ratelimit-remaining: 0 or a
 * retry-after header, not 429; those are marked rateLimited, with the wait
 * the server asked for in retryAfterMs when it gave one.
 */
function httpError(code, res, now) {
  const e = new CollectorError(code, `status ${res.status}`, res.status);
  const header = (name) => res.headers?.get?.(name) ?? null;
  const retryAfter = header('retry-after');
  const remaining = header('x-ratelimit-remaining');
  const reset = header('x-ratelimit-reset');
  if (res.status === 429 || (res.status === 403 && (remaining === '0' || retryAfter !== null))) {
    e.rateLimited = true;
    if (retryAfter !== null && /^\d{1,6}$/.test(retryAfter)) e.retryAfterMs = Number(retryAfter) * 1000;
    else if (reset !== null && /^\d{1,12}$/.test(reset)) e.retryAfterMs = Math.max(0, Number(reset) * 1000 - now());
  }
  return e;
}

/** Drops an answer that will not be read. Its connection may be gone already, which changes nothing. */
async function discard(res) {
  try {
    await res.body?.cancel?.();
  } catch {
    // the status decides
  }
}

const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');

// ---------------------------------------------------------------- transport

/**
 * Read-only access to the REST API. `fetch` is injected (tests pass a fake;
 * the CLI passes globalThis.fetch). The token goes to apiBase only. Error
 * messages never include a URL: a download redirect carries a signed query.
 */
export function makeTransport({ fetch, token, apiBase = 'https://api.github.com', downloadHosts = DOWNLOAD_HOSTS, now = Date.now } = {}) {
  if (typeof fetch !== 'function') fail('bad-request', 'no fetch');
  const base = new URL(apiBase);
  if (base.protocol !== 'https:' || base.username || base.password || base.search) fail('bad-request', 'apiBase');
  const apiHeaders = {
    accept: 'application/vnd.github+json',
    'x-github-api-version': '2022-11-28',
    ...(token ? { authorization: `Bearer ${token}` } : {}),
  };
  const api = (path) => new URL(path, base);

  return {
    /** GET a JSON document from the API under the metadata byte cap, parsed strictly. */
    async getJson(path) {
      let res;
      try {
        res = await fetch(api(path), { method: 'GET', headers: apiHeaders, redirect: 'error' });
      } catch {
        fail('metadata-unreadable', 'request failed', null);
      }
      if (res.status !== 200) {
        await discard(res);
        throw httpError('metadata-unreadable', res, now);
      }
      try {
        const bytes = await readBounded(res.body, LIMITS.metadataBytes);
        return parseJson(decodeUtf8(bytes, { limits: { streamBytes: LIMITS.metadataBytes } }));
      } catch (e) {
        if (e instanceof BoundedInputError) fail('metadata-unreadable', e.code);
        // The connection dropped inside the body: as a failed request.
        fail('metadata-unreadable', 'response interrupted', null);
      }
    },

    /** Downloads an artifact zip: the API answers 302, the storage host answers 200. */
    async getZip(path, maxBytes) {
      let res;
      try {
        res = await fetch(api(path), { method: 'GET', headers: apiHeaders, redirect: 'manual' });
      } catch {
        fail('download-failed', 'request failed', null);
      }
      if (res.status === 410) fail('expired');
      if (res.status !== 302) {
        await discard(res);
        throw httpError('download-failed', res, now);
      }
      const target = allowedDownload(res.headers.get('location'), downloadHosts);
      let blob;
      try {
        // No authorization header: storage takes the signed URL, and the token
        // must not leave the API host.
        blob = await fetch(target, { method: 'GET', headers: {}, redirect: 'error' });
      } catch {
        fail('download-failed', 'request failed', null);
      }
      if (blob.status !== 200) {
        await discard(blob);
        throw httpError('download-failed', blob, now);
      }
      try {
        return await readBounded(blob.body, maxBytes);
      } catch (e) {
        if (e instanceof BoundedInputError) fail('too-large');
        fail('download-failed', 'response interrupted', null);
      }
    },
  };
}

/** The redirect target, if it is plain https to an allow-listed storage host. */
export function allowedDownload(location, hosts = DOWNLOAD_HOSTS) {
  let url;
  try {
    url = new URL(location);
  } catch {
    fail('redirect-refused', 'not a URL');
  }
  if (url.protocol !== 'https:' || url.username || url.password || url.port) fail('redirect-refused', 'scheme, credentials or port');
  const host = url.hostname.toLowerCase();
  if (!hosts.some((suffix) => host.endsWith(suffix) && host.length > suffix.length)) fail('redirect-refused', 'host');
  return url;
}

// ---------------------------------------------------------------- request

/**
 * What the caller asks for, all from its own context, never from the run:
 *   repository  owner/name
 *   runId       decimal string
 *   attempt     positive integer
 *   expect      { [artifactName]: { manifestDigest, job, testedSha? } },
 *               optional. The manifest digest the producing job published
 *               (#588) and the job that uploaded the artifact. Without it, an
 *               artifact can be at most "unbound". testedSha is the commit
 *               the job checked out when that is not the run's head SHA: a
 *               pull_request run tests the merge commit.
 */
export function checkRequest(req) {
  if (!req || typeof req !== 'object') fail('bad-request');
  if (!REPOSITORY.test(req.repository ?? '')) fail('bad-request', 'repository');
  if (typeof req.runId !== 'string' || !RUN_ID.test(req.runId)) fail('bad-request', 'runId');
  if (!Number.isSafeInteger(req.attempt) || req.attempt < 1 || req.attempt > 1_000) fail('bad-request', 'attempt');
  const expect = req.expect ?? {};
  if (typeof expect !== 'object' || Array.isArray(expect)) fail('bad-request', 'expect');
  for (const [name, e] of Object.entries(expect)) {
    if (!ARTIFACT.test(name) || nameHoldsSecret(name) || !e || !HEX64.test(e.manifestDigest ?? '') || !JOB.test(e.job ?? '') || (e.testedSha !== undefined && !SHA.test(e.testedSha))) fail('bad-request', 'expect');
  }
  return { repository: req.repository, runId: req.runId, attempt: req.attempt, expect };
}

// ---------------------------------------------------------------- run

/** The run attempt's metadata, checked against the request. */
export function readRun(meta, req) {
  const run = {
    id: String(meta?.id ?? ''),
    attempt: meta?.run_attempt,
    workflowPath: meta?.path,
    headSha: meta?.head_sha,
    event: meta?.event,
    status: meta?.status,
    conclusion: meta?.conclusion ?? null,
    repository: meta?.repository?.full_name,
    headRepository: meta?.head_repository?.full_name ?? null,
    startedAt: isTime(meta?.run_started_at) ? meta.run_started_at : null,
    updatedAt: isTime(meta?.updated_at) ? meta.updated_at : null,
  };
  if (run.id !== req.runId || run.attempt !== req.attempt || run.repository !== req.repository) fail('metadata-mismatch', 'run identity');
  if (!SHA.test(run.headSha ?? '') || typeof run.event !== 'string' || typeof run.status !== 'string') fail('metadata-mismatch', 'run fields');
  // The path can carry a ref suffix ("…/ci.yml@refs/heads/main"); only the file binds.
  run.workflowPath = typeof run.workflowPath === 'string' ? run.workflowPath.split('@')[0] : '';
  if (!WORKFLOW.test(run.workflowPath)) fail('metadata-mismatch', 'workflow path');
  return run;
}

function isTime(t) {
  return typeof t === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z$/.test(t) && Number.isFinite(Date.parse(t));
}

/**
 * Artifacts are listed per run, not per attempt. One whose creation time is
 * plainly outside this attempt's [started, updated] window belongs to another
 * attempt and is left out. Without usable times it stays in: a trusted
 * manifest's runAttempt can still bind it, and otherwise collectRun refuses it
 * when the run has more than one attempt (ambiguous-attempt).
 */
export function inAttempt(raw, run) {
  if (!run.startedAt || !run.updatedAt || !isTime(raw?.created_at)) return true;
  const t = Date.parse(raw.created_at);
  return t >= Date.parse(run.startedAt) && t <= Date.parse(run.updatedAt);
}

/**
 * The windows of the run's other attempts, as the API gives them. An attempt
 * that is gone (404, 410), or whose metadata is not that attempt's, or a run
 * with too many attempts, gives a window without times, which every artifact
 * falls in. A refusal is stored for good, so every other error is thrown (an
 * expired token or a cut answer says nothing about the attempt), and one still
 * under way without times yet is thrown as transient: a later try decides.
 */
async function otherWindows(transport, req) {
  const path = `/repos/${req.repository}/actions/runs/${req.runId}`;
  const latest = await transport.getJson(path);
  if (String(latest?.id ?? '') !== req.runId || !Number.isSafeInteger(latest?.run_attempt) || latest.run_attempt < req.attempt) fail('metadata-mismatch', 'latest attempt');
  if (latest.run_attempt - 1 > LIMITS.attempts) return [{ startedAt: null, updatedAt: null }];
  const windows = [];
  for (let attempt = 1; attempt <= latest.run_attempt; attempt++) {
    if (attempt === req.attempt) continue;
    let other = { startedAt: null, updatedAt: null };
    try {
      other = readRun(await transport.getJson(`${path}/attempts/${attempt}`), { ...req, attempt });
    } catch (e) {
      if (e?.status !== 404 && e?.status !== 410 && e?.code !== 'metadata-mismatch') throw e;
    }
    if (other.status !== undefined && other.status !== 'completed' && (!other.startedAt || !other.updatedAt)) fail('metadata-unreadable', 'another attempt has no times yet', null);
    windows.push(other);
  }
  return windows;
}

/** The idempotent identity of one collected artifact: the same run, attempt and name always give the same ID. */
export function eventId(repository, runId, attempt, name) {
  return `col_${sha256(JSON.stringify([repository, String(runId), Number(attempt), name])).slice(0, 40)}`;
}

/** Trust from provenance alone. Reasons are problem codes. */
export function trustOf(run) {
  const reasons = [];
  if (run.headRepository !== run.repository) reasons.push('fork');
  if (!TRUSTED_EVENTS.includes(run.event)) reasons.push('untrusted-event');
  // Code a pull-request author controls ran in this run: true for pull_request
  // and merge_group as well. Such a run's own outputs cannot be the source of
  // `expect`; see docs/intelligence/collector.md, "Where expect comes from".
  const pullRequestCode = reasons.length > 0 || !REPOSITORY_EVENTS.includes(run.event);
  return { trusted: reasons.length === 0, event: run.event, headRepository: run.headRepository, pullRequestCode, reasons };
}

async function listArtifacts(transport, req) {
  const base = `/repos/${req.repository}/actions/runs/${req.runId}/artifacts?per_page=100`;
  const all = [];
  for (let page = 1; page <= LIMITS.artifactPages; page++) {
    const body = await transport.getJson(`${base}&page=${page}`);
    if (!Array.isArray(body?.artifacts) || !Number.isSafeInteger(body?.total_count)) fail('metadata-unreadable', 'artifact list');
    all.push(...body.artifacts);
    if (body.total_count > LIMITS.artifacts) fail('too-many-artifacts');
    if (all.length >= body.total_count || body.artifacts.length === 0) return all;
  }
  fail('too-many-artifacts');
}

// ---------------------------------------------------------------- artifact

function readArtifact(a, run) {
  const name = a?.name;
  if (!ARTIFACT.test(name ?? '') || !Number.isSafeInteger(a?.id) || a.id < 1 || !Number.isSafeInteger(a?.size_in_bytes) || a.size_in_bytes < 0)
    fail('metadata-mismatch', 'artifact fields');
  if (String(a.workflow_run?.id ?? '') !== run.id || a.workflow_run?.head_sha !== run.headSha) fail('metadata-mismatch', 'artifact run');
  const m = DIGEST.exec(a.digest ?? '');
  return { id: a.id, name, sizeBytes: a.size_in_bytes, expired: a.expired === true, zipSha256: m ? m[1] : null };
}

/** Members compared in memory against the manifest (the rule of verifyArtifact in #586, without a directory). */
function bindManifest(entries, run, artifact, expected, problems) {
  const file = entries.find((e) => e.path === MANIFEST_FILE);
  if (!file) return problems.push('no-manifest'), null;
  let manifest;
  try {
    manifest = parseJson(decodeUtf8(file.data));
  } catch {
    return problems.push('invalid-manifest'), null;
  }
  if (validateManifest(manifest).length) return problems.push('invalid-manifest'), null;
  const digest = manifestDigest(manifest);
  if (!expected) return problems.push('no-trusted-manifest'), digest;
  if (digest !== expected.manifestDigest) problems.push('manifest-digest-mismatch');
  const w = manifest.workflow;
  if (manifest.repository !== run.repository || manifest.testedSha !== (expected.testedSha ?? run.headSha) || w.path !== run.workflowPath || w.runId !== run.id || w.runAttempt !== run.attempt || w.job !== expected.job || manifest.artifact.name !== artifact.name)
    problems.push('identity-mismatch');
  const present = new Map(entries.filter((e) => e !== file).map((e) => [e.path, e]));
  for (const m of manifest.members) {
    const e = present.get(m.path);
    if (!e) problems.push('missing-member');
    else if (e.data.length !== m.size || sha256(e.data) !== m.sha256) problems.push('member-mismatch');
    present.delete(m.path);
  }
  if (present.size) problems.push('extra-member');
  return digest;
}

/** A string that runs over several lines is log text, whatever file it is in. */
const holdsRawText = (v) =>
  typeof v === 'string' ? /\n/.test(v) : v !== null && typeof v === 'object' && Object.entries(v).some(([k, x]) => holdsRawText(k) || holdsRawText(x));

/**
 * Redacted bytes to persist for one member, or null when the type is not kept.
 * Pattern redaction cannot promise that free text holds no secret, so .txt and .log
 * files, and any JSON with a string over several lines, are recorded by hash
 * and never written. A log in another form is not recognised (collector.md).
 */
export function storable(path, data) {
  const lower = path.toLowerCase();
  try {
    if (lower.endsWith('.jsonl')) {
      const records = parseJsonl(data);
      return holdsRawText(records) ? { refused: 'raw-text' } : { text: prepareJsonl(records).text };
    }
    if (lower.endsWith('.json')) {
      const parsed = parseJson(decodeUtf8(data));
      if (holdsRawText(parsed)) return { refused: 'raw-text' };
      const { value } = redactValue(parsed);
      assertNoSecrets(value);
      const text = JSON.stringify(value) + '\n';
      parseJson(text); // redaction can make a string longer than the reader accepts
      return { text };
    }
    if (lower.endsWith('.txt') || lower.endsWith('.log')) return { refused: 'raw-text' };
  } catch (e) {
    return { refused: e instanceof BoundedInputError ? e.code : e.code === 'secret-residue' ? 'secret-residue' : 'unreadable' };
  }
  return null;
}

/** The caller's own entry: an artifact named like an Object member ("constructor") has none. */
const expectedFor = (req, name) => (Object.hasOwn(req.expect, name) ? req.expect[name] : undefined);

/** A name is written to records and paths, so one that holds a secret is never kept. */
const nameHoldsSecret = (name) => typeof name === 'string' && redactString(name).text !== name;

async function collectArtifact(transport, req, run, trust, raw) {
  const problems = [];
  let artifact;
  try {
    artifact = readArtifact(raw, run);
  } catch (e) {
    return { artifact: { name: ARTIFACT.test(raw?.name ?? '') ? raw.name : null }, outcome: 'refused', problems: [e.code], members: [], files: [] };
  }
  const result = (outcome, extra = {}) => ({ artifact, outcome, problems: [...new Set(problems)], members: [], files: [], ...extra });

  if (artifact.expired) return problems.push('expired'), result('missing');
  if (!artifact.zipSha256) return problems.push('no-artifact-digest'), result('refused');
  if (artifact.sizeBytes > LIMITS.zipBytes) return problems.push('too-large'), result('refused');

  let zip;
  try {
    zip = await transport.getZip(`/repos/${req.repository}/actions/artifacts/${artifact.id}/zip`, Math.min(LIMITS.zipBytes, artifact.sizeBytes));
  } catch (e) {
    if (!(e instanceof CollectorError)) throw e;
    problems.push(e.code);
    // Whether a later try may succeed: backfill (#596) does not store the
    // attempt while any of its downloads failed this way. A token or a signed
    // URL that ran out (401, 403) says nothing about the artifact either.
    const retry =
      e.code === 'download-failed'
        ? { downloadTransient: isTransient(e) || [401, 403, 408].includes(e.status), ...(e.rateLimited ? { downloadRateLimited: true } : {}), ...(e.retryAfterMs !== undefined ? { retryAfterMs: e.retryAfterMs } : {}) }
        : {};
    return result(e.code === 'expired' || e.code === 'download-failed' ? 'missing' : 'refused', retry);
  }
  if (zip.length !== artifact.sizeBytes) problems.push('size-mismatch');
  if (sha256(zip) !== artifact.zipSha256) problems.push('zip-digest-mismatch');
  if (problems.length) return result('refused');

  let entries;
  try {
    entries = readZip(zip);
  } catch (e) {
    if (!(e instanceof BoundedInputError)) throw e;
    problems.push('zip-refused');
    return result('refused', { zipCode: e.code });
  }

  const binding = [];
  const manifestDigestHex = bindManifest(entries, run, artifact, expectedFor(req, artifact.name), binding);
  problems.push(...binding, ...trust.reasons);

  const members = [];
  const files = [];
  const paths = new Set(entries.map((e) => e.path));
  const redactedName = (n) => {
    let name = `redacted-name-${n}`;
    for (let k = 2; paths.has(name); k++) name = `redacted-name-${n}-${k}`; // the artifact may hold a member of that very name
    paths.add(name);
    return name;
  };
  for (const [i, e] of entries.entries()) {
    const kept = nameHoldsSecret(e.path) ? { refused: 'secret-in-name' } : storable(e.path, e.data);
    const stored = kept?.text !== undefined;
    members.push({
      path: kept?.refused === 'secret-in-name' ? redactedName(i + 1) : e.path,
      size: e.data.length,
      sha256: sha256(e.data),
      stored,
      // What was written is redacted text, so it has its own digest (#599, #602).
      ...(stored ? { storedSha256: sha256(Buffer.from(kept.text, 'utf8')) } : {}),
      ...(kept?.refused ? { refused: kept.refused } : {}),
    });
    if (stored) files.push({ path: e.path, text: kept.text });
  }

  // Unbound: nothing to bind against. A manifest the caller expected but the zip lacks is a refusal.
  const expected = expectedFor(req, artifact.name) !== undefined;
  const unbound = binding.length === 1 && (binding[0] === 'no-trusted-manifest' || (binding[0] === 'no-manifest' && !expected));
  const outcome = binding.length && !unbound ? 'refused' : !trust.trusted ? 'untrusted' : unbound ? 'unbound' : 'verified';
  return result(outcome, { manifestDigest: manifestDigestHex, members, files });
}

// ---------------------------------------------------------------- collect

/**
 * Collects one run attempt. Returns { run, trust, artifacts: [record] }, where
 * each record holds the redacted files to persist. Throws CollectorError for a
 * bad request or run metadata that does not match it.
 */
export async function collectRun(transport, request) {
  const req = checkRequest(request);
  const run = readRun(await transport.getJson(`/repos/${req.repository}/actions/runs/${req.runId}/attempts/${req.attempt}`), req);
  const trust = trustOf(run);
  const all = await listArtifacts(transport, req);
  const listed = all.filter((raw) => inAttempt(raw, run));
  // Two artifacts under one name cannot both be the one the caller means:
  // neither is downloaded.
  const count = new Map();
  for (const raw of listed) count.set(raw?.name, (count.get(raw?.name) ?? 0) + 1);
  // Only a trusted manifest names an artifact's attempt. For one the caller
  // expects none for, the creation time has to single out this attempt.
  const unclaimed = listed.filter((raw) => !Object.hasOwn(req.expect, raw?.name));
  const others = unclaimed.length ? await otherWindows(transport, req) : [];
  const ambiguous = new Set(others.length ? unclaimed.filter((raw) => !run.startedAt || !run.updatedAt || others.some((w) => inAttempt(raw, w))) : []);
  const seen = new Set();
  const artifacts = [];
  for (const raw of listed) {
    const name = raw?.name;
    if (nameHoldsSecret(name)) {
      artifacts.push({ artifact: { name: null }, outcome: 'refused', problems: ['secret-in-name'], members: [], files: [] });
      continue;
    }
    if (count.get(name) > 1) {
      if (!seen.has(name) && ARTIFACT.test(name ?? '')) artifacts.push({ artifact: { name }, outcome: 'refused', problems: ['duplicate-artifact'], members: [], files: [] });
      seen.add(name);
      continue;
    }
    if (ambiguous.has(raw) && ARTIFACT.test(name ?? '')) {
      artifacts.push({ artifact: { name }, outcome: 'refused', problems: ['ambiguous-attempt'], members: [], files: [] });
      seen.add(name);
      continue;
    }
    const record = await collectArtifact(transport, req, run, trust, raw);
    seen.add(record.artifact.name);
    artifacts.push(record);
  }
  // An expected artifact the run does not list is missing, never a pass.
  for (const name of Object.keys(req.expect).sort()) {
    if (!seen.has(name)) artifacts.push({ artifact: { name }, outcome: 'missing', problems: ['not-listed'], members: [], files: [] });
  }
  // By name; refusals without a usable name last, in listing order.
  const key = (a) => (a.artifact.name == null ? [1, ''] : [0, a.artifact.name]);
  artifacts.sort((a, b) => {
    const [x, y] = [key(a), key(b)];
    return x[0] - y[0] || (x[1] < y[1] ? -1 : x[1] > y[1] ? 1 : 0);
  });
  return { schema: SCHEMA, repository: req.repository, run, trust, otherAttempts: all.length - listed.length, artifacts };
}

/** The persisted record of one artifact: everything except file contents. */
export function recordOf(collection, a) {
  return {
    schema: SCHEMA,
    repository: collection.repository,
    run: collection.run,
    trust: collection.trust,
    id: eventId(collection.repository, collection.run.id, collection.run.attempt, a.artifact.name),
    artifact: a.artifact,
    outcome: a.outcome,
    problems: a.problems,
    ...(a.zipCode ? { zipCode: a.zipCode } : {}),
    ...(a.manifestDigest ? { manifestDigest: a.manifestDigest } : {}),
    members: a.members,
  };
}

// ---------------------------------------------------------------- schema

export const SCHEMA_PATH = 'schemas/intelligence/collection.v1.schema.json';
let collectionSchema;

/**
 * Checks a parsed _run.json (kind 'run') or record.json (kind 'artifact')
 * against the closed schema, then the rules a schema cannot state. Returns
 * the problems found, [] for a valid record.
 */
export function validateCollectionRecord(kind, record) {
  if (kind !== 'run' && kind !== 'artifact') throw new TypeError('validateCollectionRecord: unknown kind');
  collectionSchema ??= JSON.parse(readFileSync(new URL(`../../${SCHEMA_PATH}`, import.meta.url), 'utf8'));
  const { errors } = validateSchema({ ...collectionSchema, $ref: `#/$defs/${kind}Record` }, record);
  if (errors.length) return errors.map((e) => `${e.path || '/'} ${e.message}`);
  const problems = [];
  const idOf = (name) => eventId(record.repository, record.run.id, record.run.attempt, name);
  if (record.run.repository !== record.repository) problems.push('/run/repository is another repository');
  const { trusted, pullRequestCode, reasons } = trustOf(record.run);
  if (record.trust.trusted !== trusted || record.trust.pullRequestCode !== pullRequestCode || record.trust.event !== record.run.event || record.trust.headRepository !== record.run.headRepository || record.trust.reasons.join() !== reasons.join()) problems.push('/trust does not follow from /run');
  for (const t of [record.run.startedAt, record.run.updatedAt]) if (t !== null && !isTime(t)) problems.push('/run has an impossible time');
  const outcome = (o, at) => {
    const only = (...codes) => o.problems.every((p) => codes.includes(p));
    if (o.outcome === 'missing' && !only('expired', 'download-failed', 'not-listed')) problems.push(`${at} is missing for a reason that refuses it`);
    if (o.outcome === 'unbound' && (!trusted || !only('no-manifest', 'no-trusted-manifest'))) problems.push(`${at} is unbound for another reason`);
    if (o.outcome === 'untrusted' && (trusted || !reasons.every((p) => o.problems.includes(p)) || !only(...reasons, 'no-manifest', 'no-trusted-manifest'))) problems.push(`${at} is untrusted for another reason`);
    if (o.outcome === 'verified' && (o.problems.length || !trusted)) problems.push(`${at} is verified with problems or an untrusted run`);
    if (o.outcome !== 'verified' && !o.problems.length) problems.push(`${at} gives no reason for its outcome`);
  };
  if (kind === 'run') {
    const names = record.artifacts.map((a) => a.name).filter((n) => n !== null);
    if (new Set(names).size !== names.length) problems.push('/artifacts names one artifact twice');
    record.artifacts.forEach((a, i) => {
      if (nameHoldsSecret(a.name)) problems.push(`/artifacts/${i}/name is not one to store`);
      outcome(a, `/artifacts/${i}`);
      if (a.name === null ? a.outcome !== 'refused' || a.id !== undefined : a.id !== idOf(a.name)) problems.push(`/artifacts/${i}/id does not match`);
    });
    return problems;
  }
  outcome(record, '/');
  if (nameHoldsSecret(record.artifact.name)) problems.push('/artifact/name is not one to store');
  if (record.id !== idOf(record.artifact.name)) problems.push('/id does not match');
  if (record.outcome === 'verified' && !record.manifestDigest) problems.push('/manifestDigest is missing');
  if (record.outcome === 'missing' ? record.members.length || record.manifestDigest : record.artifact.expired !== false || !record.artifact.zipSha256 || record.artifact.id === undefined) problems.push('/artifact does not fit the outcome');
  if (new Set(record.members.map((m) => m.path)).size !== record.members.length) problems.push('/members names one path twice');
  record.members.forEach((m, i) => {
    if (!safePath(m.path) || nameHoldsSecret(m.path)) problems.push(`/members/${i}/path is not one to store`);
    if (m.stored !== (m.storedSha256 !== undefined) || (m.stored && m.refused !== undefined)) problems.push(`/members/${i} is stored and not stored`);
  });
  return problems;
}

/** The record as JSON text; one the schema does not allow is never written. */
function recordText(kind, record) {
  const text = JSON.stringify(record, null, 2) + '\n';
  if (validateCollectionRecord(kind, JSON.parse(text)).length) fail('invalid-record');
  return text;
}

// ---------------------------------------------------------------- persist

function writeFileDurable(path, text) {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const fd = openSync(path, 'wx', 0o600);
  try {
    writeFileSync(fd, text); // writeSync may stop short, on a full disk for one, without an error
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
}

/** fsync a directory so a rename into it survives a crash; not every platform allows it. */
function fsyncDir(dir) {
  let fd;
  try {
    fd = openSync(dir, 'r');
    fsyncSync(fd);
  } catch {
    // EISDIR / EPERM on platforms without directory fsync.
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

/** The run-level record: every artifact's outcome, including refusals that have no usable name. */
export function runRecordOf(collection) {
  return {
    schema: SCHEMA,
    repository: collection.repository,
    run: collection.run,
    trust: collection.trust,
    otherAttempts: collection.otherAttempts ?? 0,
    artifacts: collection.artifacts.map((a) => ({
      ...(a.artifact.name ? { id: eventId(collection.repository, collection.run.id, collection.run.attempt, a.artifact.name) } : {}),
      name: a.artifact.name ?? null,
      outcome: a.outcome,
      problems: a.problems,
    })),
  };
}

/**
 * Writes one run attempt as a whole, or not at all:
 *   <outDir>/<runId>/<attempt>/_run.json             runRecordOf(collection)
 *   <outDir>/<runId>/<attempt>/<artifact>/record.json recordOf(collection, a)
 *   <outDir>/<runId>/<attempt>/<artifact>/files/…     redacted members
 * A refused artifact is named in _run.json with its outcome and problems, for
 * audit, but gets no record.json and no files: nothing it carried is kept
 * as evidence (CI24 test 1).
 * ("_run.json" cannot clash with an artifact, whose name starts with a letter
 * or digit.) Everything is built under a temporary name. The attempt directory
 * is then claimed with an exclusive mkdir, so a second collector of the same
 * attempt fails with already-collected instead of replacing it, and the build
 * is renamed over that empty claim. Returns the paths written, relative to outDir.
 */
export function writeCollection(outDir, collection) {
  const runDir = join(outDir, collection.run.id);
  const attempt = String(collection.run.attempt);
  const target = join(runDir, attempt);
  const rel = (...p) => join(collection.run.id, attempt, ...p);
  mkdirSync(runDir, { recursive: true, mode: 0o700 });
  const tmp = join(runDir, `.${attempt}.${randomBytes(6).toString('hex')}.tmp`);
  const written = [];
  let claimed = false;
  try {
    writeFileDurable(join(tmp, '_run.json'), recordText('run', runRecordOf(collection)));
    written.push(rel('_run.json'));
    for (const a of collection.artifacts) {
      if (!a.artifact.name || a.outcome === 'refused') continue;
      writeFileDurable(join(tmp, a.artifact.name, 'record.json'), recordText('artifact', recordOf(collection, a)));
      for (const f of a.files) writeFileDurable(join(tmp, a.artifact.name, 'files', f.path), f.text);
      written.push(rel(a.artifact.name));
    }
    try {
      mkdirSync(target, { mode: 0o700 });
    } catch (e) {
      if (e.code === 'EEXIST') fail('already-collected', rel());
      throw e;
    }
    claimed = true;
    // rename(2) replaces an empty directory: here, only the claim made above.
    renameSync(tmp, target);
    fsyncDir(runDir);
  } catch (e) {
    rmSync(tmp, { recursive: true, force: true });
    if (claimed && existsSync(target) && readdirSync(target).length === 0) rmSync(target, { recursive: true, force: true });
    throw e;
  }
  return written;
}

// ---------------------------------------------------------------- CLI

const USAGE = 'Usage: collector.mjs <owner/name> <run-id> <attempt> --out <dir> [--expect <expect.json>]';

async function main(argv, env) {
  const [repository, runId, attemptText, ...rest] = argv;
  const flags = {};
  for (let i = 0; i < rest.length; i += 2) {
    if (!['--out', '--expect'].includes(rest[i]) || rest[i + 1] === undefined) throw new CollectorError('bad-request', USAGE);
    flags[rest[i].slice(2)] = rest[i + 1];
  }
  if (!flags.out || !/^\d{1,4}$/.test(attemptText ?? '')) throw new CollectorError('bad-request', USAGE);
  let expect = {};
  if (flags.expect) {
    expect = parseJson(decodeUtf8(readFileSync(flags.expect)));
  }
  const transport = makeTransport({ fetch: globalThis.fetch, token: env.GITHUB_TOKEN });
  const collection = await collectRun(transport, { repository, runId, attempt: Number(attemptText), expect });
  // A stored attempt is final, so one with a download that may still succeed is left for another run.
  const retry = collection.artifacts.filter((a) => a.downloadTransient);
  for (const a of retry) console.error(`collector: download-failed\t${a.artifact.name}`);
  if (retry.length) fail('download-failed', 'nothing stored', null);
  const written = writeCollection(flags.out, collection);
  for (const a of collection.artifacts) console.log(`${a.outcome}\t${a.artifact.name}\t${a.problems.join(',')}`);
  console.error(`collector: ${written.length} artifact(s) written`);
  return collection.artifacts.every((a) => a.outcome === 'verified') ? 0 : 1;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  main(process.argv.slice(2), process.env).then(
    (code) => process.exit(code),
    (e) => {
      console.error(e instanceof CollectorError || e instanceof BoundedInputError ? `collector: ${e.code}` : 'collector: failed');
      process.exit(2);
    },
  );
}

