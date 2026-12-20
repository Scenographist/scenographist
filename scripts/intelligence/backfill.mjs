#!/usr/bin/env node
// Durable backfill and checkpoint (SCENO-INT-16, #596).
//
// Walks a repository's completed Actions runs, newest first, a bounded number
// of pages at a time. It collects every attempt of every run with the trusted
// collector of #595, and records progress in a checkpoint so it can be
// stopped and run again at any time:
//   - an attempt is marked done only after its directory is fully written
//     (writeCollection writes an attempt whole or not at all);
//   - if the process dies between the two, the next run finds the attempt
//     on disk (already-collected), checks it, and marks it done;
//   - transient failures (network, 429, 5xx) are retried with bounded
//     backoff; anything else is recorded as failed and retried on a later run;
//   - expired, gone or unlisted artifacts are written as missing receipts and
//     are never a pass;
//   - a re-run attempt is its own directory, beside the earlier ones.
//
// Every collected artifact has an idempotent ID (eventId in collector.mjs):
// collecting the same attempt twice gives the same IDs and writes nothing new.

import { randomBytes } from 'node:crypto';
import { existsSync, readFileSync, mkdirSync, openSync, writeSync, fsyncSync, closeSync, renameSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { BoundedInputError, decodeUtf8, parseJson } from './bounded-input.mjs';
import { CollectorError, SCHEMA as COLLECTION_SCHEMA, collectRun, writeCollection, isTransient, makeTransport } from './collector.mjs';

export const SCHEMA = 'sceno.intelligence.backfill-checkpoint/v1';
export const CHECKPOINT_FILE = 'checkpoint.json';

export const LIMITS = Object.freeze({
  pages: 10, // run-list pages of 100 per invocation
  attemptsPerRun: 20,
  checkpointEntries: 100_000,
  retries: 3, // extra tries for a transient failure
});

/** Checkpoint entry states. Only "collected" is final; "failed" is tried again on the next run. */
export const STATES = Object.freeze(['collected', 'failed']);

const REPOSITORY = /^[A-Za-z0-9-]{1,39}\/[A-Za-z0-9._-]{1,100}$/;
const WORKFLOW_FILE = /^[A-Za-z0-9_.-]{1,100}\.ya?ml$/;
// Only characters that need no escaping in a query string.
const BRANCH = /^[A-Za-z0-9._/-]{1,255}$/;
const KEY = /^[1-9]\d{0,19}\/[1-9]\d{0,3}$/;
const CODE = /^[a-z][a-z0-9-]{0,40}$/;

export class BackfillError extends Error {
  constructor(code, detail) {
    super(detail ? `${code}: ${detail}` : code);
    this.name = 'BackfillError';
    this.code = code;
  }
}
const fail = (code, detail) => {
  throw new BackfillError(code, detail);
};

// ---------------------------------------------------------------- checkpoint

export const emptyCheckpoint = (repository) => ({ schema: SCHEMA, repository, attempts: {} });

/** Closed check of a parsed checkpoint. Returns a list of problems; empty when valid. */
export function validateCheckpoint(c, repository) {
  const problems = [];
  if (!c || typeof c !== 'object' || Array.isArray(c)) return ['not an object'];
  const keys = Object.keys(c).sort().join(',');
  if (keys !== 'attempts,repository,schema') problems.push('fields');
  if (c.schema !== SCHEMA) problems.push('schema');
  if (c.repository !== repository) problems.push('repository');
  if (!c.attempts || typeof c.attempts !== 'object' || Array.isArray(c.attempts)) return [...problems, 'attempts'];
  const entries = Object.entries(c.attempts);
  if (entries.length > LIMITS.checkpointEntries) problems.push('too many entries');
  for (const [key, e] of entries) {
    const fields = e && typeof e === 'object' && !Array.isArray(e) ? Object.keys(e).sort().join(',') : '';
    const ok =
      KEY.test(key) &&
      Number.isSafeInteger(e.tries) &&
      e.tries >= 1 &&
      (e.state === 'collected' ? fields === 'artifacts,state,tries' && Number.isSafeInteger(e.artifacts) && e.artifacts >= 0 : fields === 'code,state,tries' && CODE.test(e.code ?? ''));
    if (!ok) problems.push(`entry ${key.slice(0, 30)}`);
  }
  return problems;
}

/** Reads the checkpoint from outDir, strictly. A missing file is an empty checkpoint; a damaged one is refused, never reset. */
export function readCheckpoint(outDir, repository) {
  const path = join(outDir, CHECKPOINT_FILE);
  if (!existsSync(path)) return emptyCheckpoint(repository);
  let c;
  try {
    c = parseJson(decodeUtf8(readFileSync(path)));
  } catch (e) {
    fail('checkpoint-invalid', e instanceof BoundedInputError ? e.code : 'unreadable');
  }
  const problems = validateCheckpoint(c, repository);
  if (problems.length) fail('checkpoint-invalid', problems[0]);
  return c;
}

/** Keys sorted, so the file is the same bytes for the same state. */
function canonicalCheckpoint(c) {
  const attempts = {};
  for (const key of Object.keys(c.attempts).sort(compareKeys)) attempts[key] = c.attempts[key];
  return JSON.stringify({ schema: c.schema, repository: c.repository, attempts }, null, 2) + '\n';
}

const compareKeys = (a, b) => {
  const [ra, aa] = a.split('/').map(BigInt);
  const [rb, ab] = b.split('/').map(BigInt);
  return ra === rb ? Number(aa - ab) : ra < rb ? -1 : 1;
};

/** Temporary file, fsync, rename, directory fsync: a crash leaves the old checkpoint or the new one. */
export function writeCheckpoint(outDir, c) {
  mkdirSync(outDir, { recursive: true, mode: 0o700 });
  const path = join(outDir, CHECKPOINT_FILE);
  const tmp = join(outDir, `.${CHECKPOINT_FILE}.${randomBytes(6).toString('hex')}.tmp`);
  const fd = openSync(tmp, 'wx', 0o600);
  try {
    writeSync(fd, canonicalCheckpoint(c));
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
  try {
    renameSync(tmp, path);
  } catch (e) {
    rmSync(tmp, { force: true });
    throw e;
  }
  let dfd;
  try {
    dfd = openSync(outDir, 'r');
    fsyncSync(dfd);
  } catch {
    // no directory fsync on this platform
  } finally {
    if (dfd !== undefined) closeSync(dfd);
  }
}

// ---------------------------------------------------------------- runs

/**
 * Completed runs, newest first, up to `pages` pages of 100. Each is
 * { id: string, attempts: n }. Runs repeated across pages (the list shifts
 * while new runs arrive) are kept once.
 */
export async function listRuns(transport, { repository, workflow, branch, pages = LIMITS.pages }) {
  const base = workflow ? `/repos/${repository}/actions/workflows/${workflow}/runs` : `/repos/${repository}/actions/runs`;
  const query = `per_page=100&status=completed${branch ? `&branch=${branch}` : ''}`;
  const seen = new Map();
  let total = null;
  for (let page = 1; page <= pages; page++) {
    const body = await transport.getJson(`${base}?${query}&page=${page}`);
    if (!Array.isArray(body?.workflow_runs) || !Number.isSafeInteger(body?.total_count)) fail('runs-unreadable', 'run list');
    total = body.total_count;
    for (const r of body.workflow_runs) {
      if (!Number.isSafeInteger(r?.id) || r.id < 1 || !Number.isSafeInteger(r?.run_attempt) || r.run_attempt < 1) fail('runs-unreadable', 'run fields');
      if (r.status !== 'completed') continue;
      const id = String(r.id);
      seen.set(id, Math.max(seen.get(id) ?? 0, r.run_attempt));
    }
    if (body.workflow_runs.length < 100 || page * 100 >= total) return { runs: [...seen].map(([id, attempts]) => ({ id, attempts })), complete: true, total };
  }
  return { runs: [...seen].map(([id, attempts]) => ({ id, attempts })), complete: false, total };
}

// ---------------------------------------------------------------- backfill

/** Did the stored attempt come from this run? Used when the checkpoint lost track of a written attempt. */
function storedAttemptMatches(outDir, repository, runId, attempt) {
  try {
    const r = parseJson(decodeUtf8(readFileSync(join(outDir, runId, String(attempt), '_run.json'))));
    return r?.schema === COLLECTION_SCHEMA && r.repository === repository && r.run?.id === runId && r.run?.attempt === attempt;
  } catch {
    return false;
  }
}

const transientArtifact = (collection) => collection.artifacts.some((a) => a.problems.includes('download-failed'));

/**
 * Backfills one repository into outDir. Options:
 *   transport   from makeTransport (#595)
 *   repository  owner/name
 *   outDir      the store; checkpoint.json lives at its root
 *   workflow    optional workflow file name (ci.yml) to limit the walk
 *   branch      optional branch
 *   pages       run-list pages this invocation (default 10)
 *   expectFor   optional (runId, attempt) => expect map for collectRun
 *   retries     extra tries for transient failures (default 3)
 *   sleep       ms => Promise, for backoff (tests pass a recorder)
 * Returns a summary; never throws for one attempt's failure.
 */
export async function backfill(opts) {
  const { transport, repository, outDir, workflow, branch, expectFor = () => ({}), retries = LIMITS.retries, sleep = (ms) => new Promise((r) => setTimeout(r, ms)) } = opts ?? {};
  if (!transport || typeof transport.getJson !== 'function') fail('bad-request', 'transport');
  if (!REPOSITORY.test(repository ?? '')) fail('bad-request', 'repository');
  if (typeof outDir !== 'string' || !outDir) fail('bad-request', 'outDir');
  if (workflow !== undefined && !WORKFLOW_FILE.test(workflow)) fail('bad-request', 'workflow');
  if (branch !== undefined && !BRANCH.test(branch)) fail('bad-request', 'branch');
  if (!Number.isSafeInteger(retries) || retries < 0 || retries > 10) fail('bad-request', 'retries');
  const pages = opts.pages ?? LIMITS.pages;
  if (!Number.isSafeInteger(pages) || pages < 1 || pages > LIMITS.pages) fail('bad-request', 'pages');

  const checkpoint = readCheckpoint(outDir, repository);
  const summary = { collected: [], recovered: [], skipped: 0, failed: [], tooManyAttempts: [], complete: false };

  const listing = await withRetries(() => listRuns(transport, { repository, workflow, branch, pages }), retries, sleep);
  summary.complete = listing.complete;

  // Oldest first, so a stopped backfill has finished a contiguous prefix of history.
  const runs = listing.runs.sort((a, b) => (BigInt(a.id) < BigInt(b.id) ? -1 : 1));
  for (const run of runs) {
    if (run.attempts > LIMITS.attemptsPerRun) summary.tooManyAttempts.push(run.id);
    for (let attempt = 1; attempt <= Math.min(run.attempts, LIMITS.attemptsPerRun); attempt++) {
      const key = `${run.id}/${attempt}`;
      const previous = checkpoint.attempts[key];
      if (previous?.state === 'collected') {
        summary.skipped++;
        continue;
      }
      const tries = (previous?.tries ?? 0) + 1;
      const entry = await collectAttempt({ transport, repository, outDir, runId: run.id, attempt, expect: expectFor(run.id, attempt), retries, sleep });
      checkpoint.attempts[key] = entry.state === 'collected' ? { state: 'collected', tries, artifacts: entry.artifacts } : { state: 'failed', tries, code: entry.code };
      writeCheckpoint(outDir, checkpoint);
      if (entry.state === 'failed') summary.failed.push({ key, code: entry.code });
      else (entry.recovered ? summary.recovered : summary.collected).push(key);
    }
  }
  return summary;
}

async function withRetries(fn, retries, sleep) {
  for (let i = 0; ; i++) {
    try {
      return await fn();
    } catch (e) {
      if (!isTransient(e) || i >= retries) throw e;
      await sleep(backoff(i));
    }
  }
}

/** 1 s, 2 s, 4 s … capped at 30 s. Deterministic: no jitter, so tests can check it. */
export const backoff = (i) => Math.min(30_000, 1_000 * 2 ** i);

async function collectAttempt({ transport, repository, outDir, runId, attempt, expect, retries, sleep }) {
  let collection;
  for (let i = 0; ; i++) {
    try {
      collection = await collectRun(transport, { repository, runId, attempt, expect });
    } catch (e) {
      if (isTransient(e) && i < retries) {
        await sleep(backoff(i));
        continue;
      }
      if (e instanceof CollectorError || e instanceof BoundedInputError) return { state: 'failed', code: e.code };
      return { state: 'failed', code: 'collect-error' };
    }
    // A download that failed for a reason that may pass is tried again before
    // the attempt is stored with a missing receipt.
    if (transientArtifact(collection) && i < retries) {
      await sleep(backoff(i));
      continue;
    }
    break;
  }
  try {
    writeCollection(outDir, collection);
    return { state: 'collected', artifacts: collection.artifacts.length };
  } catch (e) {
    if (e?.code === 'already-collected') {
      // Written by an earlier run that stopped before its checkpoint: keep it.
      if (storedAttemptMatches(outDir, repository, runId, attempt)) return { state: 'collected', artifacts: collection.artifacts.length, recovered: true };
      return { state: 'failed', code: 'store-mismatch' };
    }
    return { state: 'failed', code: 'store-error' };
  }
}

// ---------------------------------------------------------------- CLI

const USAGE = 'Usage: backfill.mjs <owner/name> --out <dir> [--workflow <file.yml>] [--branch <name>] [--pages <n>]';

async function main(argv, env) {
  const [repository, ...rest] = argv;
  const flags = {};
  for (let i = 0; i < rest.length; i += 2) {
    if (!['--out', '--workflow', '--branch', '--pages'].includes(rest[i]) || rest[i + 1] === undefined) throw new BackfillError('bad-request', USAGE);
    flags[rest[i].slice(2)] = rest[i + 1];
  }
  if (!flags.out || (flags.pages !== undefined && !/^\d{1,2}$/.test(flags.pages))) throw new BackfillError('bad-request', USAGE);
  const transport = makeTransport({ fetch: globalThis.fetch, token: env.GITHUB_TOKEN });
  const s = await backfill({ transport, repository, outDir: flags.out, workflow: flags.workflow, branch: flags.branch, pages: flags.pages === undefined ? undefined : Number(flags.pages) });
  console.log(JSON.stringify({ collected: s.collected.length, recovered: s.recovered.length, skipped: s.skipped, failed: s.failed, tooManyAttempts: s.tooManyAttempts, complete: s.complete }));
  return s.failed.length ? 1 : 0;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  main(process.argv.slice(2), process.env).then(
    (code) => process.exit(code),
    (e) => {
      console.error(e instanceof BackfillError || e instanceof CollectorError || e instanceof BoundedInputError ? `backfill: ${e.code}` : 'backfill: failed');
      process.exit(2);
    },
  );
}
