// Team state that survives a supervisor restart (SCENO-INT-31, #611).
//
// TeamCoordinator keeps claims, lease fences and used approvals in memory, so a
// restarted supervisor that registered the same run again would grant a
// single-use approval a second time. TeamStore runs every operation as
// lock, load, decide, save: nothing is returned until it is on disk, and
// several local supervisors can share one directory.
//
// Local files only. Contract: docs/intelligence/team.md, "Durable state".
import { randomUUID } from 'node:crypto';
import { closeSync, constants, fstatSync, fsyncSync, mkdirSync, openSync, readFileSync, realpathSync, renameSync, rmdirSync, rmSync, writeFileSync } from 'node:fs';
import { isAbsolute, join, relative, sep } from 'node:path';
import { decodeUtf8, parseJson } from './bounded-input.mjs';
import { FileCheckpoint } from './generation-sync.mjs';
import { canonicalJson } from './schemas.mjs';
import { digest } from './specialists.mjs';
import { BUDGET, mayStart } from './team-gate.mjs';
import { TeamCoordinator } from './team.mjs';

export const STATE_SCHEMA = 'sceno.intelligence.team-state/v1';
export const CHECKPOINT_SCHEMA = 'sceno.intelligence.team-checkpoint/v1';
/** How long to wait for another supervisor, which holds the lock for one step only. */
const LOCK_WAIT_MS = 2_000;
const MAX_BYTES = 8 * 1024 * 1024;
const HEX64 = /^[0-9a-f]{64}$/;
const part = (limits) => Object.fromEntries(BUDGET.map((name) => [name, limits[name]]));

export class TeamStoreError extends Error {
  constructor(code) {
    super(code);
    this.code = code;
  }
}
const requireThat = (ok, code) => { if (!ok) throw new TeamStoreError(code); };

export class TeamStore {
  #root;
  #file;
  #trusted;
  #checkpoint;

  /**
   * `root` is a private directory of the supervisor. `trusted` is { roster, reviewOf, isApproved }, as for TeamCoordinator.
   * `checkpoint`, a FileCheckpoint outside `root`, names the state the file must hold. Without it an older team.json put
   * back is read as current, and an approval used since then can be used again.
   */
  constructor(root, { checkpoint = null, ...trusted }) {
    this.#root = realpathSync(root);
    this.#file = join(this.#root, 'team.json');
    this.#trusted = trusted;
    this.#checkpoint = checkpoint;
    if (checkpoint instanceof FileCheckpoint) {
      const from = relative(this.#root, checkpoint.path);
      requireThat(from === '..' || from.startsWith(`..${sep}`) || isAbsolute(from), 'checkpoint-inside-store');
    }
  }

  #mark(current, pending) { this.#checkpoint?.write({ schema: CHECKPOINT_SCHEMA, current, pending }); }

  /** What the checkpoint expects, or null when nothing was ever saved. */
  #expected() {
    const mark = this.#checkpoint.read();
    if (mark === null) return null;
    const known = (value) => value === null || (typeof value === 'string' && HEX64.test(value));
    requireThat(mark.schema === CHECKPOINT_SCHEMA && Object.keys(mark).length === 3 && known(mark.current) && known(mark.pending), 'invalid-checkpoint');
    return mark;
  }

  /** Once per directory. Afterwards a missing file is an error: starting empty would forget used approvals. */
  create() {
    this.#locked(() => {
      requireThat(this.#read(true) === null, 'state-exists');
      // A mark that names a saved state means the file was lost, not that this directory is new.
      requireThat(!this.#checkpoint || (this.#expected()?.current ?? null) === null, 'state-exists');
      this.#save(new TeamCoordinator(this.#trusted).snapshot(), null);
    });
  }

