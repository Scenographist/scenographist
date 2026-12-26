#!/usr/bin/env node
// Durable backfill and checkpoint (SCENO-INT-16, #596).
//
// Walks a repository's Actions runs and collects every attempt of every
// completed run with the trusted collector of #595. Progress lives in a
// checkpoint, so it can be stopped and run again at any time:
//   - the walk is anchored on run IDs, not page numbers: the newest run
//     reached so far and the oldest. Each invocation first reads forward from
//     the newest anchor to the front of the list, then back from the oldest
//     one into older history. New runs arriving in between only shift pages;
//     the anchors are found again by ID;
//   - a run not yet completed is kept as pending and checked again by ID,
//     so it never holds the walk back;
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
//   - a re-run attempt is its own directory, beside the earlier ones;
//   - once the walk is complete, pages left over from the budget re-read older
//     history for runs re-run since they were passed. The place reached is
//     kept in its own file, so a full pass can take several invocations.
//
// Every collected artifact has an idempotent ID (eventId in collector.mjs).

import { createHash, randomBytes } from 'node:crypto';
import { existsSync, lstatSync, readdirSync, readFileSync, mkdirSync, openSync, writeFileSync, fsyncSync, closeSync, renameSync, rmSync, rmdirSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { BoundedInputError, LIMITS as INPUT_LIMITS, decodeUtf8, parseJson, safePath } from './bounded-input.mjs';
import { ARTIFACT_NAME, CollectorError, SCHEMA as COLLECTION_SCHEMA, OUTCOMES, collectRun, eventId, writeCollection, isTransient, makeTransport, storable, validateCollectionRecord } from './collector.mjs';

export const SCHEMA = 'sceno.intelligence.backfill-checkpoint/v1';
export const CHECKPOINT_FILE = 'checkpoint.json';
export const RECHECK_SCHEMA = 'sceno.intelligence.backfill-recheck/v1';
export const RECHECK_FILE = 'recheck.json';

export const LIMITS = Object.freeze({
  pages: 10, // run-list pages of 100 taken per invocation
  idleReads: 5, // run-list pages read only to find an anchor, per invocation
  pendingRuns: 500, // runs not yet completed, checked again each invocation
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
export const emptyCheckpoint = (repository, workflow = null) => ({ schema: SCHEMA, repository, workflow, walk: { newest: null, oldest: null, done: false }, pending: [], attempts: {} });

const RUN_ID = /^[1-9]\d{0,19}$/;
const isAnchor = (a) => fieldsOf(a) === 'id,rank' && typeof a.id === 'string' && RUN_ID.test(a.id) && Number.isSafeInteger(a.rank) && a.rank >= 1;
/** Run IDs are compared as numbers; they may pass 2^53. */
const compareIds = (a, b) => (BigInt(a) < BigInt(b) ? -1 : BigInt(a) > BigInt(b) ? 1 : 0);

/** Closed check of a parsed checkpoint. Returns a list of problems; empty when valid. */
export function validateCheckpoint(c, repository) {
  if (!isObject(c)) return ['not an object'];
  const problems = [];
  if (fieldsOf(c) !== 'attempts,pending,repository,schema,walk,workflow') problems.push('fields');
  if (c.schema !== SCHEMA) problems.push('schema');
  if (c.repository !== repository) problems.push('repository');
  if (c.workflow !== null && !WORKFLOW_FILE.test(c.workflow ?? '')) problems.push('workflow');
  const w = c.walk;
  const anchors = isObject(w) && ((w.newest === null && w.oldest === null) || (isAnchor(w.newest) && isAnchor(w.oldest) && compareIds(w.oldest.id, w.newest.id) <= 0 && w.oldest.rank <= w.newest.rank));
  if (fieldsOf(w) !== 'done,newest,oldest' || typeof w.done !== 'boolean' || !anchors) problems.push('walk');
  const pending = Array.isArray(c.pending) ? c.pending : null;
  if (!pending || pending.length > LIMITS.pendingRuns || pending.some((id, i) => typeof id !== 'string' || !RUN_ID.test(id) || (i > 0 && compareIds(pending[i - 1], id) >= 0))) problems.push('pending');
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
  // The anchors belong to one listing; another workflow filter is another listing.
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
  const anchor = (a) => (a === null ? null : { id: a.id, rank: a.rank });
  const head = JSON.stringify({ schema: c.schema, repository: c.repository, workflow: c.workflow, walk: { newest: anchor(c.walk.newest), oldest: anchor(c.walk.oldest), done: c.walk.done }, pending: c.pending });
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
  writeDurably(outDir, CHECKPOINT_FILE, canonicalCheckpoint(c));
}

function writeDurably(outDir, file, text) {
  mkdirSync(outDir, { recursive: true, mode: 0o700 });
  const path = join(outDir, file);
  const tmp = join(outDir, `.${file}.${randomBytes(6).toString('hex')}.tmp`);
  try {
    const fd = openSync(tmp, 'wx', 0o600);
    try {
      writeFileSync(fd, text); // writeSync may stop short, on a full disk for one, without an error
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

// ---------------------------------------------------------------- recheck position

/**
 * The rank (1 = oldest) of the next run to recheck, or null to start again
 * from the newest. It only says where to resume reading: it marks nothing as
 * collected, so a missing, damaged or foreign file safely means "start again".
 */
export function readRecheck(outDir, repository, workflow = null) {
  try {
    const c = parseJson(decodeUtf8(readFileSync(join(outDir, RECHECK_FILE))));
    const ok = fieldsOf(c) === 'nextRank,repository,schema,workflow' && c.schema === RECHECK_SCHEMA && c.repository === repository && c.workflow === workflow;
    return ok && Number.isSafeInteger(c.nextRank) && c.nextRank >= 1 ? c.nextRank : null;
  } catch {
    return null;
  }
}

const writeRecheck = (outDir, repository, workflow, nextRank) =>
  writeDurably(outDir, RECHECK_FILE, JSON.stringify({ schema: RECHECK_SCHEMA, repository, workflow, nextRank }) + '\n');

// ---------------------------------------------------------------- runs

/**
 * Reads one page of 100 runs, newest first. No status, branch or other
 * filter is sent: GitHub returns at most 1,000 results when one is, which
 * would hide older history. Returns { total, runs: [{ id, attempts, completed }] }.
 */
export async function readRunPage(transport, { repository, workflow, page }) {
  const base = workflow ? `/repos/${repository}/actions/workflows/${workflow}/runs` : `/repos/${repository}/actions/runs`;
  const body = await transport.getJson(`${base}?per_page=100&page=${page}`);
  if (!Array.isArray(body?.workflow_runs) || !Number.isSafeInteger(body?.total_count) || body.workflow_runs.length > 100) fail('runs-unreadable', 'run list');
  const runs = body.workflow_runs.map((r) => {
    if (!Number.isSafeInteger(r?.id) || r.id < 1 || !Number.isSafeInteger(r?.run_attempt) || r.run_attempt < 1 || typeof r?.status !== 'string') fail('runs-unreadable', 'run fields');
    return { id: String(r.id), attempts: r.run_attempt, completed: r.status === 'completed' };
  });
  for (let i = 1; i < runs.length; i++) if (compareIds(runs[i - 1].id, runs[i].id) <= 0) fail('runs-unreadable', 'run order');
  return { total: body.total_count, runs };
}

/** The page that held the run of this rank (1 = oldest) when the list had `total` runs. */
const pageOf = (total, rank) => Math.max(1, Math.floor(Math.max(0, total - rank) / 100) + 1);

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

/**
 * The bytes of one regular file inside a stored attempt, at most maxBytes, or
 * null. Every directory on the way and the file itself are checked with lstat,
 * so a symbolic link is never followed out of the store.
 */
function readStored(dir, segments, maxBytes) {
  let path = dir;
  for (const segment of segments.slice(0, -1)) {
    path = join(path, segment);
    if (!lstatSync(path).isDirectory()) return null;
  }
  path = join(path, segments.at(-1));
  const stat = lstatSync(path);
  return stat.isFile() && stat.size <= maxBytes ? readFileSync(path) : null;
}

/** Every path in a directory that is not itself a directory, plus empty directories. Links are listed, not followed. */
function filesIn(dir, prefix = '') {
  const names = readdirSync(join(dir, prefix), { withFileTypes: true });
  if (!names.length && prefix) return [`${prefix}/`];
  return names.flatMap((e) => (e.isDirectory() ? filesIn(dir, prefix ? `${prefix}/${e.name}` : e.name) : [prefix ? `${prefix}/${e.name}` : e.name]));
}

/**
 * The stored attempt's run record, when it is this repository, run and
 * attempt and everything it lists is there: each artifact's record.json
 * (except a refused one, which has none) naming the same artifact, run and
 * outcome, and each file that record says was stored, with its digest.
 * A stored file must also be what today's rules would store: an older collector
 * kept text files, files of refused artifacts and names with a secret, and
 * redacted less (#605). So the records must also fit today's schema, and nothing
 * may be there that they do not list. `problem` is `store-outdated` for
 * that and `store-mismatch` for anything else, so neither is taken as collected.
 */
function storedRunRecord(outDir, repository, runId, attempt) {
  let outdated = false;
  const r = readRunRecord(outDir, repository, runId, attempt, () => (outdated = true));
  return r && !outdated ? { record: r } : { problem: r ? 'store-outdated' : 'store-mismatch' };
}

function readRunRecord(outDir, repository, runId, attempt, onOutdated) {
  try {
    const dir = join(outDir, runId, String(attempt));
    if (!lstatSync(join(outDir, runId)).isDirectory() || !lstatSync(dir).isDirectory()) return null;
    // A null from readStored throws, here and in the hash below, which is null too.
    const load = (...segments) => parseJson(decodeUtf8(readStored(dir, segments, INPUT_LIMITS.streamBytes)));
    const isThis = (r) => r?.schema === COLLECTION_SCHEMA && r.repository === repository && r.run?.id === runId && r.run?.attempt === attempt;
    const r = load('_run.json');
    if (!isThis(r) || !Array.isArray(r.artifacts)) return null;
    const listed = new Set(['_run.json']);
    // Records written before #596 have no ID; apart from that they must be valid today.
    const valid = (kind, record) => validateCollectionRecord(kind, record).length === 0;
    const withId = (a, name) => (a.id === undefined && typeof name === 'string' ? { ...a, id: eventId(repository, runId, attempt, name) } : a);
    if (!valid('run', { ...r, artifacts: r.artifacts.map((a) => withId(a, a?.name)) })) onOutdated();
    for (const a of r.artifacts) {
      if (!OUTCOMES.includes(a?.outcome)) return null;
      if (a.outcome === 'refused') continue;
      if (!ARTIFACT_NAME.test(a.name ?? '')) return null;
      // Records written before #596 have no ID, in either file.
      if (a.id !== undefined && a.id !== eventId(repository, runId, attempt, a.name)) return null;
      const rec = load(a.name, 'record.json');
      if (!isThis(rec) || rec.id !== a.id || rec.artifact?.name !== a.name || rec.outcome !== a.outcome || !Array.isArray(rec.members)) return null;
      if (!valid('artifact', withId(rec, a.name))) onOutdated();
      listed.add(`${a.name}/record.json`);
      for (const m of rec.members) {
        if (!safePath(m?.path) || typeof m.stored !== 'boolean') return null;
        if (!m.stored) continue;
        listed.add(`${a.name}/files/${m.path}`);
        const bytes = readStored(dir, [a.name, 'files', ...m.path.split('/')], INPUT_LIMITS.zipEntryBytes);
        if (createHash('sha256').update(bytes).digest('hex') !== m.storedSha256) return null;
        const now = storable(m.path, bytes);
        if (now?.text === undefined || !bytes.equals(Buffer.from(now.text, 'utf8'))) onOutdated();
      }
    }
    if (filesIn(dir).some((path) => !listed.has(path))) onOutdated();
    return r;
  } catch {
    return null;
  }
}

/**
 * Checks every attempt in a store against today's rules, also those the
 * checkpoint calls collected. Reads only. Returns { checked, problems: [{ key, code }] };
 * an entry that is not a run or an attempt is counted in `unknown`, never named.
 */
export function checkStore(outDir, repository) {
  const problems = [];
  let checked = 0;
  let unknown = 0;
  const own = new Set([CHECKPOINT_FILE, RECHECK_FILE]);
  for (const run of readdirSync(outDir).sort()) {
    const stat = lstatSync(join(outDir, run));
    if (own.has(run) && stat.isFile()) continue;
    if (!RUN_ID.test(run) || !stat.isDirectory()) { unknown++; continue; }
    for (const attempt of readdirSync(join(outDir, run)).sort()) {
      const key = `${run}/${attempt}`;
      if (!KEY.test(key)) { unknown++; continue; }
      checked++;
      const { problem } = storedRunRecord(outDir, repository, run, Number(attempt));
      if (problem) problems.push({ key, code: problem });
    }
  }
  return { checked, unknown, problems };
}

/**
 * Backfills one repository into outDir. Options:
 *   transport   from makeTransport (#595)
 *   repository  owner/name
 *   outDir      the store; checkpoint.json lives at its root
 *   workflow    optional workflow file name (ci.yml) to limit the walk; fixed per store
 *   pages       run-list pages taken this invocation (default 10), plus at
 *               most 5 read only to find where the walk stopped. Once the
 *               walk is complete, what is left rechecks older runs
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
  const walk = checkpoint.walk;
  const wasComplete = walk.done;
  const pending = new Set(checkpoint.pending);
  const summary = { collected: [], recovered: [], skipped: 0, failed: [], gaveUp: 0, tooManyAttempts: [], pending: 0, complete: walk.done, stopped: null };
  const save = () => {
    checkpoint.pending = [...pending].sort(compareIds);
    writeCheckpoint(outDir, checkpoint);
  };

  const tried = new Set(); // each attempt is tried at most once per invocation

  /** Collects these attempt keys, oldest first. Returns false when the invocation must stop. */
  async function collectKeys(keys) {
    for (const key of [...new Set(keys)].filter((k) => !tried.has(k)).sort(compareKeys)) {
      tried.add(key);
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
        return false;
      }
      let entry;
      try {
        entry = await collectAttempt({ transport, repository, outDir, runId, attempt, expect: expectFor(runId, attempt), retries, sleep });
      } catch (e) {
        if (!(e instanceof RateLimitStop)) throw e;
        summary.stopped = 'rate-limited';
        return false;
      }
      const tries = (previous?.tries ?? 0) + 1;
      checkpoint.attempts[key] = entry.state === 'collected' ? { state: 'collected', tries, artifacts: entry.artifacts } : { state: 'failed', tries, code: entry.code };
      save();
      if (entry.state === 'failed') summary.failed.push({ key, code: entry.code });
      else (entry.recovered ? summary.recovered : summary.collected).push(key);
    }
    return true;
  }

  /** Takes runs from the list: completed ones are collected, the others kept as pending. */
  async function take(runs) {
    const keys = [];
    for (const run of runs) {
      if (!run.completed) {
        if (!pending.has(run.id) && pending.size >= LIMITS.pendingRuns) {
          summary.stopped = 'pending-full';
          return false;
        }
        pending.add(run.id);
        continue;
      }
      pending.delete(run.id);
      if (run.attempts > LIMITS.attemptsPerRun && !summary.tooManyAttempts.includes(run.id)) summary.tooManyAttempts.push(run.id);
      for (let attempt = 1; attempt <= Math.min(run.attempts, LIMITS.attemptsPerRun); attempt++) keys.push(`${run.id}/${attempt}`);
    }
    return collectKeys(keys);
  }

  // Pages that took runs count against `pages`; pages read only to find an
  // anchor count against idleReads. Both bound every loop below.
  let taken = 0;
  let idle = 0;
  const canRead = () => taken < pages && idle < LIMITS.idleReads;
  const counted = (took) => (took ? taken++ : idle++);
  const readPage = (page) => withRetries(() => readRunPage(transport, { repository, workflow, page }), retries, sleep);

  try {
    // 1. Failed attempts, by key, wherever they are in the list now.
    const failed = Object.entries(checkpoint.attempts).filter(([, e]) => e.state === 'failed').map(([key]) => key);
    if (!(await collectKeys(failed))) return finish();

    // 2. Runs that were not completed last time, by ID.
    for (const id of [...pending].sort(compareIds)) {
      let run;
      try {
        const r = await withRetries(() => transport.getJson(`/repos/${repository}/actions/runs/${id}`), retries, sleep);
        if (String(r?.id) !== id || !Number.isSafeInteger(r?.run_attempt) || r.run_attempt < 1 || typeof r?.status !== 'string') fail('runs-unreadable', 'run fields');
        run = { id, attempts: r.run_attempt, completed: r.status === 'completed' };
      } catch (e) {
        if (e instanceof RateLimitStop) throw e;
        if (isTransient(e)) continue;
        // Gone or unreadable: keep a failed entry, tried by key and given up like any other.
        pending.delete(id);
        const key = `${id}/1`;
        if (!checkpoint.attempts[key]) checkpoint.attempts[key] = { state: 'failed', tries: 1, code: e instanceof CollectorError || e instanceof BackfillError ? e.code : 'run-unreadable' };
        save();
        continue;
      }
      if (run.completed && !(await take([run]))) return finish();
    }

    // 3. Forward: from the newest run reached so far to the front of the list.
    const first = await readPage(1);
    let total = first.total;
    if (walk.newest === null) {
      if (first.runs.length === 0) {
        walk.done = true;
      } else {
        if (!(await take(first.runs))) return finish();
        counted(true);
        walk.newest = { id: first.runs[0].id, rank: first.total };
        walk.oldest = { id: first.runs.at(-1).id, rank: first.total - first.runs.length + 1 };
        walk.done = first.total <= first.runs.length;
      }
      save();
    } else {
      let page = pageOf(total, walk.newest.rank);
      let body = page === 1 ? first : null;
      // The page just read below this one: its number and first run.
      let after = null;
      for (;;) {
        if (!body) {
          if (!canRead()) break;
          body = await readPage(page);
          total = body.total;
        }
        // Runs newer than the anchor are at the top of the page, down to the anchor.
        let count = body.runs.findIndex((r) => compareIds(r.id, walk.newest.id) <= 0);
        if (count !== -1 && body.runs[count].id === walk.newest.id) {
          // Found where the anchor is now. If the ranks put it elsewhere (runs
          // were deleted, or the count changed), correct both ranks by the
          // same amount, so the history read below lands on its page too.
          const error = (page - 1) * 100 + count - (body.total - walk.newest.rank);
          if (error !== 0) {
            walk.newest = { id: walk.newest.id, rank: walk.newest.rank - error };
            walk.oldest = { id: walk.oldest.id, rank: Math.min(walk.newest.rank, Math.max(1, walk.oldest.rank - error)) };
          }
        }
        if (count === -1 && body.runs.length === 100) {
          // No anchor here: the whole page is newer. It follows on from the
          // page below only if that page still begins with the run it began
          // with when it was read, and the list has not changed since this
          // page was read: runs that arrived in between pushed the runs just
          // newer than the anchor down onto it. A count alone cannot tell, as
          // arrivals and deletions of older runs can cancel out. So read the
          // page below again; if it has moved, carry on from it.
          if (after?.page !== page + 1) {
            counted(false);
            after = null;
            page++;
            body = null;
            continue;
          }
          if (!canRead()) break;
          const below = await readPage(page + 1);
          if (below.runs[0]?.id !== after.firstId || below.total !== body.total) {
            counted(false);
            after = null;
            page++;
            body = below;
            total = below.total;
            continue;
          }
        }
        if (count === -1) count = body.runs.length;
        counted(count > 0);
        if (count > 0) {
          if (!(await take(body.runs.slice(0, count)))) return finish();
          walk.newest = { id: body.runs[0].id, rank: body.total - (page - 1) * 100 };
          save();
        }
        if (page === 1) break;
        after = { page, firstId: body.runs[0]?.id ?? walk.newest.id };
        page--;
        body = null;
      }
    }

    // New attempts of runs on the newest page (a re-run of a recent run):
    // its runs are taken whole, and the attempts already collected are skipped.
    if (walk.newest && !(await take(first.runs.filter((r) => compareIds(r.id, walk.newest.id) <= 0)))) return finish();

    // 4. Back: from the oldest run reached so far into older history,
    // starting at the page that holds that run now.
    let page = walk.done ? 0 : pageOf(total, walk.oldest.rank);
    let before = null; // the page just read above this one: its number, last run and run count
    let reuse = true; // page 1 as read at the start, once; after that, read it again
    while (!walk.done && canRead()) {
      const body = page === 1 && reuse ? first : await readPage(page);
      if (page === 1) reuse = false;
      const from = body.runs.findIndex((r) => compareIds(r.id, walk.oldest.id) < 0);
      if (body.runs.length === 0 || from === -1) {
        counted(false);
        if (body.runs.length === 100) {
          // All at or above the anchor: older runs are further down.
          before = { page, lastId: body.runs.at(-1).id, total: body.total };
          page++;
        } else if (body.runs.length > 0 || page === 1 || before?.page === page - 1) {
          // The end of the list, with nothing older than the anchor.
          walk.done = true;
          save();
        } else {
          // Past the end because the list shrank: step back.
          before = null;
          page--;
        }
        continue;
      }
      if (from === 0 && page > 1 && !(before?.page === page - 1 && before.total === body.total && compareIds(before.lastId, walk.oldest.id) >= 0)) {
        // The page starts below the anchor: the runs just older than it may be
        // on the page above, if it was not read, or runs were deleted since.
        counted(false);
        before = null;
        page--;
        continue;
      }
      counted(true);
      if (!(await take(body.runs.slice(from)))) return finish();
      walk.oldest = { id: body.runs.at(-1).id, rank: body.total - ((page - 1) * 100 + body.runs.length - 1) };
      walk.done = (page - 1) * 100 + body.runs.length >= body.total;
      save();
      before = { page, lastId: body.runs.at(-1).id, total: body.total };
      page++;
    }

    // 5. Recheck: new attempts of runs behind page 1. Skipped in the
    // invocation that completes the walk, which has just read those pages.
    // Arrivals only push runs further down, so the rank never lands past a
    // run not yet rechecked. A run that deletions move past a read is seen by
    // the next pass, which starts from page 2 again.
    if (wasComplete && total > 100) {
      const rank = readRecheck(outDir, repository, workflow ?? null);
      for (let at = rank === null ? 2 : Math.max(2, pageOf(total, rank)); canRead(); at++) {
        const body = await readPage(at);
        counted(true);
        if (!(await take(body.runs))) return finish();
        save(); // a re-run still in progress is now pending
        const next = body.total - at * 100;
        const last = body.runs.length < 100 || next < 1;
        writeRecheck(outDir, repository, workflow ?? null, last ? null : next);
        if (last) break;
      }
    }
  } catch (e) {
    if (e instanceof RateLimitStop) {
      summary.stopped = 'rate-limited';
      return finish();
    }
    throw e;
  }
  return finish();

  function finish() {
    summary.pending = pending.size;
    summary.complete = walk.done;
    return summary;
  }
}

async function collectAttempt({ transport, repository, outDir, runId, attempt, expect, retries, sleep }) {
  // Already on disk: written by an earlier invocation that stopped before its
  // checkpoint. Check it and keep it; nothing is downloaded again.
  const dir = join(outDir, runId, String(attempt));
  if (existsSync(dir)) {
    const stored = storedRunRecord(outDir, repository, runId, attempt);
    if (stored.record) return { state: 'collected', artifacts: stored.record.artifacts.length, recovered: true };
    // An empty directory is a claim left by a crash inside writeCollection,
    // before its rename. Remove it and collect again: rmdir refuses anything
    // that is not empty, so nothing written is lost.
    try {
      rmdirSync(dir);
    } catch {
      return { state: 'failed', code: stored.problem };
    }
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
    // Out of tries while storage is still rate-limiting: stop the invocation,
    // as for the API, without marking the attempt failed.
    if (i >= retries && pending.some((a) => a.downloadRateLimited)) throw new RateLimitStop();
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
      return stored.record ? { state: 'collected', artifacts: stored.record.artifacts.length, recovered: true } : { state: 'failed', code: stored.problem };
    }
    return { state: 'failed', code: e?.code === 'invalid-record' ? 'invalid-record' : 'store-error' };
  }
}

// ---------------------------------------------------------------- CLI

const USAGE = 'Usage: backfill.mjs <owner/name> --out <dir> [--workflow <file.yml>] [--pages <n>] | --check <dir>';

async function main(argv, env) {
  const [repository, ...rest] = argv;
  if (rest[0] === '--check') {
    if (rest.length !== 2 || !REPOSITORY.test(repository)) throw new BackfillError('bad-request', USAGE);
    const result = checkStore(rest[1], repository);
    console.log(JSON.stringify(result));
    return result.problems.length || result.unknown || !result.checked ? 1 : 0;
  }
  const flags = {};
  for (let i = 0; i < rest.length; i += 2) {
    if (!['--out', '--workflow', '--pages'].includes(rest[i]) || rest[i + 1] === undefined) throw new BackfillError('bad-request', USAGE);
    flags[rest[i].slice(2)] = rest[i + 1];
  }
  if (!flags.out || (flags.pages !== undefined && !/^\d{1,2}$/.test(flags.pages))) throw new BackfillError('bad-request', USAGE);
  const transport = makeTransport({ fetch: globalThis.fetch, token: env.GITHUB_TOKEN });
  const s = await backfill({ transport, repository, outDir: flags.out, workflow: flags.workflow, pages: flags.pages === undefined ? undefined : Number(flags.pages) });
  console.log(JSON.stringify({ collected: s.collected.length, recovered: s.recovered.length, skipped: s.skipped, failed: s.failed, gaveUp: s.gaveUp, tooManyAttempts: s.tooManyAttempts, pending: s.pending, complete: s.complete, stopped: s.stopped }));
  return s.failed.length || s.gaveUp || s.tooManyAttempts.length || s.stopped ? 1 : 0;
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
