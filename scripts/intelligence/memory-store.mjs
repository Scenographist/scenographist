// Verified memory that survives a restart (SCENO-INT-32 #612, SCENO-INT-37 #617).
//
// VerifiedMemory lives in one process. MemoryFile runs each of its operations as
// lock, load, decide, save: nothing is returned until it is on disk. A checkpoint
// kept outside the directory names the state the file must hold, so an older copy
// put back by mistake, by a backup tool or by someone else is refused rather than
// read. Without that, a restore would undo an operator's rollback and let a used
// evaluation count twice.
//
// Local files only. Contract: docs/intelligence/memory-store.md.
import { closeSync, constants, fstatSync, fsyncSync, mkdirSync, openSync, readFileSync, realpathSync, renameSync, rmdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, sep } from 'node:path';
import { decodeUtf8, parseJson } from './bounded-input.mjs';
import { canonicalJson, recordDigest } from './schemas.mjs';
import { VerifiedMemory } from './verified-memory.mjs';

export const STATE_SCHEMA = 'sceno.intelligence.verified-memory-state/v1';
export const CHECKPOINT_SCHEMA = 'sceno.intelligence.verified-memory-checkpoint/v1';
/** How long to wait for another process, which holds the lock for one step only. */
const LOCK_WAIT_MS = 2_000;
const MAX_BYTES = 48 * 1024 * 1024;
const HEX64 = /^[0-9a-f]{64}$/;

export class MemoryFileError extends Error {
  constructor(code) {
    super(code);
    this.code = code;
  }
}
const requireThat = (ok, code) => { if (!ok) throw new MemoryFileError(code); };

/** The parsed file, or null when there is none. A link, a damaged file or an oversized one is refused. */
function readJson(path, code) {
  let fd;
  try {
    fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw new MemoryFileError(code);
  }
  try {
    const stat = fstatSync(fd);
    requireThat(stat.isFile() && stat.size <= MAX_BYTES, code);
    return parseJson(decodeUtf8(readFileSync(fd)));
  } catch (error) {
    throw error instanceof MemoryFileError ? error : new MemoryFileError(code);
  } finally {
    closeSync(fd);
  }
}