  #locked(work) {
    const lock = join(this.#root, 'team.lock');
    for (const until = performance.now() + LOCK_WAIT_MS; ;) {
      try {
        mkdirSync(lock, { mode: 0o700 });
        break;
      } catch (error) {
        if (error.code !== 'EEXIST') throw error;
        requireThat(performance.now() < until, 'store-busy');
      }
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20);
    }
    try {
      return work();
    } finally {
      rmdirSync(lock);
    }
  }

  #read(missingAllowed = false) {
    let fd;
    try {
      fd = openSync(this.#file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    } catch (error) {
      if (error.code !== 'ENOENT') throw new TeamStoreError('invalid-state');
      requireThat(missingAllowed, 'no-state');
      return null;
    }
    try {
      const stat = fstatSync(fd);
      requireThat(stat.isFile() && stat.size <= MAX_BYTES, 'invalid-state');
      let doc;
      try {
        doc = parseJson(decodeUtf8(readFileSync(fd)));
      } catch {
        throw new TeamStoreError('invalid-state');
      }
      // The digest finds a damaged file. It does not stop someone who can write here.
      requireThat(doc?.schema === STATE_SCHEMA && doc.digest === digest(doc.state), 'invalid-state');
      return doc.state;
    } finally {
      closeSync(fd);
    }
  }

  /** The saved state, only if it is the one the checkpoint names. The lock is held. */
  #load() {
    const state = this.#read();
    if (!this.#checkpoint) return state;
    const mark = this.#expected();
    requireThat(mark, 'no-checkpoint');
    const held = digest(state);
    // `pending` is set only when a save was interrupted: the file is whole and holds one side or the other.
    requireThat(held === mark.current || (mark.pending !== null && held === mark.pending), 'store-restored');
    if (mark.pending !== null) this.#mark(held, null);
    return state;
  }

  #save(state, before) {
    const bytes = Buffer.from(canonicalJson({ schema: STATE_SCHEMA, digest: digest(state), state }));
    requireThat(bytes.length <= MAX_BYTES, 'state-full');
    // The reader is stricter than the writer. What it would refuse must not replace a good file: nothing could be done after that.
    try { parseJson(decodeUtf8(bytes)); } catch { throw new TeamStoreError('state-unreadable'); }
    this.#mark(before, digest(state));
    const next = join(this.#root, 'team.json.next');
    rmSync(next, { force: true }); // left by a crash; the lock is held, so nobody is writing it
    const fd = openSync(next, 'wx', 0o600);
    try {
      writeFileSync(fd, bytes);
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    renameSync(next, this.#file);
    const dir = openSync(this.#root, 'r');
    try {
      fsyncSync(dir);
    } finally {
      closeSync(dir);
    }
    this.#mark(digest(state), null);
  }

  #run(operation) {
    return this.#locked(() => {
      const saved = this.#load();
      const team = new TeamCoordinator({ ...this.#trusted, saved });
      const result = operation(team);
      const state = team.snapshot();
      const runs = state.active.map(([, { scope }]) => scope.runId);
      const sessions = (saved.sessions ?? []).filter(([runId]) => runs.includes(runId)); // a retired run needs no budget
      if (sessions.length) state.sessions = sessions;
      if (digest(state) !== digest(saved)) this.#save(state, digest(saved));
      return result;
    });
  }

  /** Work on the sessions of one run, under the lock and saved before anything is returned. */
  #book(key, work) {
    return this.#locked(() => {
      const saved = this.#load();
      const runId = saved.active.find(([name]) => name === key)?.[1].scope.runId;
      if (!runId) return { ok: false, problems: [{ code: 'unknown-run', detail: String(key) }] };
      const state = structuredClone(saved);
      state.sessions ??= [];
      if (!state.sessions.some(([id]) => id === runId)) state.sessions.push([runId, []]);
      const result = work(state.sessions.find(([id]) => id === runId)[1]);
      if (result.ok) this.#save(state, digest(saved));
      return result;
    });
  }

  /**
   * mayStart(), and the session is written down in the same step, so two callers can't be given the same budget.
   * `next` is { subtaskId, agentId, limits }. A session still open at `nowMs + ttlMs` was lost: its place is free
   * again, and its whole budget stays spent.
   */
  startSession(key, { limits, next, nowMs, ttlMs }) {
    return this.#book(key, (sessions) => {
      if (![nowMs, ttlMs].every((ms) => Number.isSafeInteger(ms) && ms >= 0) || !Number.isSafeInteger(nowMs + ttlMs)) return { ok: false, problems: [{ code: 'clock', detail: 'nowMs, ttlMs' }] };
      for (const s of sessions) if (s.usage === null && s.until <= nowMs) s.usage = part(s.limits);
      const { ok, problems } = mayStart({ limits, sessions, next });
      if (!ok) return { ok, problems };
      const id = randomUUID(); // not a position: a session of a retired run must not settle one of the next run
      sessions.push({ id, subtaskId: next.subtaskId, agentId: next.agentId, limits: { ...part(next.limits), promptBytes: next.limits.promptBytes }, usage: null, until: nowMs + ttlMs });
      return { ok, problems, session: id };
    });
  }

  /** What a session used, once. Without `usage` it is charged in full. */
  endSession(key, id, usage = null) {
    return this.#book(key, (sessions) => {
      const s = sessions.find((one) => one.id === id);
      if (!s || s.usage !== null || (usage !== null && !BUDGET.every((name) => Number.isSafeInteger(usage[name]) && usage[name] >= 0))) return { ok: false, problems: [{ code: 'invalid-session', detail: String(id) }] };
      s.usage = part(usage ?? s.limits);
      if (BUDGET.every((name) => s.usage[name] === 0)) sessions.splice(sessions.indexOf(s), 1); // it never began
      return { ok: true, problems: [] };
    });
  }

  /** As TeamCoordinator.register, without `isApproved`: the store's own reader is used, before and after a restart. */
  register({ scope, plan, roles, evaluations, policy, humans }) {
    return this.#run((team) => team.register({ scope, plan, roles, evaluations, policy, humans }));
  }
  claim(...args) { return this.#run((team) => team.claim(...args)); }
  renew(...args) { return this.#run((team) => team.renew(...args)); }
  release(...args) { return this.#run((team) => team.release(...args)); }
  complete(...args) { return this.#run((team) => team.complete(...args)); }
  external(...args) { return this.#run((team) => team.external(...args)); }
  invalidate(...args) { return this.#run((team) => team.invalidate(...args)); }
  retire(...args) { return this.#run((team) => team.retire(...args)); }
  allocateWorktree(...args) { return this.#run((team) => team.allocateWorktree(...args)); }
}
