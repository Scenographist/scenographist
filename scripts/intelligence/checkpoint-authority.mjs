#!/usr/bin/env node
// Holds the supervisor's checkpoints under another account (SCENO-INT-31, #611).
//
// A store and its checkpoint that are restored together look current. This program keeps the marks where the
// supervisor's account cannot write, and only ever adds to them. It answers one request and ends: no service, no
// network, no key. Install a copy that the supervisor's account cannot change; it uses nothing but Node itself.
//
//   checkpoint-authority.mjs request <dir>   one JSON request on stdin, one JSON answer on stdout
//   checkpoint-authority.mjs heads <dir>     the newest entry of every name, for the owner to keep elsewhere
//   checkpoint-authority.mjs check <dir>     compare such a list on stdin with what is held now; exit 1 if it is older
//
// Contract: docs/intelligence/checkpoint-authority.md.
import { createHash } from 'node:crypto';
import { closeSync, constants, fsyncSync, linkSync, lstatSync, mkdirSync, openSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const KEEP = 1_000;
const MAX_MARK = 4_096;
const MAX_REQUEST = 64 * 1024;
const NAME = /^[a-z][a-z0-9-]{0,31}$/;
const HEX64 = /^[0-9a-f]{64}$/;
const ENTRY = /^\d{15}\.json$/;

class Refused extends Error {}
const requireThat = (ok, code) => { if (!ok) throw new Refused(code); };
const isObject = (value) => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
const fileOf = (seq) => `${String(seq).padStart(15, '0')}.json`;
const headOf = ({ name, seq, previous, mark }) => createHash('sha256').update(JSON.stringify([name, seq, previous, mark])).digest('hex');

/** A real directory that belongs to this account and that nobody else can open. */
function privateDirectory(path) {
  const stat = lstatSync(path, { throwIfNoEntry: false });
  requireThat(stat?.isDirectory() && stat.uid === process.getuid() && (stat.mode & 0o077) === 0, 'authority-directory');
}
function flush(path) {
  const fd = openSync(path, 'r');
  try { fsyncSync(fd); } finally { closeSync(fd); }
}

const sequences = (dir) => (lstatSync(dir, { throwIfNoEntry: false }) ? readdirSync(dir).filter((file) => ENTRY.test(file)).map((file) => Number(file.slice(0, 15))).sort((a, b) => a - b) : []);

function entry(dir, name, seq) {
  let fd;
  try {
    fd = openSync(join(dir, fileOf(seq)), constants.O_RDONLY | constants.O_NOFOLLOW);
    const e = JSON.parse(readFileSync(fd, 'utf8'));
    requireThat(e.name === name && e.seq === seq && typeof e.mark === 'string' && e.head === headOf(e), 'authority-damaged');
    return e;
  } catch (error) {
    throw error instanceof Refused ? error : new Refused('authority-damaged');
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

/** The newest entry, joined to the one before it. */
function newest(dir, name, held = sequences(dir)) {
  if (!held.length) return { seq: 0, head: null, mark: null };
  const last = entry(dir, name, held.at(-1));
  if (held.length > 1) requireThat(held.at(-2) === last.seq - 1 && entry(dir, name, last.seq - 1).head === last.previous, 'authority-damaged');
  else requireThat(last.seq === 1 && last.previous === null, 'authority-damaged');
  return last;
}

/** `seen` was true once. If this directory does not hold it any more, this directory was put back. */
function requireSeen(dir, name, seen, now) {
  requireThat(isObject(seen) && Number.isSafeInteger(seen.seq) && seen.seq >= 0 && (seen.seq === 0 ? seen.head === null : HEX64.test(seen.head)), 'authority-request');
  if (seen.seq === 0) return;
  requireThat(seen.seq <= now.seq, 'authority-restored');
  const held = sequences(dir);
  requireThat(seen.seq >= held[0], 'seen-too-old');
  requireThat(entry(dir, name, seen.seq).head === seen.head, 'authority-restored');
}

function append(dir, name, last, mark) {
  const next = { name, seq: last.seq + 1, previous: last.head, mark };
  next.head = headOf(next);
  const staged = join(dir, `.next-${process.pid}`);
  rmSync(staged, { force: true }); // left by an earlier process with this number
  const fd = openSync(staged, 'wx', 0o600);
  try {
    writeFileSync(fd, JSON.stringify(next));
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
  try {
    linkSync(staged, join(dir, fileOf(next.seq))); // fails if the number is taken, so two writers cannot both win
  } catch (error) {
    if (error.code === 'EEXIST') throw new Refused('stale-checkpoint');
    throw error;
  } finally {
    rmSync(staged, { force: true });
  }
  flush(dir);
  for (const old of sequences(dir).slice(0, -KEEP)) rmSync(join(dir, fileOf(old)), { force: true });
  return next;
}

function answer(root, request) {
  requireThat(isObject(request) && NAME.test(request.name ?? '') && ['read', 'write'].includes(request.op), 'authority-request');
  const { name, op, seen, mark } = request;
  const dir = join(root, name);
  let now = newest(dir, name);
  requireSeen(dir, name, seen, now);
  if (op === 'write') {
    requireThat(typeof mark === 'string' && mark.length > 0 && Buffer.byteLength(mark) <= MAX_MARK, 'authority-request');
    requireThat(seen.seq === now.seq, 'stale-checkpoint');
    if (now.seq === 0) {
      mkdirSync(dir, { recursive: true, mode: 0o700 });
      flush(root);
    }
    now = append(dir, name, now, mark);
  }
  return { ok: true, uid: process.getuid(), seq: now.seq, head: now.head, mark: now.mark };
}

function heads(root) {
  return Object.fromEntries(readdirSync(root).filter((name) => NAME.test(name)).sort().map((name) => {
    const { seq, head } = newest(join(root, name), name);
    return [name, { seq, head }];
  }));
}

function main([command, root]) {
  const input = () => {
    const bytes = readFileSync(0);
    requireThat(bytes.length <= MAX_REQUEST, 'authority-request');
    try { return JSON.parse(bytes.toString('utf8')); } catch { throw new Refused('authority-request'); }
  };
  process.umask(0o077);
  privateDirectory(root ?? '');
  if (command === 'request') return answer(root, input());
  if (command === 'heads') return heads(root);
  requireThat(command === 'check', 'authority-request');
  const kept = input();
  requireThat(isObject(kept) && Object.keys(kept).length > 0 && Object.keys(kept).every((name) => NAME.test(name)), 'authority-request');
  for (const [name, seen] of Object.entries(kept)) requireSeen(join(root, name), name, seen, newest(join(root, name), name));
  return { ok: true };
}

let result;
try {
  result = main(process.argv.slice(2));
} catch (error) {
  result = { ok: false, code: error instanceof Refused ? error.message : 'authority-failed' };
  process.exitCode = 1;
}
process.stdout.write(`${JSON.stringify(result)}\n`);
