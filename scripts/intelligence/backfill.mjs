#!/usr/bin/env node
// Durable backfill and checkpoint (SCENO-INT-16, #596).
//
// Walks a repository's Actions runs and collects every attempt of every
// completed run with the trusted collector of #595. Progress lives in a
// checkpoint, so it can be stopped and run again at any time:
//   - a cursor walks the whole history, page by page, across invocations;
//     the newest page is also read on every invocation, for new runs;
//   - an attempt is marked done only after its directory is fully written
//     (writeCollection writes an attempt whole or not at all);
//   - an attempt already on disk (a crash between the write and the
//     checkpoint) is checked and marked done without downloading it again;
//   - transient failures (network, 5xx, rate limits) are retried with
//     bounded backoff, honouring the server's retry-after; an attempt with a
//     download that may still succeed is not stored, so a later invocation
//     tries it again; a rate limit longer than a minute stops the invocation;
//   - expired or permanently gone artifacts are stored as missing receipts
//     and are never a pass;
//   - a re-run attempt is its own directory, beside the earlier ones.
//
// Every collected artifact has an idempotent ID (eventId in collector.mjs).

import { randomBytes } from 'node:crypto';
import { existsSync, readFileSync, mkdirSync, openSync, writeSync, fsyncSync, closeSync, renameSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { BoundedInputError, decodeUtf8, parseJson } from './bounded-input.mjs';
import { CollectorError, SCHEMA as COLLECTION_SCHEMA, collectRun, writeCollection, isTransient, makeTransport } from './collector.mjs';

export const SCHEMA = 'sceno.intelligence.backfill-checkpoint/v1';
export const CHECKPOINT_FILE = 'checkpoint.json';

export const LIMITS = Object.freeze({
  pages: 10, // history pages of 100 per invocation
  attemptsPerRun: 20,
  checkpointEntries: 100_000,
  retries: 3, // extra tries for a transient failure
  failedTries: 5, // a failed attempt is tried by this many invocations, then left for the owner
  maxWaitMs: 60_000, // a longer rate-limit wait stops the invocation instead
});

/** Checkpoint entry states. Only "collected" is final; "failed" is tried again on the next run. */
export const STATES = Object.freeze(['collected', 'failed']);

const REPOSITORY = /^[A-Za-z0-9-]{1,39}\/[A-Za-z0-9._-]{1,100}$/;
const WORKFLOW_FILE = /^[A-Za-z0-9_.-]{1,100}\.ya?ml$/;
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

const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const fieldsOf = (v) => (isObject(v) ? Object.keys(v).sort().join(',') : '');

// ---------------------------------------------------------------- checkpoint

/** A new checkpoint. `workflow` is the workflow file the walk is limited to, or null for all runs. */
export const emptyCheckpoint = (repository, workflow = null) => ({ schema: SCHEMA, repository, workflow, cursor: { next: 1, done: false }, attempts: {} });

/** Closed check of a parsed checkpoint. Returns a list of problems; empty when valid. */
export function validateCheckpoint(c, repository) {
  if (!isObject(c)) return ['not an object'];
  const problems = [];
  if (fieldsOf(c) !== 'attempts,cursor,repository,schema,workflow') problems.push('fields');
  if (c.schema !== SCHEMA) problems.push('schema');
  if (c.repository !== repository) problems.push('repository');
  if (c.workflow !== null && !WORKFLOW_FILE.test(c.workflow ?? '')) problems.push('workflow');
  if (fieldsOf(c.cursor) !== 'done,next' || !Number.isSafeInteger(c.cursor.next) || c.cursor.next < 1 || typeof c.cursor.done !== 'boolean') problems.push('cursor');
  if (!isObject(c.attempts)) return [...problems, 'attempts'];
  const entries = Object.entries(c.attempts);
  if (entries.length > LIMITS.checkpointEntries) problems.push('too many entries');
  for (const [key, e] of entries) {
    const ok =
      KEY.test(key) &&
      isObject(e) &&
      Number.isSafeInteger(e.tries) &&
      e.tries >= 1 &&
      (e.state === 'collected'
        ? fieldsOf(e) === 'artifacts,state,tries' && Number.isSafeInteger(e.artifacts) && e.artifacts >= 0
        : e.state === 'failed' && fieldsOf(e) === 'code,state,tries' && CODE.test(e.code ?? ''));
    if (!ok) problems.push(`entry ${key.slice(0, 30)}`);
  }
  return problems;
}

/**
 * In the file, attempts are a list of `{key, ...entry}` sorted by key, not an
 * object: the shared JSON parser allows at most 1,000 keys in an object, and
 * the list holds up to checkpointEntries items. In memory they are a map by key.
 */
function attemptsFromFile(list) {
  if (!Array.isArray(list)) return null;
  const attempts = {};
  for (const item of list) {
    if (!isObject(item) || typeof item.key !== 'string' || !KEY.test(item.key) || Object.hasOwn(attempts, item.key)) return null;
    const { key, ...entry } = item;
    attempts[key] = entry;
  }
  return attempts;
}

/** Reads the checkpoint from outDir, strictly. A missing file is an empty checkpoint; a damaged one is refused, never reset. */
export function readCheckpoint(outDir, repository, workflow = null) {
  const path = join(outDir, CHECKPOINT_FILE);
  if (!existsSync(path)) return emptyCheckpoint(repository, workflow);
  let c;
  try {
    c = parseJson(decodeUtf8(readFileSync(path)));
  } catch (e) {
    fail('checkpoint-invalid', e instanceof BoundedInputError ? e.code : 'unreadable');
  }
  if (isObject(c)) {
    const attempts = attemptsFromFile(c.attempts);
    if (!attempts) fail('checkpoint-invalid', 'attempts');
    c = { ...c, attempts };
  }
  const problems = validateCheckpoint(c, repository);
  if (problems.length) fail('checkpoint-invalid', problems[0]);
  // The cursor counts pages of one listing; another workflow filter is another listing.
  if (c.workflow !== workflow) fail('checkpoint-scope', 'the store was walked with another workflow filter');
  return c;
}

const compareKeys = (a, b) => {
  const [ra, aa] = a.split('/').map(BigInt);
  const [rb, ab] = b.split('/').map(BigInt);
  return ra === rb ? Number(aa - ab) : ra < rb ? -1 : 1;
};

/** Keys sorted, one entry per line, so the file is the same bytes for the same state. */
function canonicalCheckpoint(c) {
  const head = JSON.stringify({ schema: c.schema, repository: c.repository, workflow: c.workflow, cursor: { next: c.cursor.next, done: c.cursor.done } });
  const lines = Object.keys(c.attempts)
    .sort(compareKeys)
    .map((key) => '    ' + JSON.stringify({ key, ...c.attempts[key] }));
  return `${head.slice(0, -1)},\n  "attempts": [${lines.length ? `\n${lines.join(',\n')}\n  ` : ''}]\n}\n`;
}

/**
 * Temporary file, fsync, rename, directory fsync: a crash leaves the old
 * checkpoint or the new one. A checkpoint that would not read back (invalid,
 * or over the entry limit) is refused before anything is written.
 */
export function writeCheckpoint(outDir, c) {
  const problems = validateCheckpoint(c, c?.repository);
  if (problems.length) fail(problems.includes('too many entries') ? 'checkpoint-full' : 'checkpoint-invalid', problems[0]);
  mkdirSync(outDir, { recursive: true, mode: 0o700 });
  const path = join(outDir, CHECKPOINT_FILE);
  const tmp = join(outDir, `.${CHECKPOINT_FILE}.${randomBytes(6).toString('hex')}.tmp`);
  try {
    const fd = openSync(tmp, 'wx', 0o600);
    try {
      writeSync(fd, canonicalCheckpoint(c));
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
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
 * Reads `count` pages of 100 runs from page `from`, newest first. No status,
 * branch or other filter is sent: GitHub returns at most 1,000 results when
 * one is, which would hide older history. Returns
 *   runs     [{ id, attempts }] for completed runs, each once, highest attempt
 *   settled  the first page holding a run not yet completed, or else the page
 *            after the last one read: the cursor may move up to it, never
 *            past an unfinished run
 *   last     the last page read
 *   end      true when the last page of the listing was read
 */
export async function listRuns(transport, { repository, workflow, from = 1, count = 1 }) {
  const base = workflow ? `/repos/${repository}/actions/workflows/${workflow}/runs` : `/repos/${repository}/actions/runs`;
  const seen = new Map();
  let unfinished = null;
  const done = (page, end) => ({ runs: [...seen].map(([id, attempts]) => ({ id, attempts })), settled: unfinished ?? page + 1, last: page, end });
  for (let page = from; page < from + count; page++) {
    const body = await transport.getJson(`${base}?per_page=100&page=${page}`);
    if (!Array.isArray(body?.workflow_runs) || !Number.isSafeInteger(body?.total_count)) fail('runs-unreadable', 'run list');
    for (const r of body.workflow_runs) {
      if (!Number.isSafeInteger(r?.id) || r.id < 1 || !Number.isSafeInteger(r?.run_attempt) || r.run_attempt < 1 || typeof r?.status !== 'string') fail('runs-unreadable', 'run fields');
      if (r.status !== 'completed') {
        unfinished ??= page;
        continue;
      }
      const id = String(r.id);
      seen.set(id, Math.max(seen.get(id) ?? 0, r.run_attempt));
    }
    if (body.workflow_runs.length < 100 || page * 100 >= body.total_count) return done(page, true);
  }
  return done(from + count - 1, false);
}

// ---------------------------------------------------------------- retries

/** 1 s, 2 s, 4 s … capped at 30 s. Deterministic: no jitter, so tests can check it. */
export const backoff = (i) => Math.min(30_000, 1_000 * 2 ** i);

/** Stops the whole invocation: retrying anything else now would meet the same limit. */
class RateLimitStop extends Error {}

/** How long to wait before try i+1: the server's retry-after when it gave one, else backoff. */
function waitFor(retryAfterMs, i) {
  const ms = retryAfterMs === undefined ? backoff(i) : retryAfterMs;
  if (ms > LIMITS.maxWaitMs) throw new RateLimitStop();
  return ms;
}

async function withRetries(fn, retries, sleep) {
  for (let i = 0; ; i++) {
    try {
      return await fn();
    } catch (e) {
      if (!isTransient(e)) throw e;
      if (i >= retries) throw e.rateLimited ? new RateLimitStop() : e;
      await sleep(waitFor(e.retryAfterMs, i));
    }
  }
}

// ---------------------------------------------------------------- backfill

/** The stored attempt's run record, when it is this repository, run and attempt; null otherwise. */
function storedRunRecord(outDir, repository, runId, attempt) {
  try {
    const r = parseJson(decodeUtf8(readFileSync(join(outDir, runId, String(attempt), '_run.json'))));
    const ok = r?.schema === COLLECTION_SCHEMA && r.repository === repository && r.run?.id === runId && r.run?.attempt === attempt && Array.isArray(r.artifacts);
    return ok ? r : null;
  } catch {
    return null;
  }
}

/**
 * Backfills one repository into outDir. Options:
 *   transport   from makeTransport (#595)
 *   repository  owner/name
 *   outDir      the store; checkpoint.json lives at its root
 *   workflow    optional workflow file name (ci.yml) to limit the walk; fixed per store
 *   pages       history pages this invocation (default 10)
 *   expectFor   optional (runId, attempt) => expect map for collectRun
 *   retries     extra tries for transient failures (default 3)
 *   sleep       ms => Promise, for backoff (tests pass a recorder)
 * Returns a summary; never throws for one attempt's failure.
 */
export async function backfill(opts) {
  const { transport, repository, outDir, workflow, expectFor = () => ({}), retries = LIMITS.retries, sleep = (ms) => new Promise((r) => setTimeout(r, ms)) } = opts ?? {};
  if (!transport || typeof transport.getJson !== 'function') fail('bad-request', 'transport');
  if (!REPOSITORY.test(repository ?? '')) fail('bad-request', 'repository');
  if (typeof outDir !== 'string' || !outDir) fail('bad-request', 'outDir');
  if (workflow !== undefined && !WORKFLOW_FILE.test(workflow)) fail('bad-request', 'workflow');
  if (!Number.isSafeInteger(retries) || retries < 0 || retries > 10) fail('bad-request', 'retries');
  const pages = opts.pages ?? LIMITS.pages;
  if (!Number.isSafeInteger(pages) || pages < 1 || pages > LIMITS.pages) fail('bad-request', 'pages');

  const checkpoint = readCheckpoint(outDir, repository, workflow ?? null);
  const summary = { collected: [], recovered: [], skipped: 0, failed: [], gaveUp: 0, tooManyAttempts: [], complete: checkpoint.cursor.done, stopped: null };
  const list = (from, count) => withRetries(() => listRuns(transport, { repository, workflow, from, count }), retries, sleep);

  let head;
  let history = null;
  try {
    // The newest page, every time: new runs and new attempts of recent runs.
    head = await list(1, 1);
    // Then the history, from where the last invocation stopped.
    if (!checkpoint.cursor.done) history = await list(checkpoint.cursor.next, pages);
  } catch (e) {
    if (e instanceof RateLimitStop) return { ...summary, stopped: 'rate-limited' };
    throw e;
  }

  const counts = new Map();
  for (const r of [...head.runs, ...(history?.runs ?? [])]) counts.set(r.id, Math.max(counts.get(r.id) ?? 0, r.attempts));
  const work = new Set();
  for (const [runId, count] of counts) {
    if (count > LIMITS.attemptsPerRun) summary.tooManyAttempts.push(runId);
    for (let attempt = 1; attempt <= Math.min(count, LIMITS.attemptsPerRun); attempt++) work.add(`${runId}/${attempt}`);
  }
  // Failed attempts are tried again by key, whether or not their run is in
  // the pages read: the cursor may have passed them.
  for (const [key, e] of Object.entries(checkpoint.attempts)) if (e.state === 'failed') work.add(key);
  // Oldest first, so a stopped backfill has finished a contiguous stretch of history.
  const keys = [...work].sort(compareKeys);

  for (const key of keys) {
    const [runId, n] = key.split('/');
    const attempt = Number(n);
    const previous = checkpoint.attempts[key];
    if (previous?.state === 'collected') {
      summary.skipped++;
      continue;
    }
    if (previous && previous.tries >= LIMITS.failedTries) {
      summary.gaveUp++;
      continue;
    }
    if (!previous && Object.keys(checkpoint.attempts).length >= LIMITS.checkpointEntries) {
      summary.stopped = 'checkpoint-full';
      break;
    }
    let entry;
    try {
      entry = await collectAttempt({ transport, repository, outDir, runId, attempt, expect: expectFor(runId, attempt), retries, sleep });
    } catch (e) {
      if (!(e instanceof RateLimitStop)) throw e;
      summary.stopped = 'rate-limited';
      break;
    }
    const tries = (previous?.tries ?? 0) + 1;
    checkpoint.attempts[key] = entry.state === 'collected' ? { state: 'collected', tries, artifacts: entry.artifacts } : { state: 'failed', tries, code: entry.code };
    writeCheckpoint(outDir, checkpoint);
    if (entry.state === 'failed') summary.failed.push({ key, code: entry.code });
    else (entry.recovered ? summary.recovered : summary.collected).push(key);
  }

  // The cursor moves only after a full pass over what was read, and never
  // past a run still in progress. Failed attempts do not hold it back: they
  // stay in the checkpoint as "failed" and are tried again by key.
  if (history && !summary.stopped) {
    checkpoint.cursor = { next: history.settled, done: history.end && history.settled > history.last };
    writeCheckpoint(outDir, checkpoint);
  }
  summary.complete = checkpoint.cursor.done;
  return summary;
}

async function collectAttempt({ transport, repository, outDir, runId, attempt, expect, retries, sleep }) {
  // Already on disk: written by an earlier invocation that stopped before its
  // checkpoint. Check it and keep it; nothing is downloaded again.
  if (existsSync(join(outDir, runId, String(attempt)))) {
    const stored = storedRunRecord(outDir, repository, runId, attempt);
    return stored ? { state: 'collected', artifacts: stored.artifacts.length, recovered: true } : { state: 'failed', code: 'store-mismatch' };
  }
  let collection;
  for (let i = 0; ; i++) {
    try {
      collection = await collectRun(transport, { repository, runId, attempt, expect });
    } catch (e) {
      if (isTransient(e) && i < retries) {
        await sleep(waitFor(e.retryAfterMs, i));
        continue;
      }
      if (isTransient(e) && e.rateLimited) throw new RateLimitStop();
      if (e instanceof CollectorError || e instanceof BoundedInputError) return { state: 'failed', code: e.code };
      return { state: 'failed', code: 'collect-error' };
    }
    // A download that may still succeed: try the attempt again, and if it
    // keeps failing, do not store it, so a later invocation tries again.
    const pending = collection.artifacts.filter((a) => a.downloadTransient);
    if (!pending.length) break;
    if (i >= retries) return { state: 'failed', code: 'download-transient' };
    const asked = pending.map((a) => a.retryAfterMs).filter((ms) => ms !== undefined);
    await sleep(waitFor(asked.length ? Math.max(...asked) : undefined, i));
  }
  try {
    writeCollection(outDir, collection);
    return { state: 'collected', artifacts: collection.artifacts.length };
  } catch (e) {
    if (e?.code === 'already-collected') {
      // Another process wrote it meanwhile.
      const stored = storedRunRecord(outDir, repository, runId, attempt);
      return stored ? { state: 'collected', artifacts: stored.artifacts.length, recovered: true } : { state: 'failed', code: 'store-mismatch' };
    }
    return { state: 'failed', code: 'store-error' };
  }
}

// ---------------------------------------------------------------- CLI

const USAGE = 'Usage: backfill.mjs <owner/name> --out <dir> [--workflow <file.yml>] [--pages <n>]';

async function main(argv, env) {
  const [repository, ...rest] = argv;
  const flags = {};
  for (let i = 0; i < rest.length; i += 2) {
    if (!['--out', '--workflow', '--pages'].includes(rest[i]) || rest[i + 1] === undefined) throw new BackfillError('bad-request', USAGE);
    flags[rest[i].slice(2)] = rest[i + 1];
  }
  if (!flags.out || (flags.pages !== undefined && !/^\d{1,2}$/.test(flags.pages))) throw new BackfillError('bad-request', USAGE);
  const transport = makeTransport({ fetch: globalThis.fetch, token: env.GITHUB_TOKEN });
  const s = await backfill({ transport, repository, outDir: flags.out, workflow: flags.workflow, pages: flags.pages === undefined ? undefined : Number(flags.pages) });
  console.log(JSON.stringify({ collected: s.collected.length, recovered: s.recovered.length, skipped: s.skipped, failed: s.failed, gaveUp: s.gaveUp, tooManyAttempts: s.tooManyAttempts, complete: s.complete, stopped: s.stopped }));
  return s.failed.length || s.stopped ? 1 : 0;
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
