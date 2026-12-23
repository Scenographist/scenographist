// Team state that survives a supervisor restart (SCENO-INT-31, #611).
//
// TeamCoordinator keeps claims, lease fences and used approvals in memory, so a
// restarted supervisor that registered the same run again would grant a
// single-use approval a second time. TeamStore runs every operation as
// lock, load, decide, save: nothing is returned until it is on disk, and
// several local supervisors can share one directory.
//
// Local files only. Contract: docs/intelligence/team.md, "Durable state".
import { closeSync, constants, fstatSync, fsyncSync, mkdirSync, openSync, readFileSync, realpathSync, renameSync, rmdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { decodeUtf8, parseJson } from './bounded-input.mjs';
import { canonicalJson } from './schemas.mjs';
import { digest } from './specialists.mjs';
import { TeamCoordinator } from './team.mjs';

export const STATE_SCHEMA = 'sceno.intelligence.team-state/v1';
const MAX_BYTES = 8 * 1024 * 1024;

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

  /** `root` is a private directory of the supervisor. `trusted` is { roster, reviewOf, isApproved }, as for TeamCoordinator. */
  constructor(root, trusted) {
    this.#root = realpathSync(root);
    this.#file = join(this.#root, 'team.json');
    this.#trusted = trusted;
  }

  /** Once per directory. Afterwards a missing file is an error: starting empty would forget used approvals. */
  create() {
    this.#locked(() => {
      requireThat(this.#load(true) === null, 'state-exists');
      this.#save(new TeamCoordinator(this.#trusted).snapshot());
    });
  }

  #locked(work) {
    const lock = join(this.#root, 'team.lock');
    try {
      mkdirSync(lock, { mode: 0o700 });
    } catch (error) {
      if (error.code === 'EEXIST') throw new TeamStoreError('store-busy');
      throw error;
    }
    try {
      return work();
    } finally {
      rmdirSync(lock);
    }
  }

  #load(missingAllowed = false) {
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

  #save(state) {
    const bytes = Buffer.from(canonicalJson({ schema: STATE_SCHEMA, digest: digest(state), state }));
    requireThat(bytes.length <= MAX_BYTES, 'state-full');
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
  }

  #run(operation) {
    return this.#locked(() => {
      const saved = this.#load();
      const team = new TeamCoordinator({ ...this.#trusted, saved });
      const result = operation(team);
      const state = team.snapshot();
      if (digest(state) !== digest(saved)) this.#save(state);
      return result;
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