/** Replace a file in one step. The caller holds the lock, so a leftover `.next` is from a crash. */
function replace(path, bytes) {
  const next = `${path}.next`;
  rmSync(next, { force: true });
  const fd = openSync(next, 'wx', 0o600);
  try {
    writeFileSync(fd, bytes);
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
  renameSync(next, path);
  const dir = openSync(dirname(path), 'r');
  try {
    fsyncSync(dir);
  } finally {
    closeSync(dir);
  }
}

/** A state document whose digest matches. The digest finds damage; the checkpoint finds replacement. */
function checkedState(doc) {
  requireThat(doc?.schema === STATE_SCHEMA && Object.keys(doc).length === 3, 'invalid-state');
  let state;
  // Files from before the lists hold plain objects. The digest is over that form, so both are checked alike.
  try { state = withStore(doc.state, (part) => (Array.isArray(part) ? Object.fromEntries(part) : part)); requireThat(doc.digest === recordDigest(state), 'invalid-state'); } catch { throw new MemoryFileError('invalid-state'); }
  return { ...doc, state };
}
/** These grow with use, and the reader allows an object only 1,000 keys. The file holds them as lists of pairs. */
const GROWING = ['generations', 'claims', 'revoked'];
const withStore = (state, change) => ({ ...state, store: { ...state.store, ...Object.fromEntries(GROWING.map((name) => [name, change(state.store[name])])) } });
const pack = (state) => withStore(state, Object.entries);
const encode = (state) => {
  const bytes = Buffer.from(canonicalJson({ schema: STATE_SCHEMA, digest: recordDigest(state), state: pack(state) }));
  requireThat(bytes.length <= MAX_BYTES, 'state-full');
  // What the reader would refuse must not replace a good file: nothing could be done after that.
  try { parseJson(decodeUtf8(bytes)); } catch { throw new MemoryFileError('state-unreadable'); }
  return bytes;
};

export class MemoryFile {
  #root;
  #file;
  #checkpoint;
  #trusted;

  /**
   * `root` is a private directory of the owner's process, `checkpoint` a file
   * outside it or an object with read() and write() (checkpoint-client.mjs), and
   * `trusted` everything VerifiedMemory's constructor takes.
   */
  constructor(root, { checkpoint, ...trusted }) {
    this.#root = realpathSync(root);
    this.#file = join(this.#root, 'memory.json');
    if (typeof checkpoint === 'string') {
      const path = join(realpathSync(dirname(checkpoint)), checkpoint.split(/[\\/]/).at(-1));
      // Kept together, one restore would put both back and nothing would be noticed.
      requireThat(!path.startsWith(this.#root + sep), 'checkpoint-inside-store');
      this.#checkpoint = { read: () => readJson(path, 'invalid-checkpoint'), write: (mark) => replace(path, canonicalJson(mark)) };
    } else {
      requireThat(typeof checkpoint?.read === 'function' && typeof checkpoint.write === 'function', 'invalid-checkpoint');
      this.#checkpoint = checkpoint;
    }
    this.#trusted = trusted;
  }

  #locked(work) {
    const lock = join(this.#root, 'memory.lock');
    // Every read takes the lock for a moment. Refusing at once would look like withdrawn evidence to a session.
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

  #expected() {
    const mark = this.#checkpoint.read();
    if (mark === null) return null;
    requireThat(mark.schema === CHECKPOINT_SCHEMA && Object.keys(mark).length === 3 && [mark.digest, mark.next].every((d) => d === null || (typeof d === 'string' && HEX64.test(d))), 'invalid-checkpoint');
    return mark;
  }
  #mark(digest, next) { this.#checkpoint.write({ schema: CHECKPOINT_SCHEMA, digest, next }); }

  /** The saved state, only if it is the one the checkpoint names. */
  #load() {
    const mark = this.#expected();
    requireThat(mark, 'no-checkpoint');
    const doc = readJson(this.#file, 'invalid-state');
    // A crash between create()'s two steps leaves a checkpoint and no file: nothing was ever stored.
    requireThat(doc, 'no-state');
    const checked = checkedState(doc);
    if (mark.next === null) requireThat(doc.digest === mark.digest, 'store-restored');
    else {
      // The process stopped during a save. The file is whole and holds one side or the other.
      requireThat(doc.digest === mark.digest || doc.digest === mark.next, 'store-restored');
      this.#mark(doc.digest, null);
    }
    return checked;
  }

  #save(state, before) {
    const bytes = encode(state);
    const digest = recordDigest(state);
    this.#mark(before, digest);
    replace(this.#file, bytes);
    this.#mark(digest, null);
  }

  /** Once, for a new memory. Afterwards a missing file or checkpoint is an error, never an empty start. */
  create() {
    this.#locked(() => {
      const mark = this.#expected();
      requireThat(readJson(this.#file, 'invalid-state') === null && (mark === null || mark.digest === null), 'state-exists');
      this.#save(new VerifiedMemory(this.#trusted).snapshot(), null);
    });
  }

  #run(operation) {
    return this.#locked(() => {
      const { state, digest } = this.#load();
      const memory = new VerifiedMemory({ ...this.#trusted, saved: state });
      const result = operation(memory);
      // Reading can change the state too: a withdrawn admission revokes its claim.
      const after = memory.snapshot();
      if (recordDigest(after) !== digest) this.#save(after, digest);
      return result;
    });
  }

  admit(...args) { return this.#run((memory) => memory.admit(...args)); }
  promote(...args) { return this.#run((memory) => memory.promote(...args)); }
  assess(...args) { return this.#run((memory) => memory.assess(...args)); }
  compare(...args) { return this.#run((memory) => memory.compare(...args)); }
  standing() { return this.#run((memory) => memory.standing()); }
  active() { return this.#run((memory) => memory.active()); }
  approved() { return this.#run((memory) => memory.approved()); }
  /** Supervising operator only, as VerifiedMemory.rollback. */
  rollback(...args) { return this.#run((memory) => memory.rollback(...args)); }

  /** The current state as bytes. Take one after each change: only the latest can be restored. */
  backup() {
    return this.#locked(() => encode(this.#load().state));
  }

  /**
   * Put a lost or damaged file back. Owner only. Accepts just the state the
   * checkpoint names, because an older one has forgotten something: a revocation
   * comes back from the admission authority, but a rollback or a used receipt does not.
   */
  restore(bytes) {
    return this.#locked(() => {
      const mark = this.#expected();
      requireThat(mark, 'no-checkpoint');
      let doc;
      try {
        doc = parseJson(decodeUtf8(bytes));
      } catch {
        throw new MemoryFileError('invalid-state');
      }
      doc = checkedState(doc);
      // During an interrupted save the file may already have been replaced, so only its newer side is safe.
      requireThat(doc.digest === (mark.next ?? mark.digest), 'older-backup');
      const memory = new VerifiedMemory({ ...this.#trusted, saved: doc.state });
      replace(this.#file, encode(doc.state));
      this.#mark(doc.digest, null);
      return { digest: doc.digest, active: memory.snapshot().store.active };
    });
  }
}
